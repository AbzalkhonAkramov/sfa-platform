import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time
from decimal import Decimal
from typing import Any, Literal

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crud import check_perm, crud_router
from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import AppError, bad_request, not_found
from app.core.schemas import ReqStr, Str
from app.modules.crm.models import Client, ClientAssignment
from app.modules.finance import ledger
from app.modules.finance.models import (
    Cashbox,
    CashIncome,
    CashMovement,
    CashTransfer,
    Expense,
    LedgerEntry,
    OpeningBalance,
    Payment,
    SupplierPayment,
)
from app.modules.identity.models import User
from app.modules.identity.service import effective_permissions
from app.modules.inventory.models import StockLot, StockMovement, Supplier
from app.modules.org.models import Employee
from app.modules.ref.models import MODELS
from app.modules.sales.models import SalesOrder
from app.modules.system.audit import audit
from app.modules.system.periods import ensure_open
from app.modules.telegram import notify

router = APIRouter(tags=["finance"])
ZERO = Decimal(0)
Money = Field(gt=0, max_digits=18, decimal_places=2)


# ---------- кассы ----------
class CashboxIn(BaseModel):
    name: ReqStr = Field(min_length=1, max_length=128)
    code: Str = Field(None, max_length=32)
    kind: Literal["cash", "bank"] = "cash"
    cashier_id: uuid.UUID | None = None
    is_active: bool = True


class CashboxPatch(BaseModel):
    name: ReqStr | None = Field(None, min_length=1, max_length=128)
    code: Str = Field(None, max_length=32)
    kind: Literal["cash", "bank"] | None = None
    cashier_id: uuid.UUID | None = None
    is_active: bool | None = None


class CashboxOut(CashboxIn):
    id: uuid.UUID
    balance: Decimal = ZERO


async def _cashboxes_out(session: AsyncSession, rows) -> list[CashboxOut]:
    bal = await ledger.cash_balances(session)
    return [
        CashboxOut(**{f: getattr(r, f) for f in CashboxIn.model_fields}, id=r.id, balance=bal.get(r.id, ZERO))
        for r in rows
    ]


cashboxes = crud_router(
    prefix="/cashboxes",
    tag="finance",
    model=Cashbox,
    entity="cashbox",
    title="Касса",
    schema_in=CashboxIn,
    schema_patch=CashboxPatch,
    schema_out=CashboxOut,
    read_perm=None,
    write_perm="finance.cashboxes",
    to_out=_cashboxes_out,
    allow_delete=False,
    unique_messages={
        "uq_cashbox_name": "Касса с таким названием уже есть",
        "uq_cashbox_code": "Касса с таким кодом уже есть",
    },
)


# ---------- помощники ----------
async def _perms(session: AsyncSession, user: User) -> set[str]:
    return await effective_permissions(session, user)


async def _own_employee(session: AsyncSession, user: User) -> uuid.UUID | None:
    """Полевой сотрудник (агент/экспедитор): видит и создаёт только свои оплаты."""
    if user.role_code not in ("agent", "expeditor"):
        return None
    return await session.scalar(select(Employee.id).where(Employee.user_id == user.id)) or uuid.UUID(int=0)


async def _ref(session: AsyncSession, table: str, val: uuid.UUID | None, label: str) -> None:
    if val and await session.get(MODELS[table], val) is None:
        raise bad_request("bad_reference", f"{label}: не найдено")


async def _active_box(session: AsyncSession, box_id: uuid.UUID | None) -> uuid.UUID:
    if not box_id:
        raise bad_request("cashbox_required", "Укажите кассу")
    box = await session.get(Cashbox, box_id)
    if box is None or not box.is_active:
        raise bad_request("bad_cashbox", "Касса не найдена или неактивна")
    return box_id


def _day_end(d: date | None) -> datetime | None:
    return datetime.combine(d, time.max).astimezone() if d else None


def _day_start(d: date | None) -> datetime | None:
    return datetime.combine(d, time.min).astimezone() if d else None


# ---------- оплаты клиентов ----------
class PaymentIn(BaseModel):
    id: uuid.UUID | None = Field(None, description="UUID с устройства: повторная отправка не создаёт дубль")
    paid_at: datetime | None = None
    kind: Literal["payment", "refund"] = "payment"
    client_id: uuid.UUID
    order_id: uuid.UUID | None = None
    payment_method_id: uuid.UUID | None = None
    trade_direction_id: uuid.UUID | None = None
    cashbox_id: uuid.UUID | None = None
    collected_by: uuid.UUID | None = Field(None, description="Сотрудник, принявший деньги в поле")
    amount: Decimal = Money
    comment: Str = Field(None, max_length=1000)
    source: Literal["web", "mobile", "import"] = "web"


class PaymentOut(BaseModel):
    id: uuid.UUID
    number: str
    paid_at: datetime
    kind: str
    status: str
    client_id: uuid.UUID
    order_id: uuid.UUID | None
    order_number: str | None = None
    payment_method_id: uuid.UUID | None
    trade_direction_id: uuid.UUID | None
    cashbox_id: uuid.UUID | None
    collected_by: uuid.UUID | None
    agent_id: uuid.UUID | None
    amount: Decimal
    comment: str | None
    source: str
    client_confirmed: bool | None
    confirmed_at: datetime | None
    confirmed_by_name: str | None = None
    created_by_name: str | None = None
    created_at: datetime
    cancelled_at: datetime | None


class PaymentAction(BaseModel):
    cashbox_id: uuid.UUID | None = None
    comment: Str = Field(None, max_length=500)


class PaymentBulk(PaymentAction):
    ids: list[uuid.UUID] = Field(min_length=1, max_length=500)
    action: Literal["confirm", "reject", "cancel"]


async def _payments_out(session: AsyncSession, rows: list[Payment]) -> list[PaymentOut]:
    oids = {p.order_id for p in rows if p.order_id}
    numbers = (
        dict((await session.execute(select(SalesOrder.id, SalesOrder.number).where(SalesOrder.id.in_(oids)))).all())
        if oids
        else {}
    )
    uids = {u for p in rows for u in (p.created_by, p.confirmed_by) if u}
    names = (
        dict((await session.execute(select(User.id, User.full_name).where(User.id.in_(uids)))).all()) if uids else {}
    )
    return [
        PaymentOut(
            **{f: getattr(p, f) for f in PaymentOut.model_fields if hasattr(p, f)},
            order_number=numbers.get(p.order_id),
            confirmed_by_name=names.get(p.confirmed_by),
            created_by_name=names.get(p.created_by),
        )
        for p in rows
    ]


async def _post_payment(session: AsyncSession, p: Payment) -> None:
    sign = 1 if p.kind == "payment" else -1
    if sign < 0:
        await ledger.check_cash(session, p.cashbox_id, p.amount)  # type: ignore[arg-type]
    ledger.post(
        session,
        party_type="client",
        party_id=p.client_id,
        amount=sign * p.amount,
        doc_type="payment",
        doc_id=p.id,
        at=p.paid_at,
        trade_direction_id=p.trade_direction_id,
        doc_number=p.number,
        comment="Возврат денег клиенту" if sign < 0 else "Оплата",
    )
    ledger.cash(
        session,
        cashbox_id=p.cashbox_id,
        amount=sign * p.amount,
        doc_type="payment",
        doc_id=p.id,
        at=p.paid_at,
        doc_number=p.number,
    )  # type: ignore[arg-type]


async def _fill_payment(session: AsyncSession, p: Payment, body: PaymentIn, user: User) -> None:
    client = await session.get(Client, body.client_id)
    if client is None:
        raise bad_request("bad_client", "Клиент не найден")
    order = None
    if body.order_id:
        order = await session.get(SalesOrder, body.order_id)
        if order is None or order.client_id != client.id:
            raise bad_request("bad_order", "Заказ не найден или принадлежит другому клиенту")
    await _ref(session, "payment_method", body.payment_method_id, "Способ оплаты")
    await _ref(session, "trade_direction", body.trade_direction_id, "Направление")
    agent = (
        order.agent_id
        if order
        else await session.scalar(
            select(ClientAssignment.employee_id)
            .where(ClientAssignment.client_id == client.id)
            .order_by(ClientAssignment.slot)
            .limit(1)
        )
    )
    td = body.trade_direction_id or (order.trade_direction_id if order else None)
    if not td and agent:
        td = await session.scalar(select(Employee.trade_direction_id).where(Employee.id == agent))
    own = await _own_employee(session, user)
    collected = own or body.collected_by
    if collected and own is None:
        e = await session.get(Employee, collected)
        if e is None:
            raise bad_request("bad_employee", "Сотрудник не найден")
    p.paid_at = body.paid_at or p.paid_at or ledger.now()
    p.kind = body.kind
    p.client_id = client.id
    p.order_id = body.order_id
    p.payment_method_id = body.payment_method_id
    p.trade_direction_id = td
    p.cashbox_id = body.cashbox_id
    p.collected_by = collected
    p.agent_id = agent
    p.amount = body.amount
    p.comment = body.comment
    p.source = body.source
    p.updated_by = user.id


@router.get("/payments", response_model=dict)
async def list_payments(
    session: Session,
    user: CurrentUser,
    status: list[str] = Query(default=[]),
    client_id: uuid.UUID | None = None,
    order_id: uuid.UUID | None = None,
    collected_by: uuid.UUID | None = None,
    cashbox_id: uuid.UUID | None = None,
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    limit: int = Query(5000, ge=1, le=20000),
    offset: int = Query(0, ge=0),
):
    await check_perm(session, user, "finance.payments")
    q = select(Payment)
    if (own := await _own_employee(session, user)) is not None:
        q = q.where(Payment.collected_by == own)
    if status:
        q = q.where(Payment.status.in_(status))
    for col, val in (
        (Payment.client_id, client_id),
        (Payment.order_id, order_id),
        (Payment.collected_by, collected_by),
        (Payment.cashbox_id, cashbox_id),
    ):
        if val:
            q = q.where(col == val)
    if date_from:
        q = q.where(Payment.paid_at >= date_from)
    if date_to:
        q = q.where(Payment.paid_at <= date_to)
    total = await session.scalar(select(func.count()).select_from(q.subquery())) or 0
    rows = list(
        (
            await session.scalars(q.order_by(Payment.paid_at.desc(), Payment.number.desc()).limit(limit).offset(offset))
        ).all()
    )
    return {"items": [r.model_dump(mode="json") for r in await _payments_out(session, rows)], "total": total}


async def _load_payment(session: AsyncSession, pid: uuid.UUID, user: User) -> Payment:
    p = await session.scalar(select(Payment).where(Payment.id == pid).with_for_update())
    if p is None:
        raise not_found("Оплата")
    if (own := await _own_employee(session, user)) is not None and p.collected_by != own:
        raise not_found("Оплата")
    return p


@router.get("/payments/{pid}", response_model=PaymentOut)
async def get_payment(pid: uuid.UUID, session: Session, user: CurrentUser):
    await check_perm(session, user, "finance.payments")
    return (await _payments_out(session, [await _load_payment(session, pid, user)]))[0]


@router.post("/payments", response_model=PaymentOut, status_code=201)
async def create_payment(body: PaymentIn, request: Request, session: Session, user: CurrentUser):
    """Кассир (право «Подтверждение оплат») вносит деньги сразу в кассу; оплата из поля ждёт подтверждения."""
    await check_perm(session, user, "finance.payments")
    if body.id and (dup := await session.get(Payment, body.id)) is not None:  # повторная отправка с устройства
        if dup.created_by != user.id:
            raise AppError(409, "id_taken", "Оплата с таким идентификатором уже существует")
        return (await _payments_out(session, [dup]))[0]
    p = Payment(created_by=user.id)
    if body.id:
        p.id = body.id
    await _fill_payment(session, p, body, user)
    await ensure_open(session, user, "cash", p.paid_at)
    cashier = "finance.payments_confirm" in await _perms(session, user) and p.collected_by is None
    if cashier:
        p.cashbox_id = await _active_box(session, p.cashbox_id)
        if p.kind == "refund":  # до выдачи номера
            await ledger.check_cash(session, p.cashbox_id, p.amount)
        p.status = "confirmed"
        p.confirmed_at = ledger.now()
        p.confirmed_by = user.id
    else:
        p.status = "unconfirmed"
    p.number = await ledger.next_number(session, "payment")
    session.add(p)
    await session.flush()
    if cashier:
        await _post_payment(session, p)
    audit(
        session,
        user_id=user.id,
        entity="payment",
        entity_id=p.id,
        action="create",
        after=body.model_dump(),
        ip=client_ip(request),
    )
    await notify.payment_created(session, p)
    await session.commit()
    await session.refresh(p)
    return (await _payments_out(session, [p]))[0]


@router.put("/payments/{pid}", response_model=PaymentOut)
async def update_payment(pid: uuid.UUID, body: PaymentIn, request: Request, session: Session, user: CurrentUser):
    """Неподтверждённую правит сборщик/кассир; подтверждённую — только кассир (сторно и новая проводка)."""
    await check_perm(session, user, "finance.payments")
    p = await _load_payment(session, pid, user)
    if p.status in ("rejected", "cancelled"):
        raise AppError(409, "bad_status", "Отклонённую или отменённую оплату менять нельзя")
    await ensure_open(session, user, "cash", p.paid_at, body.paid_at)
    if p.status == "confirmed":
        await check_perm(session, user, "finance.payments_confirm")
        await ledger.reverse(session, p.id, "Исправление оплаты")
    await _fill_payment(session, p, body, user)
    if p.status == "confirmed":
        p.cashbox_id = await _active_box(session, p.cashbox_id)
        await session.flush()
        await _post_payment(session, p)
    await session.flush()
    audit(
        session,
        user_id=user.id,
        entity="payment",
        entity_id=p.id,
        action="update",
        after=body.model_dump(),
        ip=client_ip(request),
    )
    await session.commit()
    await session.refresh(p)
    return (await _payments_out(session, [p]))[0]


async def _payment_action(
    session: AsyncSession, pid: uuid.UUID, action: str, body: PaymentAction, user: User, ip: str | None
) -> Payment:
    p = await _load_payment(session, pid, user)
    await ensure_open(session, user, "cash", p.paid_at)
    if action == "cancel" and p.status == "unconfirmed":
        await check_perm(session, user, "finance.payments")  # сборщик отменяет свою ошибочную запись
    else:
        await check_perm(session, user, "finance.payments_confirm")
    frm = p.status
    if action == "confirm":
        if p.status != "unconfirmed":
            raise AppError(409, "bad_status", "Подтвердить можно только неподтверждённую оплату")
        p.cashbox_id = await _active_box(session, body.cashbox_id or p.cashbox_id)
        p.status = "confirmed"
        p.confirmed_at = ledger.now()
        p.confirmed_by = user.id
        await _post_payment(session, p)
    elif action == "reject":
        if p.status != "unconfirmed":
            raise AppError(409, "bad_status", "Отклонить можно только неподтверждённую оплату")
        p.status = "rejected"
    else:
        if p.status not in ("unconfirmed", "confirmed"):
            raise AppError(409, "bad_status", "Оплата уже отменена")
        if p.status == "confirmed":
            if p.kind == "payment":  # деньги уходят из кассы обратно
                await ledger.check_cash(session, p.cashbox_id, p.amount)  # type: ignore[arg-type]
            await ledger.reverse(session, p.id, "Отмена оплаты")
        p.status = "cancelled"
        p.cancelled_at = ledger.now()
        p.cancelled_by = user.id
    if body.comment:
        p.comment = "; ".join(x for x in (p.comment, body.comment) if x)
    p.updated_by = user.id
    await session.flush()
    audit(
        session,
        user_id=user.id,
        entity="payment",
        entity_id=p.id,
        action=action,
        before={"status": frm},
        after={"status": p.status, "cashbox_id": p.cashbox_id},
        ip=ip,
    )
    return p


@router.post("/payments/{pid}/{action}", response_model=PaymentOut)
async def payment_action(
    pid: uuid.UUID,
    action: Literal["confirm", "reject", "cancel"],
    body: PaymentAction,
    request: Request,
    session: Session,
    user: CurrentUser,
):
    p = await _payment_action(session, pid, action, body, user, client_ip(request))
    await session.commit()
    await session.refresh(p)
    return (await _payments_out(session, [p]))[0]


class BulkResult(BaseModel):
    id: uuid.UUID
    ok: bool
    error: str | None = None


@router.post("/payments-bulk", response_model=list[BulkResult])
async def payments_bulk(body: PaymentBulk, request: Request, session: Session, user: CurrentUser):
    out = []
    for pid in body.ids:
        try:
            await _payment_action(session, pid, body.action, body, user, client_ip(request))
            await session.commit()
            out.append(BulkResult(id=pid, ok=True))
        except AppError as e:
            await session.rollback()
            await session.refresh(user)  # после отката объекты сессии устаревают
            out.append(BulkResult(id=pid, ok=False, error=e.detail["message"]))
    return out


# ---------- прочие денежные документы (проводятся сразу; правка = сторно + новая проводка) ----------
@dataclass
class DocSpec:
    kind: str
    model: Any
    perm: str
    date_field: str
    schema: type[BaseModel]


class SupplierPaymentIn(BaseModel):
    paid_at: datetime | None = None
    supplier_id: uuid.UUID
    cashbox_id: uuid.UUID
    amount: Decimal = Money
    comment: Str = Field(None, max_length=1000)


class ExpenseIn(BaseModel):
    spent_at: datetime | None = None
    article_id: uuid.UUID
    cashbox_id: uuid.UUID
    amount: Decimal = Money
    exclude_from_pnl: bool = False
    comment: Str = Field(None, max_length=1000)


class CashIncomeIn(BaseModel):
    received_at: datetime | None = None
    cashbox_id: uuid.UUID
    article: ReqStr = Field("Прочий доход", max_length=128)
    amount: Decimal = Money
    comment: Str = Field(None, max_length=1000)


class CashTransferIn(BaseModel):
    moved_at: datetime | None = None
    from_cashbox_id: uuid.UUID
    to_cashbox_id: uuid.UUID
    amount: Decimal = Money
    comment: Str = Field(None, max_length=1000)

    @model_validator(mode="after")
    def _different(self):
        if self.from_cashbox_id == self.to_cashbox_id:
            raise ValueError("Выберите разные кассы")
        return self


class OpeningIn(BaseModel):
    party_type: Literal["client", "supplier"]
    party_id: uuid.UUID
    trade_direction_id: uuid.UUID | None = None
    as_of: date
    amount: Decimal = Field(max_digits=18, decimal_places=2, description="Минус — долг клиента / наш долг поставщику")
    comment: Str = Field(None, max_length=1000)


DOCS: dict[str, DocSpec] = {
    "supplier-payments": DocSpec(
        "supplier_payment", SupplierPayment, "finance.suppliers", "paid_at", SupplierPaymentIn
    ),
    "expenses": DocSpec("expense", Expense, "finance.expenses", "spent_at", ExpenseIn),
    "cash-incomes": DocSpec("cash_income", CashIncome, "finance.cashboxes", "received_at", CashIncomeIn),
    "cash-transfers": DocSpec("cash_transfer", CashTransfer, "finance.cashboxes", "moved_at", CashTransferIn),
    "opening-balances": DocSpec("opening_balance", OpeningBalance, "finance.suppliers", "as_of", OpeningIn),
}


async def _validate_doc(session: AsyncSession, spec: DocSpec, data: dict, user: User) -> None:
    for f in ("cashbox_id", "from_cashbox_id", "to_cashbox_id"):
        if f in data:
            await _active_box(session, data[f])
    if spec.kind == "supplier_payment" and await session.get(Supplier, data["supplier_id"]) is None:
        raise bad_request("bad_supplier", "Поставщик не найден")
    if spec.kind == "expense":
        await _ref(session, "expense_article", data["article_id"], "Статья расхода")
        if data["article_id"] is None:
            raise bad_request("article_required", "Укажите статью")
    if spec.kind == "opening_balance":
        party = Client if data["party_type"] == "client" else Supplier
        if await session.get(party, data["party_id"]) is None:
            raise bad_request("bad_party", "Контрагент не найден")
        await _ref(session, "trade_direction", data.get("trade_direction_id"), "Направление")
        if data["party_type"] == "client":
            await check_perm(session, user, "finance.payments")
        if data["amount"] == 0:
            raise bad_request("zero", "Сальдо не может быть нулевым")


async def _post_doc(session: AsyncSession, spec: DocSpec, d: Any) -> None:
    k, n = spec.kind, d.number
    if k == "supplier_payment":
        await ledger.check_cash(session, d.cashbox_id, d.amount)
        ledger.post(
            session,
            party_type="supplier",
            party_id=d.supplier_id,
            amount=d.amount,
            doc_type=k,
            doc_id=d.id,
            at=d.paid_at,
            doc_number=n,
            comment="Оплата поставщику",
        )
        ledger.cash(
            session, cashbox_id=d.cashbox_id, amount=-d.amount, doc_type=k, doc_id=d.id, at=d.paid_at, doc_number=n
        )
    elif k == "expense":
        await ledger.check_cash(session, d.cashbox_id, d.amount)
        ledger.cash(
            session, cashbox_id=d.cashbox_id, amount=-d.amount, doc_type=k, doc_id=d.id, at=d.spent_at, doc_number=n
        )
    elif k == "cash_income":
        ledger.cash(
            session, cashbox_id=d.cashbox_id, amount=d.amount, doc_type=k, doc_id=d.id, at=d.received_at, doc_number=n
        )
    elif k == "cash_transfer":
        await ledger.check_cash(session, d.from_cashbox_id, d.amount)
        ledger.cash(
            session,
            cashbox_id=d.from_cashbox_id,
            amount=-d.amount,
            doc_type=k,
            doc_id=d.id,
            at=d.moved_at,
            doc_number=n,
        )
        ledger.cash(
            session, cashbox_id=d.to_cashbox_id, amount=d.amount, doc_type=k, doc_id=d.id, at=d.moved_at, doc_number=n
        )
    elif k == "opening_balance":
        at = datetime.combine(d.as_of, time.min).astimezone()
        ledger.post(
            session,
            party_type=d.party_type,
            party_id=d.party_id,
            amount=d.amount,
            doc_type="opening",
            doc_id=d.id,
            at=at,
            trade_direction_id=d.trade_direction_id,
            doc_number=n,
            comment="Начальное сальдо",
        )


def _doc_out(d: Any, names: dict) -> dict:
    out = {c.key: getattr(d, c.key) for c in d.__table__.columns}
    out["created_by_name"] = names.get(d.created_by)
    return out


async def _docs_out(session: AsyncSession, rows: list) -> list[dict]:
    uids = {r.created_by for r in rows if r.created_by}
    names = (
        dict((await session.execute(select(User.id, User.full_name).where(User.id.in_(uids)))).all()) if uids else {}
    )
    from pydantic_core import to_jsonable_python

    return [to_jsonable_python(_doc_out(r, names)) for r in rows]


def _register(path: str, spec: DocSpec) -> None:
    model, Body = spec.model, spec.schema
    date_col = getattr(model, spec.date_field)

    @router.get(f"/{path}", response_model=dict, name=f"list_{spec.kind}")
    async def list_docs(
        session: Session,
        user: CurrentUser,
        date_from: datetime | None = None,
        date_to: datetime | None = None,
        include_cancelled: bool = False,
        party_type: str | None = None,
        limit: int = Query(5000, ge=1, le=20000),
    ):
        await check_perm(session, user, spec.perm)
        q = select(model)
        if not include_cancelled:
            q = q.where(model.status == "confirmed")
        if party_type and spec.kind == "opening_balance":
            q = q.where(model.party_type == party_type)
        if date_from:
            q = q.where(date_col >= (date_from.date() if spec.date_field == "as_of" else date_from))
        if date_to:
            q = q.where(date_col <= (date_to.date() if spec.date_field == "as_of" else date_to))
        rows = list((await session.scalars(q.order_by(date_col.desc(), model.number.desc()).limit(limit))).all())
        return {"items": await _docs_out(session, rows), "total": len(rows)}

    @router.post(f"/{path}", status_code=201, response_model=dict, name=f"create_{spec.kind}")
    async def create_doc(body: Body, request: Request, session: Session, user: CurrentUser):  # type: ignore[valid-type]
        await check_perm(session, user, spec.perm)
        data = body.model_dump()  # type: ignore[attr-defined]
        await _validate_doc(session, spec, data, user)
        # хватает ли денег — до выдачи номера, чтобы неудачная попытка не оставляла дыр в нумерации
        out_box = data.get("from_cashbox_id") or (
            data.get("cashbox_id") if spec.kind in ("supplier_payment", "expense") else None
        )
        if out_box:
            await ledger.check_cash(session, out_box, data["amount"])
        if spec.date_field != "as_of" and not data.get(spec.date_field):
            data[spec.date_field] = ledger.now()
        await ensure_open(session, user, "cash", data.get(spec.date_field))
        d = model(
            number=await ledger.next_number(session, spec.kind),
            status="confirmed",
            created_by=user.id,
            updated_by=user.id,
            **data,
        )
        session.add(d)
        await session.flush()
        await _post_doc(session, spec, d)
        audit(
            session,
            user_id=user.id,
            entity=spec.kind,
            entity_id=d.id,
            action="create",
            after=data,
            ip=client_ip(request),
        )
        await session.commit()
        await session.refresh(d)
        return (await _docs_out(session, [d]))[0]

    @router.put(f"/{path}/{{doc_id}}", response_model=dict, name=f"update_{spec.kind}")
    async def update_doc(doc_id: uuid.UUID, body: Body, request: Request, session: Session, user: CurrentUser):  # type: ignore[valid-type]
        await check_perm(session, user, spec.perm)
        d = await session.scalar(select(model).where(model.id == doc_id).with_for_update())
        if d is None:
            raise not_found("Документ")
        if d.status != "confirmed":
            raise AppError(409, "bad_status", "Отменённый документ не меняется")
        data = body.model_dump()  # type: ignore[attr-defined]
        await ensure_open(session, user, "cash", getattr(d, spec.date_field), data.get(spec.date_field))
        await _validate_doc(session, spec, data, user)
        before = _doc_out(d, {})
        await ledger.reverse(session, d.id, "Исправление документа")
        await session.flush()
        for k, v in data.items():
            if v is not None or k != spec.date_field:
                setattr(d, k, v)
        d.updated_by = user.id
        await _post_doc(session, spec, d)
        await session.flush()
        audit(
            session,
            user_id=user.id,
            entity=spec.kind,
            entity_id=d.id,
            action="update",
            before=before,
            after=data,
            ip=client_ip(request),
        )
        await session.commit()
        await session.refresh(d)
        return (await _docs_out(session, [d]))[0]

    @router.delete(f"/{path}/{{doc_id}}", status_code=204, name=f"cancel_{spec.kind}")
    async def cancel_doc(doc_id: uuid.UUID, request: Request, session: Session, user: CurrentUser):
        """Удаление = отмена со сторно проводок; документ остаётся в истории со статусом cancelled."""
        await check_perm(session, user, spec.perm)
        d = await session.scalar(select(model).where(model.id == doc_id).with_for_update())
        if d is None:
            raise not_found("Документ")
        if d.status != "confirmed":
            return
        await ensure_open(session, user, "cash", getattr(d, spec.date_field))
        incoming = {
            "cash_income": [(d.cashbox_id, d.amount)] if spec.kind == "cash_income" else [],
            "cash_transfer": [(d.to_cashbox_id, d.amount)] if spec.kind == "cash_transfer" else [],
        }.get(spec.kind, [])
        for box, amt in incoming:  # отмена прихода — деньги должны ещё быть в кассе
            await ledger.check_cash(session, box, amt)
        await ledger.reverse(session, d.id, "Отмена документа")
        d.status = "cancelled"
        d.cancelled_at = ledger.now()
        d.cancelled_by = user.id
        audit(
            session,
            user_id=user.id,
            entity=spec.kind,
            entity_id=d.id,
            action="cancel",
            before=_doc_out(d, {}),
            ip=client_ip(request),
        )
        await session.commit()


for _path, _spec in DOCS.items():
    _register(_path, _spec)


# ---------- отчёты ----------
class BalanceRow(BaseModel):
    party_id: uuid.UUID
    total: Decimal
    by_direction: dict[str, Decimal]


@router.get("/finance/balances", response_model=list[BalanceRow])
async def get_balances(
    session: Session,
    user: CurrentUser,
    party_type: Literal["client", "supplier"] = "client",
    at: datetime | None = None,
):
    await check_perm(session, user, "finance.payments" if party_type == "client" else "finance.suppliers")
    data = await ledger.balances(session, party_type, at=at)
    return [
        BalanceRow(party_id=pid, total=sum(v.values(), ZERO), by_direction={str(k or ""): a for k, a in v.items()})
        for pid, v in data.items()
    ]


class StatementRow(BaseModel):
    at: datetime
    doc_type: str
    doc_id: uuid.UUID
    doc_number: str | None
    comment: str | None
    trade_direction_id: uuid.UUID | None
    amount: Decimal


class Statement(BaseModel):
    opening: Decimal
    closing: Decimal
    debit: Decimal
    credit: Decimal
    rows: list[StatementRow]


@router.get("/finance/statement", response_model=Statement)
async def statement(
    session: Session,
    user: CurrentUser,
    party_type: Literal["client", "supplier"],
    party_id: uuid.UUID,
    date_from: date,
    date_to: date,
    trade_direction_id: uuid.UUID | None = None,
):
    """Акт сверки: сальдо на начало, проводки за период (сторно-пары взаимно исключаются), сальдо на конец."""
    await check_perm(session, user, "finance.payments" if party_type == "client" else "finance.suppliers")
    return await compute_statement(session, party_type, party_id, date_from, date_to, trade_direction_id)


async def compute_statement(
    session: AsyncSession,
    party_type: str,
    party_id: uuid.UUID,
    date_from: date,
    date_to: date,
    trade_direction_id: uuid.UUID | None = None,
) -> Statement:
    """Расчёт акта сверки без проверки прав (используется и Telegram-ботом для клиента)."""
    base = select(LedgerEntry).where(LedgerEntry.party_type == party_type, LedgerEntry.party_id == party_id)
    if trade_direction_id:
        base = base.where(LedgerEntry.trade_direction_id == trade_direction_id)
    start, end = _day_start(date_from), _day_end(date_to)
    before = base.where(LedgerEntry.at < start).subquery()
    opening = await session.scalar(select(func.coalesce(func.sum(before.c.amount), 0))) or ZERO
    rows = (
        await session.scalars(
            base.where(LedgerEntry.at >= start, LedgerEntry.at <= end).order_by(LedgerEntry.at, LedgerEntry.created_at)
        )
    ).all()
    # запись и её сторно, оба внутри периода, в акт не попадают
    hide: dict[tuple, int] = defaultdict(int)
    final = []
    for r in rows:
        if not r.reversal and r.reversed_at and start <= r.reversed_at <= end:
            hide[(r.doc_id, -r.amount)] += 1
        elif not r.reversal:
            final.append(r)
    for r in rows:
        if r.reversal:
            if hide[(r.doc_id, r.amount)] > 0:
                hide[(r.doc_id, r.amount)] -= 1
            else:
                final.append(r)
    final.sort(key=lambda r: (r.at, r.created_at))
    debit = sum((-r.amount for r in final if r.amount < 0), ZERO)
    credit = sum((r.amount for r in final if r.amount > 0), ZERO)
    return Statement(
        opening=opening,
        closing=opening + credit - debit,
        debit=debit,
        credit=credit,
        rows=[StatementRow(**{f: getattr(r, f) for f in StatementRow.model_fields}) for r in final],
    )


class TurnoverRow(BaseModel):
    party_id: uuid.UUID
    opening: Decimal
    debit: Decimal
    credit: Decimal
    closing: Decimal


@router.get("/finance/turnover", response_model=list[TurnoverRow])
async def turnover(
    session: Session, user: CurrentUser, party_type: Literal["client", "supplier"], date_from: date, date_to: date
):
    """Обороты: дебет — начисления (отгрузки/поступления), кредит — оплаты и возвраты. Сторно уменьшает свою сторону."""
    await check_perm(session, user, "finance.payments" if party_type == "client" else "finance.suppliers")
    start, end = _day_start(date_from), _day_end(date_to)
    rows = (
        await session.execute(
            select(LedgerEntry.party_id, LedgerEntry.at, LedgerEntry.amount, LedgerEntry.reversal).where(
                LedgerEntry.party_type == party_type, LedgerEntry.at <= end
            )
        )
    ).all()
    acc: dict[uuid.UUID, list[Decimal]] = defaultdict(lambda: [ZERO, ZERO, ZERO])
    for pid, at, amount, reversal in rows:
        a = acc[pid]
        if at < start:
            a[0] += amount
        elif (amount < 0) != reversal:  # начисление или сторно оплаты → дебет
            a[1] += -amount
        else:
            a[2] += amount
    return [
        TurnoverRow(party_id=p, opening=a[0], debit=a[1], credit=a[2], closing=a[0] - a[1] + a[2])
        for p, a in acc.items()
    ]


class CashRow(BaseModel):
    id: uuid.UUID
    at: datetime
    cashbox_id: uuid.UUID
    doc_type: str
    doc_id: uuid.UUID
    doc_number: str | None
    party: str | None
    article: str | None
    amount: Decimal
    reversal: bool


@router.get("/finance/cash-movements", response_model=list[CashRow])
async def cash_movements(
    session: Session,
    user: CurrentUser,
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    cashbox_id: uuid.UUID | None = None,
    limit: int = Query(10000, le=50000),
):
    await check_perm(session, user, "finance.cashboxes")
    q = select(CashMovement)
    if cashbox_id:
        q = q.where(CashMovement.cashbox_id == cashbox_id)
    if date_from:
        q = q.where(CashMovement.at >= date_from)
    if date_to:
        q = q.where(CashMovement.at <= date_to)
    rows = list(
        (await session.scalars(q.order_by(CashMovement.at.desc(), CashMovement.created_at.desc()).limit(limit))).all()
    )
    ids: dict[str, set] = defaultdict(set)
    for r in rows:
        ids[r.doc_type].add(r.doc_id)
    party: dict[uuid.UUID, str] = {}
    article: dict[uuid.UUID, str] = {}
    if ids["payment"]:
        party.update(
            dict(
                (
                    await session.execute(
                        select(Payment.id, Client.name)
                        .join(Client, Client.id == Payment.client_id)
                        .where(Payment.id.in_(ids["payment"]))
                    )
                ).all()
            )
        )
    if ids["supplier_payment"]:
        party.update(
            dict(
                (
                    await session.execute(
                        select(SupplierPayment.id, Supplier.name)
                        .join(Supplier, Supplier.id == SupplierPayment.supplier_id)
                        .where(SupplierPayment.id.in_(ids["supplier_payment"]))
                    )
                ).all()
            )
        )
    if ids["expense"]:
        art = MODELS["expense_article"]
        article.update(
            dict(
                (
                    await session.execute(
                        select(Expense.id, art.name)
                        .join(art, art.id == Expense.article_id)
                        .where(Expense.id.in_(ids["expense"]))
                    )
                ).all()
            )
        )
    if ids["cash_income"]:
        article.update(
            dict(
                (
                    await session.execute(
                        select(CashIncome.id, CashIncome.article).where(CashIncome.id.in_(ids["cash_income"]))
                    )
                ).all()
            )
        )
    return [
        CashRow(
            **{
                f: getattr(r, f)
                for f in ("id", "at", "cashbox_id", "doc_type", "doc_id", "doc_number", "amount", "reversal")
            },
            party=party.get(r.doc_id),
            article=article.get(r.doc_id),
        )
        for r in rows
    ]


class StaffCash(BaseModel):
    employee_id: uuid.UUID
    unconfirmed: Decimal
    count: int


@router.get("/finance/staff-cash", response_model=list[StaffCash])
async def staff_cash(session: Session, user: CurrentUser):
    """Деньги у сотрудников: принятые в поле, но ещё не сданные (не подтверждённые кассиром)."""
    await check_perm(session, user, "finance.payments")
    rows = await session.execute(
        select(Payment.collected_by, func.sum(Payment.amount), func.count())
        .where(Payment.status == "unconfirmed", Payment.collected_by.is_not(None), Payment.kind == "payment")
        .group_by(Payment.collected_by)
    )
    return [StaffCash(employee_id=e, unconfirmed=s, count=c) for e, s, c in rows.all()]


class OrderDebt(BaseModel):
    order_id: uuid.UUID
    client_id: uuid.UUID
    shipped_at: datetime | None
    payment_due: date | None
    total: Decimal
    debt_left: Decimal


@router.get("/finance/order-debts", response_model=list[OrderDebt])
async def order_debts(session: Session, user: CurrentUser, client_id: uuid.UUID | None = None, only_open: bool = True):
    await check_perm(session, user, "finance.payments")
    q = select(SalesOrder).where(SalesOrder.kind == "sale", SalesOrder.status.in_(("shipped", "delivered")))
    if client_id:
        q = q.where(SalesOrder.client_id == client_id)
    orders = list((await session.scalars(q)).all())
    debts = await ledger.order_debts(session, list({o.client_id for o in orders}))
    out = [
        OrderDebt(
            order_id=o.id,
            client_id=o.client_id,
            shipped_at=o.shipped_at,
            payment_due=o.payment_due,
            total=o.total,
            debt_left=debts.get(o.id, ZERO),
        )
        for o in orders
    ]
    return [x for x in out if x.debt_left > 0] if only_open else out


class PnlLine(BaseModel):
    key: str
    title: str
    amount: Decimal
    bold: bool = False


@router.get("/finance/pnl", response_model=list[PnlLine])
async def pnl(session: Session, user: CurrentUser, date_from: date, date_to: date):
    """P&L по отгрузкам периода: выручка (продажи − возвраты с полки), себестоимость FIFO, списания, бонусы, расходы."""
    await check_perm(session, user, "finance.pnl")
    start, end = _day_start(date_from), _day_end(date_to)
    shipped = select(SalesOrder).where(
        SalesOrder.status.in_(("shipped", "delivered")), SalesOrder.shipped_at >= start, SalesOrder.shipped_at <= end
    )
    orders = list((await session.scalars(shipped)).all())
    sales = sum((o.total for o in orders if o.kind == "sale"), ZERO)
    returns = sum((o.total for o in orders if o.kind == "shelf_return"), ZERO)
    cogs = sum((o.cost_total or ZERO for o in orders if o.kind == "sale"), ZERO) - sum(
        (o.cost_total or ZERO for o in orders if o.kind == "shelf_return"), ZERO
    )
    from app.modules.sales.models import SalesOrderLine

    sale_ids = [o.id for o in orders if o.kind == "sale"]
    bonus = ZERO
    if sale_ids:
        bonus = (
            await session.scalar(
                select(func.coalesce(func.sum(StockMovement.qty * StockMovement.unit_cost * -1), 0))
                .join(SalesOrderLine, SalesOrderLine.id == StockMovement.doc_line_id)
                .where(
                    StockMovement.doc_id.in_(sale_ids),
                    SalesOrderLine.is_bonus,
                    StockMovement.reversed_at.is_(None),
                    ~StockMovement.reversal,
                )
            )
            or ZERO
        )
    writeoffs = (
        await session.scalar(
            select(func.coalesce(func.sum(StockMovement.qty * StockMovement.unit_cost * -1), 0)).where(
                StockMovement.doc_type == "writeoff", StockMovement.at >= start, StockMovement.at <= end
            )
        )
        or ZERO
    )
    art = MODELS["expense_article"]
    exp = (
        await session.execute(
            select(art.name, func.sum(Expense.amount))
            .join(art, art.id == Expense.article_id)
            .where(
                Expense.status == "confirmed",
                ~Expense.exclude_from_pnl,
                Expense.spent_at >= start,
                Expense.spent_at <= end,
            )
            .group_by(art.name)
            .order_by(art.name)
        )
    ).all()
    opex = sum((v for _, v in exp), ZERO)
    gross = sales - returns - (cogs - bonus) - bonus - writeoffs
    lines = [
        PnlLine(key="sales", title="Выручка (отгрузки)", amount=sales, bold=True),
        PnlLine(key="returns", title="Возвраты с полки", amount=-returns),
        PnlLine(key="cogs", title="Себестоимость проданного (FIFO)", amount=-(cogs - bonus)),
        PnlLine(key="bonus", title="Бонусный товар (себестоимость)", amount=-bonus),
        PnlLine(key="writeoffs", title="Списания товара", amount=-writeoffs),
        PnlLine(key="gross", title="Валовая прибыль", amount=gross, bold=True),
        *[PnlLine(key=f"exp:{n}", title=f"  {n}", amount=-v) for n, v in exp],
        PnlLine(key="opex", title="Операционные расходы", amount=-opex, bold=True),
        PnlLine(key="net", title="Чистая прибыль", amount=gross - opex, bold=True),
    ]
    return lines


class BusinessBalance(BaseModel):
    stock: Decimal
    cash: Decimal
    receivable: Decimal
    staff_cash: Decimal
    supplier_prepaid: Decimal
    payable: Decimal
    client_prepaid: Decimal
    equity: Decimal


@router.get("/finance/business-balance", response_model=BusinessBalance)
async def business_balance(session: Session, user: CurrentUser):
    await check_perm(session, user, "finance.pnl")
    stock_value = (
        await session.scalar(select(func.coalesce(func.sum(StockLot.qty_left * StockLot.unit_cost), 0))) or ZERO
    )
    cash_total = sum((await ledger.cash_balances(session)).values(), ZERO)
    clients = await ledger.balance_totals(session, "client")
    suppliers = await ledger.balance_totals(session, "supplier")
    staff = (
        await session.scalar(
            select(func.coalesce(func.sum(Payment.amount), 0)).where(
                Payment.status == "unconfirmed", Payment.kind == "payment"
            )
        )
        or ZERO
    )
    receivable = sum((-v for v in clients.values() if v < 0), ZERO)
    client_prepaid = sum((v for v in clients.values() if v > 0), ZERO)
    payable = sum((-v for v in suppliers.values() if v < 0), ZERO)
    supplier_prepaid = sum((v for v in suppliers.values() if v > 0), ZERO)
    assets = stock_value + cash_total + receivable + staff + supplier_prepaid
    return BusinessBalance(
        stock=stock_value.quantize(Decimal("0.01")),
        cash=cash_total,
        receivable=receivable,
        staff_cash=staff,
        supplier_prepaid=supplier_prepaid,
        payable=payable,
        client_prepaid=client_prepaid,
        equity=(assets - payable - client_prepaid).quantize(Decimal("0.01")),
    )
