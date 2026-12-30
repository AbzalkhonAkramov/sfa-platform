import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from urllib.parse import quote

from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crud import check_perm
from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import AppError, bad_request, not_found
from app.core.schemas import Str
from app.modules.catalog.models import Product
from app.modules.crm.models import Client
from app.modules.finance import ledger
from app.modules.identity.models import User
from app.modules.org.models import Employee
from app.modules.ref.models import MODELS as REF
from app.modules.sales import invoice_xlsx, load_sheet_xlsx
from app.modules.sales import service as svc
from app.modules.sales.models import SalesOrder, SalesOrderLine, SalesOrderStatusLog, Trip
from app.modules.system.audit import audit
from app.modules.system.periods import ensure_open, local_day

router = APIRouter(tags=["orders"])
Kind = Literal["sale", "shelf_return", "exchange"]
Action = Literal["approve", "reject", "ship", "deliver", "cancel", "return", "reopen", "partial_return"]


# ---------- схемы ----------
class LineIn(BaseModel):
    product_id: uuid.UUID
    qty: Decimal = Field(gt=0, max_digits=14, decimal_places=3)
    price: Decimal | None = Field(None, ge=0, max_digits=18, decimal_places=2, description="Пусто — цена из прайса")
    discount_pct: Decimal = Field(Decimal(0), ge=0, le=100, max_digits=5, decimal_places=2)
    is_bonus: bool = False


class OrderIn(BaseModel):
    id: uuid.UUID | None = Field(
        None, description="UUID с устройства: повторная отправка того же заказа не создаёт дубль"
    )
    kind: Kind = "sale"
    client_id: uuid.UUID
    agent_id: uuid.UUID | None = None
    expeditor_id: uuid.UUID | None = None
    warehouse_id: uuid.UUID | None = None
    trade_direction_id: uuid.UUID | None = None
    price_type_id: uuid.UUID | None = None
    payment_method_id: uuid.UUID | None = None
    return_reason_id: uuid.UUID | None = None
    tag_id: uuid.UUID | None = None
    base_order_id: uuid.UUID | None = None
    visit_id: uuid.UUID | None = None
    ordered_at: datetime | None = None
    ship_date: date | None = None
    payment_due: date | None = None
    consignment: bool = False
    comment: Str = Field(None, max_length=1000)
    note: Str = Field(None, max_length=255)
    source: Literal["web", "mobile", "import"] = "web"
    lines: list[LineIn] = Field(min_length=1, max_length=1000)


class OrderPatch(BaseModel):
    """Быстрое редактирование — поля, не влияющие на товар и суммы."""

    expeditor_id: uuid.UUID | None = None
    ship_date: date | None = None
    payment_due: date | None = None
    sub_status: Str = Field(None, max_length=64)
    tag_id: uuid.UUID | None = None
    comment: Str = Field(None, max_length=1000)
    note: Str = Field(None, max_length=255)


class ReturnItem(BaseModel):
    line_id: uuid.UUID
    qty: Decimal = Field(ge=0, max_digits=14, decimal_places=3)


class ActionIn(BaseModel):
    comment: Str = Field(None, max_length=500)
    lines: list[ReturnItem] = []


class BulkIn(BaseModel):
    ids: list[uuid.UUID] = Field(min_length=1, max_length=500)
    action: Action | None = None
    comment: Str = Field(None, max_length=500)
    patch: OrderPatch | None = None

    @model_validator(mode="after")
    def _one(self):
        if bool(self.action) == bool(self.patch):
            raise ValueError("Укажите action или patch")
        if self.action == "partial_return":
            raise ValueError("Частичный возврат делается по одному заказу")
        return self


class LineOut(BaseModel):
    id: uuid.UUID
    line_no: int
    product_id: uuid.UUID
    qty: Decimal
    price: Decimal
    list_price: Decimal | None
    discount_pct: Decimal
    sum: Decimal
    is_bonus: bool
    returned_qty: Decimal
    cost: Decimal | None = None


class LogOut(BaseModel):
    at: datetime
    from_status: str | None
    to_status: str
    action: str
    comment: str | None
    by_name: str | None


class OrderOut(BaseModel):
    id: uuid.UUID
    number: str
    kind: str
    status: str
    sub_status: str | None
    client_id: uuid.UUID
    agent_id: uuid.UUID | None
    expeditor_id: uuid.UUID | None
    warehouse_id: uuid.UUID
    trade_direction_id: uuid.UUID | None
    price_type_id: uuid.UUID | None
    payment_method_id: uuid.UUID | None
    return_reason_id: uuid.UUID | None
    tag_id: uuid.UUID | None
    base_order_id: uuid.UUID | None
    base_order_number: str | None = None
    trip_id: uuid.UUID | None
    trip_seq: int | None
    ordered_at: datetime
    ship_date: date | None
    payment_due: date | None
    consignment: bool
    total: Decimal
    discount_total: Decimal
    cost_total: Decimal | None = None
    qty: Decimal
    returned_qty: Decimal
    bonus_qty: Decimal
    debt_left: Decimal = Decimal(0)
    violations: list[str]
    comment: str | None
    note: str | None
    source: str
    created_at: datetime
    created_by_name: str | None
    updated_at: datetime
    shipped_at: datetime | None
    delivered_at: datetime | None
    cancelled_at: datetime | None
    lines: list[LineOut] | None = None
    status_log: list[LogOut] | None = None


class Page(BaseModel):
    items: list[OrderOut]
    total: int


# ---------- помощники ----------
async def _see_cost(session: AsyncSession, user: User) -> bool:
    from app.modules.identity.service import effective_permissions

    return "warehouse.cost" in await effective_permissions(session, user)


async def _out(
    session: AsyncSession, orders: list[SalesOrder], user: User, with_lines: bool = False, with_log: bool = False
) -> list[OrderOut]:
    if not orders:
        return []
    ids = [o.id for o in orders]
    see_cost = await _see_cost(session, user)
    agg = {
        r[0]: r
        for r in (
            await session.execute(
                select(
                    SalesOrderLine.order_id,
                    func.sum(SalesOrderLine.qty - SalesOrderLine.returned_qty),
                    func.sum(SalesOrderLine.returned_qty),
                )
                .where(SalesOrderLine.order_id.in_(ids))
                .group_by(SalesOrderLine.order_id)
            )
        ).all()
    }
    lines_by: dict[uuid.UUID, list[SalesOrderLine]] = {}
    if with_lines:
        for ln in (
            await session.scalars(
                select(SalesOrderLine).where(SalesOrderLine.order_id.in_(ids)).order_by(SalesOrderLine.line_no)
            )
        ).all():
            lines_by.setdefault(ln.order_id, []).append(ln)
    logs: dict[uuid.UUID, list[LogOut]] = {}
    if with_log:
        for lg, name in (
            await session.execute(
                select(SalesOrderStatusLog, User.full_name)
                .outerjoin(User, User.id == SalesOrderStatusLog.by)
                .where(SalesOrderStatusLog.order_id.in_(ids))
                .order_by(SalesOrderStatusLog.at)
            )
        ).all():
            logs.setdefault(lg.order_id, []).append(
                LogOut(
                    at=lg.at,
                    from_status=lg.from_status,
                    to_status=lg.to_status,
                    action=lg.action,
                    comment=lg.comment,
                    by_name=name,
                )
            )
    bonus = dict(
        (
            await session.execute(
                select(SalesOrderLine.order_id, func.sum(SalesOrderLine.qty))
                .where(SalesOrderLine.order_id.in_(ids), SalesOrderLine.is_bonus)
                .group_by(SalesOrderLine.order_id)
            )
        ).all()
    )
    debt_clients = list({o.client_id for o in orders if o.kind == "sale" and o.status in svc.SHIPPED})
    debts = await ledger.order_debts(session, debt_clients)
    base_ids = {o.base_order_id for o in orders if o.base_order_id}
    base_numbers = (
        dict((await session.execute(select(SalesOrder.id, SalesOrder.number).where(SalesOrder.id.in_(base_ids)))).all())
        if base_ids
        else {}
    )
    user_ids = {o.created_by for o in orders if o.created_by}
    names = (
        dict((await session.execute(select(User.id, User.full_name).where(User.id.in_(user_ids)))).all())
        if user_ids
        else {}
    )
    out = []
    for o in orders:
        a = agg.get(o.id)
        out.append(
            OrderOut(
                **{
                    f: getattr(o, f)
                    for f in OrderOut.model_fields
                    if hasattr(o, f) and f not in ("lines", "status_log", "cost_total")
                },
                base_order_number=base_numbers.get(o.base_order_id),
                cost_total=o.cost_total if see_cost else None,
                qty=a[1] if a else 0,
                returned_qty=a[2] if a else 0,
                bonus_qty=bonus.get(o.id) or 0,
                created_by_name=names.get(o.created_by),
                debt_left=debts.get(o.id, 0),
                lines=[
                    LineOut(
                        **{f: getattr(ln, f) for f in LineOut.model_fields if f != "cost"},
                        cost=ln.cost if see_cost else None,
                    )
                    for ln in lines_by.get(o.id, [])
                ]
                if with_lines
                else None,
                status_log=logs.get(o.id, []) if with_log else None,
            )
        )
    return out


# Полевые роли видят только свои заказы (агент — как автор, экспедитор — на доставке).
OWN_SCOPE = {"agent": SalesOrder.agent_id, "expeditor": SalesOrder.expeditor_id}


async def _own_employee(session: AsyncSession, user: User) -> uuid.UUID | None:
    if user.role_code not in OWN_SCOPE:
        return None
    emp = await session.scalar(select(Employee.id).where(Employee.user_id == user.id))
    return emp or uuid.UUID(int=0)  # роль без карточки сотрудника — не видит ничего


async def _scope(session: AsyncSession, user: User, stmt):
    emp = await _own_employee(session, user)
    return stmt if emp is None else stmt.where(OWN_SCOPE[user.role_code] == emp)


async def _load(session: AsyncSession, order_id: uuid.UUID, lock: bool = False, user: User | None = None) -> SalesOrder:
    q = select(SalesOrder).where(SalesOrder.id == order_id)
    if user is not None:
        q = await _scope(session, user, q)
    if lock:
        q = q.with_for_update()
    o = await session.scalar(q)
    if o is None:
        raise not_found("Заказ")
    return o


def _snap(o: SalesOrder, lines: list[SalesOrderLine] | None = None) -> dict:
    d = {
        f: getattr(o, f)
        for f in (
            "number",
            "kind",
            "status",
            "client_id",
            "agent_id",
            "warehouse_id",
            "price_type_id",
            "total",
            "expeditor_id",
            "ship_date",
            "sub_status",
            "comment",
        )
    }
    if lines is not None:
        d["lines"] = [
            {
                "product_id": ln.product_id,
                "qty": ln.qty,
                "price": ln.price,
                "discount_pct": ln.discount_pct,
                "is_bonus": ln.is_bonus,
            }
            for ln in lines
        ]
    return d


async def _fill(
    session: AsyncSession, order: SalesOrder, body: OrderIn, user: User
) -> tuple[list[SalesOrderLine], object]:
    head = body.model_dump(exclude={"lines"})
    if user.role_code == "agent":  # агент оформляет заказы только на себя
        head["agent_id"] = await _own_employee(session, user)
    data = await svc.resolve_head(session, head)
    client = data.pop("client")
    for f in (
        "kind",
        "client_id",
        "agent_id",
        "expeditor_id",
        "warehouse_id",
        "trade_direction_id",
        "price_type_id",
        "payment_method_id",
        "return_reason_id",
        "tag_id",
        "base_order_id",
        "visit_id",
        "ship_date",
        "payment_due",
        "consignment",
        "comment",
        "note",
        "source",
    ):
        setattr(order, f, data.get(f))
    order.ordered_at = body.ordered_at or order.ordered_at or svc.now()
    lines = await svc.build_lines(session, body.kind, order.price_type_id, [ln.model_dump() for ln in body.lines])
    return lines, client


async def _apply_rules(session: AsyncSession, order: SalesOrder, lines: list[SalesOrderLine], client) -> None:
    svc.totals(order, lines)
    order.violations = await svc.check_rules(session, order, lines, client)
    order.status = "new"  # одобрения нет: замечания только показываются, заказ сразу в работе


# ---------- заказы ----------
@router.get("/orders", response_model=Page)
async def list_orders(
    session: Session,
    user: CurrentUser,
    status: list[str] = Query(default=[]),
    kind: list[str] = Query(default=[]),
    client_id: uuid.UUID | None = None,
    agent_id: list[uuid.UUID] = Query(default=[]),
    expeditor_id: uuid.UUID | None = None,
    warehouse_id: uuid.UUID | None = None,
    trip_id: uuid.UUID | None = None,
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    ids: list[uuid.UUID] = Query(default=[]),
    q: str | None = None,
    with_lines: bool = False,
    limit: int = Query(1000, ge=1, le=10000),
    offset: int = Query(0, ge=0),
):
    await check_perm(session, user, "orders.view")
    stmt = await _scope(session, user, select(SalesOrder))
    for col, vals in (
        (SalesOrder.status, status),
        (SalesOrder.kind, kind),
        (SalesOrder.agent_id, agent_id),
        (SalesOrder.id, ids),
    ):
        if vals:
            stmt = stmt.where(col.in_(vals))
    for col, val in (
        (SalesOrder.client_id, client_id),
        (SalesOrder.expeditor_id, expeditor_id),
        (SalesOrder.warehouse_id, warehouse_id),
        (SalesOrder.trip_id, trip_id),
    ):
        if val:
            stmt = stmt.where(col == val)
    if date_from:
        stmt = stmt.where(SalesOrder.ordered_at >= date_from)
    if date_to:
        stmt = stmt.where(SalesOrder.ordered_at <= date_to)
    if q:
        like = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                SalesOrder.number.ilike(like),
                SalesOrder.client_id.in_(select(Client.id).where(Client.name.ilike(like))),
            )
        )
    total = await session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    if with_lines and limit > 500:
        limit = 500
    orders = list(
        (
            await session.scalars(
                stmt.order_by(SalesOrder.ordered_at.desc(), SalesOrder.number.desc()).limit(limit).offset(offset)
            )
        ).all()
    )
    return Page(items=await _out(session, orders, user, with_lines=with_lines), total=total)


@router.get("/orders/{order_id}", response_model=OrderOut)
async def get_order(order_id: uuid.UUID, session: Session, user: CurrentUser):
    await check_perm(session, user, "orders.view")
    return (await _out(session, [await _load(session, order_id, user=user)], user, with_lines=True, with_log=True))[0]


@router.post("/orders", response_model=OrderOut, status_code=201)
async def create_order(body: OrderIn, request: Request, session: Session, user: CurrentUser):
    await check_perm(session, user, "orders.create")
    if body.id and (dup := await session.get(SalesOrder, body.id)) is not None:  # повторная отправка с устройства
        if dup.created_by != user.id:
            raise AppError(409, "id_taken", "Заказ с таким идентификатором уже существует")
        return (await _out(session, [dup], user, with_lines=True, with_log=True))[0]
    order = SalesOrder(number=await svc.next_number(session), created_by=user.id, updated_by=user.id)
    if body.id:
        order.id = body.id
    lines, client = await _fill(session, order, body, user)
    await ensure_open(session, user, "sales", order.ordered_at)
    await _apply_rules(session, order, lines, client)
    session.add(order)
    await session.flush()
    for ln in lines:
        ln.order_id = order.id
        session.add(ln)
    await svc.reserve_lines(session, order, lines, +1)
    svc.log(session, order, None, "create", user, "; ".join(order.violations) or None)
    await session.flush()
    audit(
        session,
        user_id=user.id,
        entity="order",
        entity_id=order.id,
        action="create",
        after=_snap(order, lines),
        ip=client_ip(request),
    )
    await session.commit()
    await session.refresh(order)
    return (await _out(session, [order], user, with_lines=True, with_log=True))[0]


@router.put("/orders/{order_id}", response_model=OrderOut)
async def update_order(order_id: uuid.UUID, body: OrderIn, request: Request, session: Session, user: CurrentUser):
    await check_perm(session, user, "orders.edit")
    order = await _load(session, order_id, lock=True, user=user)
    if order.status not in svc.OPEN:
        raise AppError(
            409, "bad_status", "Редактировать можно заказ «Новый» или «На одобрении» — сначала верните его в «Новый»"
        )
    if body.kind != order.kind:
        raise bad_request("kind_change", "Тип заказа менять нельзя")
    await ensure_open(session, user, "sales", order.ordered_at)
    old = await svc.get_lines(session, order.id)
    before = _snap(order, old)
    await svc.reserve_lines(session, order, old, -1)
    for ln in old:
        await session.delete(ln)
    await session.flush()
    lines, client = await _fill(session, order, body, user)
    await ensure_open(session, user, "sales", order.ordered_at)
    frm = order.status
    await _apply_rules(session, order, lines, client)
    for ln in lines:
        ln.order_id = order.id
        session.add(ln)
    await svc.reserve_lines(session, order, lines, +1)
    order.updated_by = user.id
    svc.log(session, order, frm, "edit", user, "; ".join(order.violations) or None)
    await session.flush()
    audit(
        session,
        user_id=user.id,
        entity="order",
        entity_id=order.id,
        action="update",
        before=before,
        after=_snap(order, lines),
        ip=client_ip(request),
    )
    await session.commit()
    await session.refresh(order)
    return (await _out(session, [order], user, with_lines=True, with_log=True))[0]


async def _patch(session: AsyncSession, order: SalesOrder, patch: dict, user: User) -> None:
    await ensure_open(session, user, "sales", order.ordered_at, patch.get("ordered_at"))
    if order.status in ("cancelled", "rejected", "returned"):
        raise AppError(409, "bad_status", "Закрытый заказ не меняется")
    if patch.get("expeditor_id"):
        e = await session.get(Employee, patch["expeditor_id"])
        if e is None or e.kind != "expeditor":
            raise bad_request("bad_expeditor", "Экспедитор не найден")
    for k, v in patch.items():
        setattr(order, k, v)
    order.updated_by = user.id


@router.patch("/orders/{order_id}", response_model=OrderOut)
async def patch_order(order_id: uuid.UUID, body: OrderPatch, request: Request, session: Session, user: CurrentUser):
    await check_perm(session, user, "orders.edit")
    order = await _load(session, order_id, lock=True, user=user)
    before = _snap(order)
    await _patch(session, order, body.model_dump(exclude_unset=True), user)
    await session.flush()
    audit(
        session,
        user_id=user.id,
        entity="order",
        entity_id=order.id,
        action="patch",
        before=before,
        after=_snap(order),
        ip=client_ip(request),
    )
    await session.commit()
    await session.refresh(order)
    return (await _out(session, [order], user, with_lines=True, with_log=True))[0]


async def _act(
    session: AsyncSession, order_id: uuid.UUID, action: str, body: ActionIn, user: User, ip: str | None
) -> SalesOrder:
    await check_perm(session, user, svc.ACTION_PERM[action])
    order = await _load(session, order_id, lock=True, user=user)
    if action == "cancel" and order.status in svc.SHIPPED:
        await check_perm(session, user, "orders.cancel_shipped")
    await ensure_open(session, user, "sales", order.ordered_at)
    before = _snap(order)
    await svc.transition(session, order, action, user, body.comment, [i.model_dump() for i in body.lines])
    await session.flush()
    audit(
        session,
        user_id=user.id,
        entity="order",
        entity_id=order.id,
        action=action,
        before=before,
        after=_snap(order),
        ip=ip,
    )
    return order


@router.post("/orders/{order_id}/actions/{action}", response_model=OrderOut)
async def order_action(
    order_id: uuid.UUID, action: Action, body: ActionIn, request: Request, session: Session, user: CurrentUser
):
    order = await _act(session, order_id, action, body, user, client_ip(request))
    await session.commit()
    await session.refresh(order)
    return (await _out(session, [order], user, with_lines=True, with_log=True))[0]


class BulkResult(BaseModel):
    id: uuid.UUID
    ok: bool
    error: str | None = None


class PrintFilesIn(BaseModel):
    ids: list[uuid.UUID] = Field(min_length=1, max_length=500)
    lang: Literal["ru", "uz"] = "ru"


XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _xlsx(content: bytes, name: str, ascii_name: str) -> Response:
    fname = f"{name} ({date.today():%d-%m-%Y}).xlsx"
    return Response(
        content,
        media_type=XLSX,
        headers={"Content-Disposition": f"attachment; filename={ascii_name}.xlsx; filename*=UTF-8''{quote(fname)}"},
    )


class _PrintData:
    """Заказы (в порядке запроса) со строками, клиентами, сотрудниками и справочниками — для печатных файлов."""

    async def load(self, session: AsyncSession, user: User, ids: list[uuid.UUID]) -> "_PrintData":
        await check_perm(session, user, "orders.view")
        q = await _scope(session, user, select(SalesOrder).where(SalesOrder.id.in_(ids)))
        by_id = {o.id: o for o in (await session.scalars(q)).all()}
        if not by_id:
            raise not_found("Заказ")
        self.orders = [by_id[i] for i in dict.fromkeys(ids) if i in by_id]
        rows = (
            await session.execute(
                select(SalesOrderLine, Product)
                .join(Product, Product.id == SalesOrderLine.product_id)
                .where(SalesOrderLine.order_id.in_(by_id))
                .order_by(SalesOrderLine.line_no)
            )
        ).all()
        self.lines: dict[uuid.UUID, list[tuple[SalesOrderLine, Product]]] = {}
        for ln, p in rows:
            self.lines.setdefault(ln.order_id, []).append((ln, p))
        c_ids = {o.client_id for o in self.orders}
        self.clients = {c.id: c for c in (await session.scalars(select(Client).where(Client.id.in_(c_ids)))).all()}
        e_ids = {x for o in self.orders for x in (o.agent_id, o.expeditor_id) if x}
        self.emps = (
            {e.id: e for e in (await session.scalars(select(Employee).where(Employee.id.in_(e_ids)))).all()}
            if e_ids
            else {}
        )
        self.refs: dict[str, dict[uuid.UUID, str]] = {}
        need = {
            "territory": {c.territory_id for c in self.clients.values() if c.territory_id},
            "product_category": {p.category_id for _, p in rows if p.category_id},
            "price_type": {o.price_type_id for o in self.orders if o.price_type_id},
        }
        for kind, kids in need.items():
            m = REF[kind]
            self.refs[kind] = (
                dict((await session.execute(select(m.id, m.name).where(m.id.in_(kids)))).all()) if kids else {}
            )
        return self

    def ref(self, kind: str, rid) -> str:
        return self.refs[kind].get(rid, "") if rid else ""

    def emp(self, eid, phone: bool = True) -> str:
        e = self.emps.get(eid)
        if e is None:
            return ""
        return f"{e.full_name} ({e.phone})" if phone and e.phone else e.full_name

    def client_name(self, cid, legal: bool = True) -> str:
        c = self.clients.get(cid)
        if c is None:
            return ""
        return f"{c.name} ({c.legal_name})" if legal and c.legal_name else c.name

    def address(self, cid) -> str:
        c = self.clients.get(cid)
        if c is None:
            return ""
        return ", ".join(x for x in (self.ref("territory", c.territory_id), c.address) if x)


def _pname(p: Product, lang: str) -> str:
    return (p.name_uz or p.name) if lang == "uz" else p.name


@router.post("/orders/invoices.xlsx")
async def invoices_xlsx(body: PrintFilesIn, session: Session, user: CurrentUser):
    """Накладные выбранных заказов одним файлом Excel (порядок — как в запросе), ru или uz."""
    d = await _PrintData().load(session, user, body.ids)
    docs = [
        invoice_xlsx.Invoice(
            number=o.number,
            date=f"{local_day(o.ordered_at):%d.%m.%Y}",
            client=d.client_name(o.client_id),
            address=d.address(o.client_id),
            phone=(d.clients[o.client_id].phone or "") if o.client_id in d.clients else "",
            agent=d.emp(o.agent_id),
            expeditor=d.emp(o.expeditor_id),
            lines=[
                invoice_xlsx.InvoiceLine(_pname(p, body.lang), ln.qty, ln.price, ln.sum)
                for ln, p in d.lines.get(o.id, [])
            ],
        )
        for o in d.orders
    ]
    name = "Yuk xatlari" if body.lang == "uz" else "Накладные"
    return _xlsx(invoice_xlsx.build(docs, body.lang), name, "invoices")


@router.post("/orders/load-sheets.xlsx")
async def load_sheets_xlsx(body: PrintFilesIn, session: Session, user: CurrentUser):
    """Загрузочный лист для водителя: по листу на агента, магазины — колонками.

    Берутся продажи и обмены (возвраты с полки и отменённые/отклонённые заказы не грузятся)."""
    d = await _PrintData().load(session, user, body.ids)
    orders = [o for o in d.orders if o.kind != "shelf_return" and o.status not in ("cancelled", "rejected")]
    by_agent: dict[uuid.UUID | None, list[SalesOrder]] = {}
    for o in orders:
        by_agent.setdefault(o.agent_id, []).append(o)
    sheets = []
    for aid, os_ in by_agent.items():
        clients = list(dict.fromkeys(o.client_id for o in os_))
        col = {cid: j for j, cid in enumerate(clients)}
        sums = [Decimal(0)] * len(clients)
        items: dict[tuple, load_sheet_xlsx.Item] = {}
        for o in os_:
            j = col[o.client_id]
            for ln, p in d.lines.get(o.id, []):
                if not ln.is_bonus:
                    sums[j] += ln.sum
                key = (p.id, ln.is_bonus, Decimal(0) if ln.is_bonus else ln.price)
                it = items.get(key)
                if it is None:
                    it = items[key] = load_sheet_xlsx.Item(
                        product_id=p.id,
                        name=_pname(p, body.lang),
                        category=d.ref("product_category", p.category_id),
                        price=ln.price,
                        per_box=(p.pcs_in_block or 1) * (p.blocks_in_box or 1),
                        bonus=ln.is_bonus,
                    )
                it.qty[j] = it.qty.get(j, Decimal(0)) + ln.qty
        terrs = list(
            dict.fromkeys(
                x for cid in clients if (c := d.clients.get(cid)) and (x := d.ref("territory", c.territory_id))
            )
        )
        exps = list(dict.fromkeys(x for o in os_ if (x := d.emp(o.expeditor_id, phone=False))))
        pts = list(dict.fromkeys(x for o in os_ if (x := d.ref("price_type", o.price_type_id))))
        e = d.emps.get(aid)
        days = sorted({local_day(o.ordered_at) for o in os_})
        sheets.append(
            load_sheet_xlsx.Sheet(
                agent=e.full_name if e else "—",
                agent_phone=(e.phone or "") if e else "",
                date=", ".join(f"{x:%d.%m.%Y}" for x in days[:3]) + (" …" if len(days) > 3 else ""),
                territory=", ".join(terrs),
                expeditor=", ".join(exps),
                price_type=", ".join(pts),
                clients=[d.client_name(cid, legal=False) for cid in clients],
                sums=sums,
                items=list(items.values()),
            )
        )
    name = "Yuklash varaqasi" if body.lang == "uz" else "Загрузочный лист"
    return _xlsx(load_sheet_xlsx.build(sheets, body.lang), name, "load-sheets")


@router.post("/orders/bulk", response_model=list[BulkResult])
async def bulk(body: BulkIn, request: Request, session: Session, user: CurrentUser):
    """Каждый заказ — отдельная транзакция: ошибка одного не отменяет остальные."""
    results = []
    for oid in body.ids:
        try:
            if body.action:
                await _act(session, oid, body.action, ActionIn(comment=body.comment), user, client_ip(request))
            else:
                await check_perm(session, user, "orders.edit")
                order = await _load(session, oid, lock=True, user=user)
                await _patch(session, order, body.patch.model_dump(exclude_unset=True), user)  # type: ignore[union-attr]
                audit(
                    session,
                    user_id=user.id,
                    entity="order",
                    entity_id=oid,
                    action="patch",
                    after=_snap(order),
                    ip=client_ip(request),
                )
            await session.commit()
            results.append(BulkResult(id=oid, ok=True))
        except AppError as e:
            await session.rollback()
            await session.refresh(user)  # после отката объекты сессии устаревают
            results.append(BulkResult(id=oid, ok=False, error=e.detail["message"]))
    return results


# ---------- рейсы ----------
class TripIn(BaseModel):
    trip_date: date
    expeditor_id: uuid.UUID | None = None
    vehicle: Str = Field(None, max_length=64)
    status: Literal["loading", "on_route", "done"] = "loading"
    comment: Str = Field(None, max_length=500)


class TripPatch(BaseModel):
    trip_date: date | None = None
    expeditor_id: uuid.UUID | None = None
    vehicle: Str = Field(None, max_length=64)
    status: Literal["loading", "on_route", "done"] | None = None
    comment: Str = Field(None, max_length=500)


class TripOut(BaseModel):
    id: uuid.UUID
    number: str
    trip_date: date
    expeditor_id: uuid.UUID | None
    vehicle: str | None
    status: str
    comment: str | None
    orders: int
    total: Decimal
    created_at: datetime


class TripOrders(BaseModel):
    order_ids: list[uuid.UUID] = Field(max_length=500)


async def _trips_out(session: AsyncSession, trips: list[Trip]) -> list[TripOut]:
    ids = [t.id for t in trips]
    agg = {
        r[0]: r
        for r in (
            await session.execute(
                select(SalesOrder.trip_id, func.count(), func.sum(SalesOrder.total))
                .where(SalesOrder.trip_id.in_(ids))
                .group_by(SalesOrder.trip_id)
            )
        ).all()
    }
    return [
        TripOut(
            **{
                f: getattr(t, f)
                for f in ("id", "number", "trip_date", "expeditor_id", "vehicle", "status", "comment", "created_at")
            },
            orders=agg[t.id][1] if t.id in agg else 0,
            total=agg[t.id][2] if t.id in agg else 0,
        )
        for t in trips
    ]


async def _check_expeditor(session: AsyncSession, eid: uuid.UUID | None) -> None:
    if eid:
        e = await session.get(Employee, eid)
        if e is None or e.kind != "expeditor":
            raise bad_request("bad_expeditor", "Экспедитор не найден")


@router.get("/trips", response_model=list[TripOut])
async def list_trips(session: Session, user: CurrentUser, limit: int = Query(500, le=5000)):
    await check_perm(session, user, "orders.view")
    return await _trips_out(
        session,
        list(
            (await session.scalars(select(Trip).order_by(Trip.trip_date.desc(), Trip.number.desc()).limit(limit))).all()
        ),
    )


@router.post("/trips", response_model=TripOut, status_code=201)
async def create_trip(body: TripIn, request: Request, session: Session, user: CurrentUser):
    await check_perm(session, user, "orders.status")
    await _check_expeditor(session, body.expeditor_id)
    n = await session.scalar(select(func.nextval("sales.trip_seq")))
    t = Trip(number=f"TR-{n:05d}", **body.model_dump(), created_by=user.id, updated_by=user.id)
    session.add(t)
    await session.flush()
    audit(
        session,
        user_id=user.id,
        entity="trip",
        entity_id=t.id,
        action="create",
        after=body.model_dump(),
        ip=client_ip(request),
    )
    await session.commit()
    await session.refresh(t)
    return (await _trips_out(session, [t]))[0]


@router.patch("/trips/{trip_id}", response_model=TripOut)
async def update_trip(trip_id: uuid.UUID, body: TripPatch, request: Request, session: Session, user: CurrentUser):
    await check_perm(session, user, "orders.status")
    t = await session.get(Trip, trip_id)
    if t is None:
        raise not_found("Рейс")
    patch = body.model_dump(exclude_unset=True)
    await _check_expeditor(session, patch.get("expeditor_id"))
    for k, v in patch.items():
        setattr(t, k, v)
    t.updated_by = user.id
    await session.flush()
    audit(session, user_id=user.id, entity="trip", entity_id=t.id, action="update", after=patch, ip=client_ip(request))
    await session.commit()
    await session.refresh(t)
    return (await _trips_out(session, [t]))[0]


@router.put("/trips/{trip_id}/orders", response_model=TripOut)
async def set_trip_orders(trip_id: uuid.UUID, body: TripOrders, request: Request, session: Session, user: CurrentUser):
    """Состав рейса: заказы «Отгружен»/«Доставлен»; порядок списка = порядок доставки."""
    await check_perm(session, user, "orders.status")
    t = await session.get(Trip, trip_id)
    if t is None:
        raise not_found("Рейс")
    orders = {
        o.id: o
        for o in (
            await session.scalars(select(SalesOrder).where(SalesOrder.id.in_(body.order_ids)).with_for_update())
        ).all()
    }
    if missing := set(body.order_ids) - set(orders):
        raise bad_request("unknown_order", f"Заказы не найдены: {len(missing)}")
    if bad := [o.number for o in orders.values() if o.status not in svc.SHIPPED]:
        raise bad_request("not_shipped", f"В рейс добавляются только отгруженные заказы: {', '.join(bad[:5])}")
    if busy := [o.number for o in orders.values() if o.trip_id and o.trip_id != t.id]:
        raise AppError(409, "in_other_trip", f"Заказы уже в другом рейсе: {', '.join(busy[:5])}")
    for o in (await session.scalars(select(SalesOrder).where(SalesOrder.trip_id == t.id))).all():
        if o.id not in orders:
            o.trip_id = None
            o.trip_seq = None
    for seq, oid in enumerate(body.order_ids, start=1):
        o = orders[oid]
        o.trip_id = t.id
        o.trip_seq = seq
        if t.expeditor_id and not o.expeditor_id:
            o.expeditor_id = t.expeditor_id
    audit(
        session,
        user_id=user.id,
        entity="trip",
        entity_id=t.id,
        action="orders",
        after={"orders": body.order_ids},
        ip=client_ip(request),
    )
    await session.commit()
    return (await _trips_out(session, [t]))[0]
