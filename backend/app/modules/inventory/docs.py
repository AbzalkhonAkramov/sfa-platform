"""Складские документы (поступление, перемещение, инвентаризация, списание, возврат поставщику)
и отчёты по остаткам. Статусы: draft → (pending для поступлений) → confirmed → cancelled."""

import uuid
from collections import defaultdict
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import and_, case, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crud import check_perm
from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import AppError, bad_request, not_found
from app.core.schemas import Str
from app.modules.catalog.models import Product
from app.modules.finance import ledger
from app.modules.identity.models import User
from app.modules.identity.service import effective_permissions
from app.modules.inventory import stock
from app.modules.inventory.models import (
    DOC_PREFIX,
    StockBalance,
    StockDoc,
    StockDocLine,
    StockLot,
    StockMovement,
    Supplier,
    Warehouse,
)
from app.modules.ref.models import MODELS
from app.modules.system.audit import audit
from app.modules.system.models import AuditLog
from app.modules.system.periods import ensure_open

Kind = Literal["purchase", "transfer", "adjustment", "writeoff", "supplier_return"]
Action = Literal["draft", "submit", "confirm"]

EDIT_PERM = {
    "purchase": "warehouse.purchases",
    "transfer": "warehouse.transfers",
    "adjustment": "warehouse.adjustments",
    "writeoff": "warehouse.writeoffs",
    "supplier_return": "warehouse.purchases",
}
CONFIRM_PERM = {**EDIT_PERM, "purchase": "warehouse.purchases_confirm"}
TITLE = {
    "purchase": "Поступление",
    "transfer": "Перемещение",
    "adjustment": "Инвентаризация",
    "writeoff": "Списание",
    "supplier_return": "Возврат поставщику",
}
ZERO = Decimal(0)

router = APIRouter(tags=["warehouse"])


# ---------- схемы ----------
class LineIn(BaseModel):
    product_id: uuid.UUID
    qty: Decimal = Field(
        ge=0, max_digits=14, decimal_places=3, description="Для инвентаризации — фактическое количество"
    )
    price: Decimal = Field(Decimal(0), ge=0, max_digits=18, decimal_places=2)
    expires_at: date | None = None
    comment: Str = Field(None, max_length=255)


class DocIn(BaseModel):
    kind: Kind
    doc_date: datetime | None = Field(None, description="Пусто — сейчас")
    warehouse_id: uuid.UUID
    to_warehouse_id: uuid.UUID | None = None
    supplier_id: uuid.UUID | None = None
    price_type_id: uuid.UUID | None = None
    sale_price_type_id: uuid.UUID | None = None
    transfer_kind: Literal["regular", "van_load", "van_unload"] | None = None
    reason: Str = Field(None, max_length=255)
    comment: Str = Field(None, max_length=1000)
    extra_cost: Decimal = Field(Decimal(0), ge=0, max_digits=18, decimal_places=2)
    lines: list[LineIn] = Field(min_length=1, max_length=5000)

    @model_validator(mode="after")
    def _check(self):
        if self.kind in ("purchase", "supplier_return") and not self.supplier_id:
            raise ValueError("Укажите поставщика")
        if self.kind == "transfer":
            if not self.to_warehouse_id:
                raise ValueError("Укажите склад-получатель")
            if self.to_warehouse_id == self.warehouse_id:
                raise ValueError("Склады отправителя и получателя совпадают")
            self.transfer_kind = self.transfer_kind or "regular"
        if self.kind != "adjustment" and any(line.qty <= 0 for line in self.lines):
            raise ValueError("Количество в строке должно быть больше нуля")
        if self.kind == "adjustment" and len({line.product_id for line in self.lines}) != len(self.lines):
            raise ValueError("Товар указан в инвентаризации дважды")
        if self.kind != "purchase" and self.extra_cost:
            raise ValueError("Доп. расход бывает только у поступления")
        return self


class LineOut(BaseModel):
    id: uuid.UUID
    line_no: int
    product_id: uuid.UUID
    qty: Decimal
    qty_book: Decimal | None
    price: Decimal
    sum: Decimal
    expires_at: date | None
    comment: str | None


class DocOut(BaseModel):
    id: uuid.UUID
    kind: str
    number: str
    doc_date: datetime
    status: str
    warehouse_id: uuid.UUID
    to_warehouse_id: uuid.UUID | None
    supplier_id: uuid.UUID | None
    price_type_id: uuid.UUID | None
    sale_price_type_id: uuid.UUID | None
    transfer_kind: str | None
    reason: str | None
    comment: str | None
    extra_cost: Decimal
    qty: Decimal = Field(description="Сумма количеств; для инвентаризации — расхождение (±) после проведения")
    lines_count: int
    sum: Decimal = Field(description="Σ кол-во × цена документа; для инвентаризации — расхождение × себестоимость")
    cost_sum: Decimal | None = Field(
        None, description="Себестоимость движения по партиям (только с правом warehouse.cost)"
    )
    created_at: datetime
    created_by_name: str | None
    updated_at: datetime
    confirmed_at: datetime | None
    confirmed_by_name: str | None
    lines: list[LineOut] | None = None


class Page(BaseModel):
    items: list[DocOut]
    total: int


# ---------- помощники ----------
def _now() -> datetime:
    return datetime.now(UTC)


async def _perms(session: AsyncSession, user: User) -> set[str]:
    return await effective_permissions(session, user)


async def _need(session: AsyncSession, user: User, perm: str) -> None:
    await check_perm(session, user, perm)


async def _load(session: AsyncSession, doc_id: uuid.UUID, lock: bool = False) -> StockDoc:
    q = select(StockDoc).where(StockDoc.id == doc_id)
    if lock:
        q = q.with_for_update()
    doc = await session.scalar(q)
    if doc is None:
        raise not_found("Документ")
    return doc


async def _lines(session: AsyncSession, doc_id: uuid.UUID) -> list[StockDocLine]:
    return list(
        (
            await session.scalars(
                select(StockDocLine).where(StockDocLine.doc_id == doc_id).order_by(StockDocLine.line_no)
            )
        ).all()
    )


async def _validate_refs(session: AsyncSession, body: DocIn) -> None:
    for wid in filter(None, [body.warehouse_id, body.to_warehouse_id]):
        w = await session.get(Warehouse, wid)
        if w is None or not w.is_active:
            raise bad_request("bad_warehouse", "Склад не найден или неактивен")
    if body.supplier_id and await session.get(Supplier, body.supplier_id) is None:
        raise bad_request("bad_supplier", "Поставщик не найден")
    for pt in filter(None, [body.price_type_id, body.sale_price_type_id]):
        if await session.get(MODELS["price_type"], pt) is None:
            raise bad_request("bad_price_type", "Тип цены не найден")
    ids = {line.product_id for line in body.lines}
    found = set((await session.scalars(select(Product.id).where(Product.id.in_(ids)))).all())
    if missing := ids - found:
        raise bad_request("unknown_product", f"Товары не найдены: {len(missing)}")


async def _next_number(session: AsyncSession, kind: str) -> str:
    n = await session.scalar(text(f"SELECT nextval('inventory.stock_doc_{kind}_seq')"))
    return f"{DOC_PREFIX[kind]}-{n:05d}"


def _apply_head(doc: StockDoc, body: DocIn) -> None:
    for f in (
        "warehouse_id",
        "to_warehouse_id",
        "supplier_id",
        "price_type_id",
        "sale_price_type_id",
        "transfer_kind",
        "reason",
        "comment",
        "extra_cost",
    ):
        setattr(doc, f, getattr(body, f))
    doc.doc_date = body.doc_date or doc.doc_date or _now()


def _set_lines(session: AsyncSession, doc: StockDoc, body: DocIn) -> None:
    for i, line in enumerate(body.lines, start=1):
        session.add(
            StockDocLine(
                doc_id=doc.id,
                line_no=i,
                product_id=line.product_id,
                qty=line.qty,
                price=line.price,
                expires_at=line.expires_at,
                comment=line.comment,
            )
        )


async def _snapshot(session: AsyncSession, doc: StockDoc) -> dict:
    lines = await _lines(session, doc.id)
    head = {
        c: getattr(doc, c)
        for c in (
            "number",
            "kind",
            "status",
            "doc_date",
            "warehouse_id",
            "to_warehouse_id",
            "supplier_id",
            "price_type_id",
            "transfer_kind",
            "reason",
            "comment",
            "extra_cost",
        )
    }
    head["lines"] = [
        {
            "product_id": ln.product_id,
            "qty": ln.qty,
            "qty_book": ln.qty_book,
            "price": ln.price,
            "expires_at": ln.expires_at,
        }
        for ln in lines
    ]
    return head


async def _out(session: AsyncSession, docs: list[StockDoc], perms: set[str], with_lines: bool = False) -> list[DocOut]:
    if not docs:
        return []
    ids = [d.id for d in docs]
    agg = {
        r.doc_id: r
        for r in (
            await session.execute(
                select(
                    StockDocLine.doc_id,
                    func.count().label("n"),
                    func.sum(StockDocLine.qty).label("qty"),
                    func.sum(StockDocLine.qty * StockDocLine.price).label("sum"),
                    func.sum(StockDocLine.qty - func.coalesce(StockDocLine.qty_book, StockDocLine.qty)).label("delta"),
                )
                .where(StockDocLine.doc_id.in_(ids))
                .group_by(StockDocLine.doc_id)
            )
        ).all()
    }
    # себестоимость: для расходных — сколько ушло со склада-источника, для прихода — сколько пришло
    cost = {
        r.doc_id: r.v
        for r in (
            await session.execute(
                select(StockMovement.doc_id, func.sum(StockMovement.qty * StockMovement.unit_cost).label("v"))
                .join(StockDoc, StockDoc.id == StockMovement.doc_id)
                .where(
                    StockMovement.doc_id.in_(ids),
                    StockMovement.reversal.is_(False),
                    StockMovement.warehouse_id == StockDoc.warehouse_id,
                )
                .group_by(StockMovement.doc_id)
            )
        ).all()
    }
    user_ids = {u for d in docs for u in (d.created_by, d.confirmed_by) if u}
    names = (
        dict((await session.execute(select(User.id, User.full_name).where(User.id.in_(user_ids)))).all())
        if user_ids
        else {}
    )
    see_cost = "warehouse.cost" in perms
    lines_by: dict[uuid.UUID, list[StockDocLine]] = defaultdict(list)
    if with_lines:
        for ln in (
            await session.scalars(
                select(StockDocLine).where(StockDocLine.doc_id.in_(ids)).order_by(StockDocLine.line_no)
            )
        ).all():
            lines_by[ln.doc_id].append(ln)
    out = []
    for d in docs:
        a = agg.get(d.id)
        c = cost.get(d.id)
        qty = (a.delta if d.kind == "adjustment" else a.qty) if a else ZERO
        total = ((a.sum if a else ZERO) or ZERO).quantize(Decimal("0.01"))
        if d.kind == "adjustment":
            total = (c or ZERO).quantize(Decimal("0.01")) if see_cost else ZERO
        out.append(
            DocOut(
                id=d.id,
                kind=d.kind,
                number=d.number,
                doc_date=d.doc_date,
                status=d.status,
                warehouse_id=d.warehouse_id,
                to_warehouse_id=d.to_warehouse_id,
                supplier_id=d.supplier_id,
                price_type_id=d.price_type_id,
                sale_price_type_id=d.sale_price_type_id,
                transfer_kind=d.transfer_kind,
                reason=d.reason,
                comment=d.comment,
                extra_cost=d.extra_cost,
                qty=qty or ZERO,
                lines_count=a.n if a else 0,
                sum=total,
                cost_sum=abs(c).quantize(Decimal("0.01")) if (see_cost and c is not None) else None,
                created_at=d.created_at,
                created_by_name=names.get(d.created_by),
                updated_at=d.updated_at,
                confirmed_at=d.confirmed_at,
                confirmed_by_name=names.get(d.confirmed_by),
                lines=[
                    LineOut(
                        id=ln.id,
                        line_no=ln.line_no,
                        product_id=ln.product_id,
                        qty=ln.qty,
                        qty_book=ln.qty_book,
                        price=ln.price,
                        sum=(ln.qty * ln.price).quantize(Decimal("0.01")),
                        expires_at=ln.expires_at,
                        comment=ln.comment,
                    )
                    for ln in lines_by[d.id]
                ]
                if with_lines
                else None,
            )
        )
    return out


# ---------- проведение ----------
async def _post(session: AsyncSession, doc: StockDoc) -> None:
    lines = await _lines(session, doc.id)
    if not lines:
        raise bad_request("empty", "В документе нет строк")
    for wid in filter(None, [doc.warehouse_id, doc.to_warehouse_id]):
        w = await session.get(Warehouse, wid)
        if w is None or not w.is_active:
            raise bad_request("bad_warehouse", "Склад неактивен — проведение невозможно")
    at = doc.doc_date
    # стабильный порядок блокировок партий — по товару
    ordered = sorted(lines, key=lambda ln: (str(ln.product_id), ln.line_no))

    if doc.kind == "purchase":
        total = sum((ln.qty * ln.price for ln in lines), ZERO)
        k = (1 + doc.extra_cost / total) if (doc.extra_cost and total > 0) else Decimal(1)
        for ln in ordered:
            await stock.receive(
                session,
                warehouse_id=doc.warehouse_id,
                product_id=ln.product_id,
                qty=ln.qty,
                unit_cost=(ln.price * k).quantize(Decimal("0.0001")),
                at=at,
                doc_type=doc.kind,
                doc_id=doc.id,
                line_id=ln.id,
                expires_at=ln.expires_at,
            )
    elif doc.kind in ("writeoff", "supplier_return"):
        for ln in ordered:
            await stock.consume(
                session,
                warehouse_id=doc.warehouse_id,
                product_id=ln.product_id,
                qty=ln.qty,
                at=at,
                doc_type=doc.kind,
                doc_id=doc.id,
                line_id=ln.id,
            )
    elif doc.kind == "transfer":
        assert doc.to_warehouse_id
        for ln in ordered:
            pieces = await stock.consume(
                session,
                warehouse_id=doc.warehouse_id,
                product_id=ln.product_id,
                qty=ln.qty,
                at=at,
                doc_type=doc.kind,
                doc_id=doc.id,
                line_id=ln.id,
            )
            for p in pieces:
                # партия переезжает с прежней себестоимостью, сроком и местом в очереди FIFO
                await stock.receive(
                    session,
                    warehouse_id=doc.to_warehouse_id,
                    product_id=ln.product_id,
                    qty=p.qty,
                    unit_cost=p.unit_cost,
                    at=at,
                    doc_type=doc.kind,
                    doc_id=doc.id,
                    line_id=ln.id,
                    received_at=p.lot.received_at,
                    expires_at=p.lot.expires_at,
                    source_lot_id=p.lot.id,
                    lot_doc_id=p.lot.doc_id,
                )
    elif doc.kind == "adjustment":
        for ln in ordered:
            await stock.lock_open_lots(session, doc.warehouse_id, ln.product_id)
            book = await stock.on_hand(session, doc.warehouse_id, ln.product_id)
            ln.qty_book = book
            delta = ln.qty - book
            if delta > 0:
                cost = ln.price if ln.price > 0 else await stock.average_cost(session, doc.warehouse_id, ln.product_id)
                await stock.receive(
                    session,
                    warehouse_id=doc.warehouse_id,
                    product_id=ln.product_id,
                    qty=delta,
                    unit_cost=cost,
                    at=at,
                    doc_type=doc.kind,
                    doc_id=doc.id,
                    line_id=ln.id,
                    expires_at=ln.expires_at,
                )
            elif delta < 0:
                await stock.consume(
                    session,
                    warehouse_id=doc.warehouse_id,
                    product_id=ln.product_id,
                    qty=-delta,
                    at=at,
                    doc_type=doc.kind,
                    doc_id=doc.id,
                    line_id=ln.id,
                )


async def _post_supplier_debt(session: AsyncSession, doc: StockDoc) -> None:
    """Поступление — наш долг поставщику растёт (минус), возврат поставщику — уменьшается."""
    if doc.kind not in ("purchase", "supplier_return") or not doc.supplier_id:
        return
    total = await session.scalar(
        select(func.coalesce(func.sum(StockDocLine.qty * StockDocLine.price), 0)).where(StockDocLine.doc_id == doc.id)
    )
    amount = Decimal(total or 0).quantize(Decimal("0.01"))
    ledger.post(
        session,
        party_type="supplier",
        party_id=doc.supplier_id,
        amount=-amount if doc.kind == "purchase" else amount,
        doc_type=doc.kind,
        doc_id=doc.id,
        at=doc.doc_date,
        doc_number=doc.number,
        comment="Поступление товара" if doc.kind == "purchase" else "Возврат поставщику",
    )


async def _confirm(session: AsyncSession, doc: StockDoc, user: User) -> None:
    if doc.status not in ("draft", "pending"):
        raise AppError(409, "bad_status", "Документ уже проведён или отменён")
    await _post(session, doc)
    await _post_supplier_debt(session, doc)
    doc.status = "confirmed"
    doc.confirmed_at = _now()
    doc.confirmed_by = user.id


# ---------- эндпоинты документов ----------
@router.get("/stock-docs", response_model=Page)
async def list_docs(
    session: Session,
    user: CurrentUser,
    kind: Kind,
    status: list[str] = Query(default=[]),
    warehouse_id: uuid.UUID | None = None,
    supplier_id: uuid.UUID | None = None,
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    q: str | None = None,
    limit: int = Query(500, ge=1, le=5000),
    offset: int = Query(0, ge=0),
):
    await _need(session, user, EDIT_PERM[kind])
    stmt = select(StockDoc).where(StockDoc.kind == kind)
    if status:
        stmt = stmt.where(StockDoc.status.in_(status))
    if warehouse_id:
        stmt = stmt.where((StockDoc.warehouse_id == warehouse_id) | (StockDoc.to_warehouse_id == warehouse_id))
    if supplier_id:
        stmt = stmt.where(StockDoc.supplier_id == supplier_id)
    if date_from:
        stmt = stmt.where(StockDoc.doc_date >= date_from)
    if date_to:
        stmt = stmt.where(StockDoc.doc_date <= date_to)
    if q:
        stmt = stmt.where(StockDoc.number.ilike(f"%{q.strip()}%") | StockDoc.comment.ilike(f"%{q.strip()}%"))
    total = await session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    docs = list(
        (
            await session.scalars(
                stmt.order_by(StockDoc.doc_date.desc(), StockDoc.number.desc()).limit(limit).offset(offset)
            )
        ).all()
    )
    return Page(items=await _out(session, docs, await _perms(session, user)), total=total)


@router.get("/stock-docs/{doc_id}", response_model=DocOut)
async def get_doc(doc_id: uuid.UUID, session: Session, user: CurrentUser):
    doc = await _load(session, doc_id)
    await _need(session, user, EDIT_PERM[doc.kind])
    return (await _out(session, [doc], await _perms(session, user), with_lines=True))[0]


@router.post("/stock-docs", response_model=DocOut, status_code=201)
async def create_doc(body: DocIn, request: Request, session: Session, user: CurrentUser, action: Action = "draft"):
    await _need(session, user, EDIT_PERM[body.kind])
    if action == "confirm":
        await _need(session, user, CONFIRM_PERM[body.kind])
    await _validate_refs(session, body)
    doc = StockDoc(
        kind=body.kind, number=await _next_number(session, body.kind), created_by=user.id, updated_by=user.id
    )
    _apply_head(doc, body)
    await ensure_open(session, user, f"stock_{doc.kind}", doc.doc_date)
    doc.status = "pending" if (action == "submit" and body.kind == "purchase") else "draft"
    session.add(doc)
    await session.flush()
    _set_lines(session, doc, body)
    await session.flush()
    audit(
        session,
        user_id=user.id,
        entity="stock_doc",
        entity_id=doc.id,
        action="create",
        after=await _snapshot(session, doc),
        ip=client_ip(request),
    )
    if action == "confirm":
        await _confirm(session, doc, user)
        await session.flush()
        audit(
            session,
            user_id=user.id,
            entity="stock_doc",
            entity_id=doc.id,
            action="confirm",
            after=await _snapshot(session, doc),
            ip=client_ip(request),
        )
    await session.commit()
    await session.refresh(doc)
    return (await _out(session, [doc], await _perms(session, user), with_lines=True))[0]


@router.put("/stock-docs/{doc_id}", response_model=DocOut)
async def update_doc(
    doc_id: uuid.UUID, body: DocIn, request: Request, session: Session, user: CurrentUser, action: Action | None = None
):
    doc = await _load(session, doc_id, lock=True)
    await _need(session, user, EDIT_PERM[doc.kind])
    if body.kind != doc.kind:
        raise bad_request("kind_change", "Вид документа менять нельзя")
    if doc.status not in ("draft", "pending"):
        raise AppError(409, "bad_status", "Проведённый или отменённый документ не редактируется")
    if action == "confirm":
        await _need(session, user, CONFIRM_PERM[doc.kind])
    await _validate_refs(session, body)
    await ensure_open(session, user, f"stock_{doc.kind}", doc.doc_date, body.doc_date)
    before = await _snapshot(session, doc)
    _apply_head(doc, body)
    doc.updated_by = user.id
    if action == "submit" and doc.kind == "purchase":
        doc.status = "pending"
    for ln in await _lines(session, doc.id):
        await session.delete(ln)
    await session.flush()
    _set_lines(session, doc, body)
    await session.flush()
    audit(
        session,
        user_id=user.id,
        entity="stock_doc",
        entity_id=doc.id,
        action="update",
        before=before,
        after=await _snapshot(session, doc),
        ip=client_ip(request),
    )
    if action == "confirm":
        await _confirm(session, doc, user)
        await session.flush()
        audit(
            session,
            user_id=user.id,
            entity="stock_doc",
            entity_id=doc.id,
            action="confirm",
            after=await _snapshot(session, doc),
            ip=client_ip(request),
        )
    await session.commit()
    await session.refresh(doc)
    return (await _out(session, [doc], await _perms(session, user), with_lines=True))[0]


async def _transition(doc_id: uuid.UUID, request: Request, session: AsyncSession, user: User, what: str) -> DocOut:
    doc = await _load(session, doc_id, lock=True)
    await ensure_open(session, user, f"stock_{doc.kind}", doc.doc_date)
    await _need(session, user, EDIT_PERM[doc.kind])
    if what == "submit":
        if doc.kind != "purchase" or doc.status != "draft":
            raise AppError(409, "bad_status", "Отправить на подтверждение можно только черновик поступления")
        doc.status = "pending"
    elif what == "confirm":
        await _need(session, user, CONFIRM_PERM[doc.kind])
        await _confirm(session, doc, user)
    elif what == "cancel":
        await _need(session, user, CONFIRM_PERM[doc.kind])
        if doc.status != "confirmed":
            raise AppError(409, "bad_status", "Отменить можно только проведённый документ")
        await stock.reverse(session, doc_id=doc.id, at=_now(), doc_type=doc.kind)
        await ledger.reverse(session, doc.id, "Отмена документа")
        doc.status = "cancelled"
        doc.cancelled_at = _now()
        doc.cancelled_by = user.id
    doc.updated_by = user.id
    await session.flush()
    audit(
        session,
        user_id=user.id,
        entity="stock_doc",
        entity_id=doc.id,
        action=what,
        after=await _snapshot(session, doc),
        ip=client_ip(request),
    )
    await session.commit()
    await session.refresh(doc)
    return (await _out(session, [doc], await _perms(session, user), with_lines=True))[0]


@router.post("/stock-docs/{doc_id}/submit", response_model=DocOut)
async def submit_doc(doc_id: uuid.UUID, request: Request, session: Session, user: CurrentUser):
    return await _transition(doc_id, request, session, user, "submit")


@router.post("/stock-docs/{doc_id}/confirm", response_model=DocOut)
async def confirm_doc(doc_id: uuid.UUID, request: Request, session: Session, user: CurrentUser):
    return await _transition(doc_id, request, session, user, "confirm")


@router.post("/stock-docs/{doc_id}/cancel", response_model=DocOut)
async def cancel_doc(doc_id: uuid.UUID, request: Request, session: Session, user: CurrentUser):
    return await _transition(doc_id, request, session, user, "cancel")


@router.delete("/stock-docs/{doc_id}", status_code=204)
async def delete_doc(doc_id: uuid.UUID, request: Request, session: Session, user: CurrentUser):
    doc = await _load(session, doc_id, lock=True)
    await ensure_open(session, user, f"stock_{doc.kind}", doc.doc_date)
    await _need(session, user, EDIT_PERM[doc.kind])
    if doc.status not in ("draft", "pending"):
        raise AppError(409, "bad_status", "Проведённый документ не удаляется — его можно отменить")
    before = await _snapshot(session, doc)
    await session.delete(doc)
    audit(
        session,
        user_id=user.id,
        entity="stock_doc",
        entity_id=doc_id,
        action="delete",
        before=before,
        ip=client_ip(request),
    )
    await session.commit()


class HistoryItem(BaseModel):
    at: datetime
    action: str
    user_name: str | None
    snapshot: dict | None


@router.get("/stock-docs/{doc_id}/history", response_model=list[HistoryItem])
async def doc_history(doc_id: uuid.UUID, session: Session, user: CurrentUser):
    doc = await _load(session, doc_id)
    await _need(session, user, EDIT_PERM[doc.kind])
    rows = (
        await session.execute(
            select(AuditLog, User.full_name)
            .outerjoin(User, User.id == AuditLog.user_id)
            .where(AuditLog.entity == "stock_doc", AuditLog.entity_id == str(doc_id))
            .order_by(AuditLog.at)
        )
    ).all()
    return [HistoryItem(at=a.at, action=a.action, user_name=name, snapshot=a.after) for a, name in rows]


# ---------- остатки ----------
class StockRow(BaseModel):
    warehouse_id: uuid.UUID
    product_id: uuid.UUID
    on_hand: Decimal
    reserved: Decimal
    available: Decimal
    value: Decimal | None
    nearest_expiry: date | None


@router.get("/stock", response_model=list[StockRow])
async def get_stock(
    session: Session,
    user: CurrentUser,
    warehouse_id: list[uuid.UUID] = Query(default=[]),
    product_id: list[uuid.UUID] = Query(default=[]),
    at: datetime | None = Query(None, description="Остатки на момент времени (по журналу движений)"),
    include_zero: bool = False,
):
    await _need(session, user, "warehouse.stock")
    see_cost = "warehouse.cost" in await _perms(session, user)
    out: list[StockRow] = []
    if at is None:
        lots = (
            select(
                StockLot.warehouse_id,
                StockLot.product_id,
                func.sum(StockLot.qty_left * StockLot.unit_cost).label("value"),
                func.min(StockLot.expires_at).label("exp"),
            )
            .where(StockLot.qty_left > 0)
            .group_by(StockLot.warehouse_id, StockLot.product_id)
            .subquery()
        )
        q = select(StockBalance, lots.c.value, lots.c.exp).outerjoin(
            lots, and_(lots.c.warehouse_id == StockBalance.warehouse_id, lots.c.product_id == StockBalance.product_id)
        )
        if warehouse_id:
            q = q.where(StockBalance.warehouse_id.in_(warehouse_id))
        if product_id:
            q = q.where(StockBalance.product_id.in_(product_id))
        if not include_zero:
            q = q.where((StockBalance.on_hand != 0) | (StockBalance.reserved != 0))
        for b, value, exp in (await session.execute(q)).all():
            out.append(
                StockRow(
                    warehouse_id=b.warehouse_id,
                    product_id=b.product_id,
                    on_hand=b.on_hand,
                    reserved=b.reserved,
                    available=b.on_hand - b.reserved,
                    value=(value or ZERO).quantize(Decimal("0.01")) if see_cost else None,
                    nearest_expiry=exp,
                )
            )
        return out
    q = (
        select(
            StockMovement.warehouse_id,
            StockMovement.product_id,
            func.sum(StockMovement.qty),
            func.sum(StockMovement.qty * StockMovement.unit_cost),
        )
        .where(StockMovement.at <= at)
        .group_by(StockMovement.warehouse_id, StockMovement.product_id)
    )
    if warehouse_id:
        q = q.where(StockMovement.warehouse_id.in_(warehouse_id))
    if product_id:
        q = q.where(StockMovement.product_id.in_(product_id))
    for wid, pid, qty, value in (await session.execute(q)).all():
        if qty == 0 and not include_zero:
            continue
        out.append(
            StockRow(
                warehouse_id=wid,
                product_id=pid,
                on_hand=qty,
                reserved=ZERO,
                available=qty,
                value=(value or ZERO).quantize(Decimal("0.01")) if see_cost else None,
                nearest_expiry=None,
            )
        )
    return out


class LotRow(BaseModel):
    id: uuid.UUID
    warehouse_id: uuid.UUID
    product_id: uuid.UUID
    received_at: datetime
    expires_at: date | None
    unit_cost: Decimal | None
    qty_in: Decimal
    qty_left: Decimal
    doc_type: str | None
    doc_id: uuid.UUID | None
    doc_number: str | None


@router.get("/stock/lots", response_model=list[LotRow])
async def get_lots(
    session: Session,
    user: CurrentUser,
    warehouse_id: list[uuid.UUID] = Query(default=[]),
    product_id: list[uuid.UUID] = Query(default=[]),
    open_only: bool = True,
    limit: int = Query(5000, ge=1, le=20000),
):
    await _need(session, user, "warehouse.stock")
    see_cost = "warehouse.cost" in await _perms(session, user)
    q = select(StockLot, StockDoc.number).outerjoin(StockDoc, StockDoc.id == StockLot.doc_id)
    if open_only:
        q = q.where(StockLot.qty_left > 0)
    if warehouse_id:
        q = q.where(StockLot.warehouse_id.in_(warehouse_id))
    if product_id:
        q = q.where(StockLot.product_id.in_(product_id))
    q = q.order_by(StockLot.warehouse_id, StockLot.product_id, StockLot.received_at, StockLot.created_at).limit(limit)
    rows = (await session.execute(q)).all()
    # партии из возвратов по заказам: номер заказа
    order_ids = [lot.doc_id for lot, _ in rows if lot.doc_type == "order" and lot.doc_id]
    order_numbers: dict = {}
    if order_ids:
        res = await session.execute(
            text("SELECT id, number FROM sales.sales_order WHERE id = ANY(:ids)"), {"ids": order_ids}
        )
        order_numbers = dict(res.all())
    return [
        LotRow(
            id=lot.id,
            warehouse_id=lot.warehouse_id,
            product_id=lot.product_id,
            received_at=lot.received_at,
            expires_at=lot.expires_at,
            unit_cost=lot.unit_cost if see_cost else None,
            qty_in=lot.qty_in,
            qty_left=lot.qty_left,
            doc_type=lot.doc_type,
            doc_id=lot.doc_id,
            doc_number=number or order_numbers.get(lot.doc_id),
        )
        for lot, number in rows
    ]


class MovementRow(BaseModel):
    warehouse_id: uuid.UUID
    product_id: uuid.UUID
    start: Decimal
    end: Decimal
    by_type: dict[str, Decimal] = Field(
        description="Чистое движение за период по виду документа (± шт), с учётом отмен"
    )


@router.get("/stock/movements", response_model=list[MovementRow])
async def get_movements(
    session: Session,
    user: CurrentUser,
    date_from: datetime,
    date_to: datetime,
    warehouse_id: list[uuid.UUID] = Query(default=[]),
):
    await _need(session, user, "warehouse.stock")
    if date_to < date_from:
        raise bad_request("bad_period", "Конец периода раньше начала")
    in_period = and_(StockMovement.at >= date_from, StockMovement.at <= date_to)
    q = (
        select(
            StockMovement.warehouse_id,
            StockMovement.product_id,
            StockMovement.doc_type,
            func.sum(case((StockMovement.at < date_from, StockMovement.qty), else_=0)).label("before"),
            func.sum(case((in_period, StockMovement.qty), else_=0)).label("during"),
        )
        .where(StockMovement.at <= date_to)
        .group_by(StockMovement.warehouse_id, StockMovement.product_id, StockMovement.doc_type)
    )
    if warehouse_id:
        q = q.where(StockMovement.warehouse_id.in_(warehouse_id))
    acc: dict[tuple, MovementRow] = {}
    for wid, pid, dtype, before, during in (await session.execute(q)).all():
        row = acc.setdefault(
            (wid, pid), MovementRow(warehouse_id=wid, product_id=pid, start=ZERO, end=ZERO, by_type={})
        )
        row.start += before
        row.end += before + during
        if during:
            row.by_type[dtype] = row.by_type.get(dtype, ZERO) + during
    return [r for r in acc.values() if r.start or r.end or r.by_type]
