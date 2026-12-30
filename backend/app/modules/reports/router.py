"""Аналитика продаж: одна сводная выборка по строкам заказов с любыми группировками.

Знак: возврат с полки уменьшает продажи (сумма и количество со знаком минус), обмен денег не даёт.
Количество — нетто (отгружено − частично возвращено). Себестоимость пропорциональна нетто-количеству.
"""

import uuid
from datetime import date, datetime, time
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import Date, case, cast, distinct, func, select

from app.core.crud import check_perm
from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import bad_request, forbidden, not_found
from app.core.schemas import ReqStr
from app.modules.catalog.models import Product
from app.modules.crm.models import Client
from app.modules.finance.models import Payment
from app.modules.identity.service import effective_permissions
from app.modules.org.models import Employee
from app.modules.sales.models import SalesOrder, SalesOrderLine
from app.modules.system.audit import audit
from app.modules.system.models import ReportTemplate

router = APIRouter(prefix="/reports", tags=["reports"])

O, L, P, C = SalesOrder, SalesOrderLine, Product, Client  # noqa: E741 — короткие псевдонимы для запросов
Dim = Literal[
    "agent",
    "supervisor",
    "client",
    "product",
    "category",
    "brand",
    "product_group",
    "territory",
    "client_category",
    "direction",
    "warehouse",
    "expeditor",
    "status",
    "kind",
    "price_type",
    "day",
    "month",
    "week",
]
SOLD = ("shipped", "delivered")


def _basis(basis: str):
    return O.shipped_at if basis == "shipped" else O.ordered_at


def _dim(name: str, basis: str):
    at = _basis(basis)
    return {
        "agent": O.agent_id,
        "supervisor": Employee.supervisor_id,
        "client": O.client_id,
        "product": L.product_id,
        "category": P.category_id,
        "brand": P.brand_id,
        "product_group": P.group_id,
        "territory": C.territory_id,
        "client_category": C.category_id,
        "direction": O.trade_direction_id,
        "warehouse": O.warehouse_id,
        "expeditor": O.expeditor_id,
        "status": O.status,
        "kind": O.kind,
        "price_type": O.price_type_id,
        # дата в часовом поясе Ташкента — иначе вечерние заказы попадут в «завтра»
        "day": func.to_char(func.timezone("Asia/Tashkent", at), "YYYY-MM-DD"),
        "week": func.to_char(func.date_trunc("week", func.timezone("Asia/Tashkent", at)), "YYYY-MM-DD"),
        "month": func.to_char(func.timezone("Asia/Tashkent", at), "YYYY-MM"),
    }[name]


class SalesRow(BaseModel):
    keys: dict[str, str | None]
    orders: int
    clients: int
    qty: Decimal
    returned_qty: Decimal
    bonus_qty: Decimal
    gross: Decimal
    discount: Decimal
    sum: Decimal
    cost: Decimal | None = None
    margin: Decimal | None = None
    first_at: datetime | None
    last_at: datetime | None


def _period(d_from: date | None, d_to: date | None):
    start = datetime.combine(d_from, time.min).astimezone() if d_from else None
    end = datetime.combine(d_to, time.max).astimezone() if d_to else None
    return start, end


@router.get("/sales", response_model=list[SalesRow])
async def sales(
    session: Session,
    user: CurrentUser,
    dims: list[Dim] = Query(default=["agent"], max_length=3),
    date_from: date | None = None,
    date_to: date | None = None,
    basis: Literal["ordered", "shipped"] = "shipped",
    status: list[str] = Query(default=list(SOLD)),
    kind: list[str] = Query(default=["sale", "shelf_return"]),
    agent_id: list[uuid.UUID] = Query(default=[]),
    client_id: list[uuid.UUID] = Query(default=[]),
    product_id: list[uuid.UUID] = Query(default=[]),
    category_id: list[uuid.UUID] = Query(default=[]),
    territory_id: list[uuid.UUID] = Query(default=[]),
    trade_direction_id: list[uuid.UUID] = Query(default=[]),
    warehouse_id: list[uuid.UUID] = Query(default=[]),
    expeditor_id: list[uuid.UUID] = Query(default=[]),
    include_bonus: bool = True,
    limit: int = Query(50000, ge=1, le=200000),
):
    await check_perm(session, user, "reports.sales")
    see_cost = "warehouse.cost" in await effective_permissions(session, user)
    sign = case((O.kind == "shelf_return", -1), else_=1)
    net = L.qty - L.returned_qty
    money_sign = case((O.kind == "exchange", 0), else_=sign)
    gross = func.sum(money_sign * case((L.is_bonus, 0), else_=L.price * net))
    line_sum = func.sum(money_sign * L.sum)
    cost = func.sum(sign * func.coalesce(L.cost, 0) * net / L.qty)
    cols = [_dim(d, basis).label(f"k_{d}") for d in dims]
    q = (
        select(
            *cols,
            func.count(distinct(O.id)).label("orders"),
            func.count(distinct(O.client_id)).label("clients"),
            func.sum(sign * case((L.is_bonus, 0), else_=net)).label("qty"),
            func.sum(L.returned_qty).label("returned_qty"),
            func.sum(case((L.is_bonus, L.qty), else_=0)).label("bonus_qty"),
            gross.label("gross"),
            line_sum.label("sum"),
            cost.label("cost"),
            func.min(_basis(basis)).label("first_at"),
            func.max(_basis(basis)).label("last_at"),
        )
        .select_from(L)
        .join(O, O.id == L.order_id)
        .join(P, P.id == L.product_id)
        .join(C, C.id == O.client_id)
    )
    if "supervisor" in dims:
        q = q.outerjoin(Employee, Employee.id == O.agent_id)
    start, end = _period(date_from, date_to)
    at = _basis(basis)
    if start:
        q = q.where(at >= start)
    if end:
        q = q.where(at <= end)
    if status:
        q = q.where(O.status.in_(status))
    if kind:
        q = q.where(O.kind.in_(kind))
    if not include_bonus:
        q = q.where(~L.is_bonus)
    for col, vals in (
        (O.agent_id, agent_id),
        (O.client_id, client_id),
        (L.product_id, product_id),
        (P.category_id, category_id),
        (C.territory_id, territory_id),
        (O.trade_direction_id, trade_direction_id),
        (O.warehouse_id, warehouse_id),
        (O.expeditor_id, expeditor_id),
    ):
        if vals:
            q = q.where(col.in_(vals))
    if cols:
        q = q.group_by(*cols)
    rows = (await session.execute(q.order_by(line_sum.desc()).limit(limit))).all()
    out = []
    for r in rows:
        m = r._mapping
        c = Decimal(m["cost"] or 0).quantize(Decimal("0.01"))
        s = Decimal(m["sum"] or 0)
        g = Decimal(m["gross"] or 0)
        out.append(
            SalesRow(
                keys={d: (str(m[f"k_{d}"]) if m[f"k_{d}"] is not None else None) for d in dims},
                orders=m["orders"],
                clients=m["clients"],
                qty=m["qty"] or 0,
                returned_qty=m["returned_qty"] or 0,
                bonus_qty=m["bonus_qty"] or 0,
                gross=g,
                discount=g - s,
                sum=s,
                cost=c if see_cost else None,
                margin=(s - c) if see_cost else None,
                first_at=m["first_at"],
                last_at=m["last_at"],
            )
        )
    return out


class LineRow(BaseModel):
    order_id: uuid.UUID
    number: str
    ordered_at: datetime
    shipped_at: datetime | None
    kind: str
    status: str
    client_id: uuid.UUID
    agent_id: uuid.UUID | None
    product_id: uuid.UUID
    qty: Decimal
    returned_qty: Decimal
    price: Decimal
    discount_pct: Decimal
    sum: Decimal
    is_bonus: bool


@router.get("/order-lines", response_model=list[LineRow])
async def order_lines(
    session: Session,
    user: CurrentUser,
    date_from: date | None = None,
    date_to: date | None = None,
    limit: int = Query(100000, le=300000),
):
    """Плоская выгрузка строк заказов за период (по дате заявки) — для Excel-экспорта."""
    await check_perm(session, user, "reports.export")
    start, end = _period(date_from, date_to)
    q = select(
        O.id.label("order_id"),
        O.number,
        O.ordered_at,
        O.shipped_at,
        O.kind,
        O.status,
        O.client_id,
        O.agent_id,
        L.product_id,
        L.qty,
        L.returned_qty,
        L.price,
        L.discount_pct,
        L.sum,
        L.is_bonus,
    ).join(O, O.id == L.order_id)
    if start:
        q = q.where(O.ordered_at >= start)
    if end:
        q = q.where(O.ordered_at <= end)
    rows = (await session.execute(q.order_by(O.ordered_at, O.number, L.line_no).limit(limit))).all()
    return [LineRow(**r._mapping) for r in rows]


class DailyRow(BaseModel):
    day: str
    sales: Decimal
    returns: Decimal
    orders: int


@router.get("/daily", response_model=list[DailyRow])
async def daily(session: Session, user: CurrentUser, date_from: date, date_to: date):
    """Продажи по дням для дашборда (по дате отгрузки)."""
    await check_perm(session, user, "reports.sales")
    start, end = _period(date_from, date_to)
    day = cast(func.timezone("Asia/Tashkent", O.shipped_at), Date)
    rows = (
        await session.execute(
            select(
                func.to_char(day, "YYYY-MM-DD"),
                func.sum(case((O.kind == "sale", O.total), else_=0)),
                func.sum(case((O.kind == "shelf_return", O.total), else_=0)),
                func.sum(case((O.kind == "sale", 1), else_=0)),
            )
            .where(O.status.in_(SOLD), O.shipped_at >= start, O.shipped_at <= end)
            .group_by(day)
            .order_by(day)
        )
    ).all()
    return [DailyRow(day=d, sales=s or 0, returns=r or 0, orders=n or 0) for d, s, r, n in rows]


# ---------- шаблоны конструктора ----------
class TemplateIn(BaseModel):
    name: ReqStr = Field(min_length=1, max_length=128)
    config: dict
    shared: bool = True


class TemplateOut(TemplateIn):
    id: uuid.UUID
    created_by: uuid.UUID | None
    created_at: datetime


def _visible(user):
    return (ReportTemplate.shared) | (ReportTemplate.created_by == user.id)


@router.get("/templates", response_model=list[TemplateOut])
async def list_templates(session: Session, user: CurrentUser):
    await check_perm(session, user, "reports.sales")
    rows = (await session.scalars(select(ReportTemplate).where(_visible(user)).order_by(ReportTemplate.name))).all()
    return [TemplateOut.model_validate(r, from_attributes=True) for r in rows]


@router.post("/templates", response_model=TemplateOut, status_code=201)
async def save_template(body: TemplateIn, request: Request, session: Session, user: CurrentUser):
    """Сохранение по имени: свой шаблон с тем же именем перезаписывается."""
    await check_perm(session, user, "reports.sales")
    if len(str(body.config)) > 20000:
        raise bad_request("too_big", "Слишком большая настройка шаблона")
    t = await session.scalar(
        select(ReportTemplate).where(ReportTemplate.name == body.name, ReportTemplate.created_by == user.id)
    )
    if t is None:
        t = ReportTemplate(name=body.name, created_by=user.id, config=body.config, shared=body.shared)
        session.add(t)
    else:
        t.config, t.shared = body.config, body.shared
    await session.flush()
    audit(
        session,
        user_id=user.id,
        entity="report_template",
        entity_id=t.id,
        action="save",
        after=body.model_dump(),
        ip=client_ip(request),
    )
    await session.commit()
    await session.refresh(t)
    return TemplateOut.model_validate(t, from_attributes=True)


@router.delete("/templates/{tid}", status_code=204)
async def delete_template(tid: uuid.UUID, request: Request, session: Session, user: CurrentUser):
    await check_perm(session, user, "reports.sales")
    t = await session.get(ReportTemplate, tid)
    if t is None:
        raise not_found("Шаблон")
    if t.created_by != user.id and user.role_code != "admin":
        raise forbidden()
    audit(
        session,
        user_id=user.id,
        entity="report_template",
        entity_id=t.id,
        action="delete",
        before={"name": t.name},
        ip=client_ip(request),
    )
    await session.delete(t)
    await session.commit()


# ---------- «Заказы по агентам»: карточки, агенты × статус, агенты × категория товара ----------
class Measures(BaseModel):
    sum: Decimal = Decimal(0)
    qty: Decimal = Decimal(0)
    volume: Decimal = Decimal(0)
    weight: Decimal = Decimal(0)
    akb: int = 0
    orders: int = 0


class AgentRow(BaseModel):
    agent_id: uuid.UUID | None
    total: Measures
    shipped: Measures
    delivered: Measures
    paid: Decimal = Decimal(0)
    unconfirmed: Decimal = Decimal(0)


class AgentCategoryRow(BaseModel):
    agent_id: uuid.UUID | None
    category_id: uuid.UUID | None
    m: Measures


class AgentOrdersOut(BaseModel):
    total: Measures
    shipped: Measures
    delivered: Measures
    paid: Decimal
    unconfirmed: Decimal
    agents: list[AgentRow]
    categories: list[AgentCategoryRow]


@router.get("/agent-orders", response_model=AgentOrdersOut)
async def agent_orders(
    session: Session,
    user: CurrentUser,
    date_from: date | None = None,
    date_to: date | None = None,
    basis: Literal["ordered", "shipped"] = "shipped",
    status: list[str] = Query(default=list(SOLD)),
    category_id: list[uuid.UUID] = Query(default=[]),
    product_id: list[uuid.UUID] = Query(default=[]),
    price_type_id: list[uuid.UUID] = Query(default=[]),
    agent_id: list[uuid.UUID] = Query(default=[]),
    territory_id: list[uuid.UUID] = Query(default=[]),
    client_category_id: list[uuid.UUID] = Query(default=[]),
    payment_method_id: list[uuid.UUID] = Query(default=[]),
    product_group_id: list[uuid.UUID] = Query(default=[]),
):
    """Продажи агентов за период: всего / отгружено / доставлено, в разрезе категорий; оплаты агентов.

    Возврат с полки уменьшает продажи, обмен денег не даёт (как в /reports/sales). Бонусы в количество не входят."""
    await check_perm(session, user, "reports.sales")
    sign = case((O.kind == "shelf_return", -1), else_=1)
    net = sign * case((L.is_bonus, 0), else_=L.qty - L.returned_qty)
    money = case((O.kind == "exchange", 0), else_=sign) * L.sum
    measures = (
        func.sum(money).label("sum"),
        func.sum(net).label("qty"),
        func.sum(net * func.coalesce(P.volume, 0)).label("volume"),
        func.sum(net * func.coalesce(P.weight_kg, 0)).label("weight"),
        func.count(distinct(O.client_id)).label("akb"),
        func.count(distinct(O.id)).label("orders"),
    )
    at = _basis(basis)
    start, end = _period(date_from, date_to)

    def base(*cols):
        q = (
            select(*cols, *measures)
            .select_from(L)
            .join(O, O.id == L.order_id)
            .join(P, P.id == L.product_id)
            .join(C, C.id == O.client_id)
            .where(O.kind.in_(("sale", "shelf_return", "exchange")))
        )
        if start:
            q = q.where(at >= start)
        if end:
            q = q.where(at <= end)
        if status:
            q = q.where(O.status.in_(status))
        for col, vals in (
            (P.category_id, category_id),
            (L.product_id, product_id),
            (O.price_type_id, price_type_id),
            (O.agent_id, agent_id),
            (C.territory_id, territory_id),
            (C.category_id, client_category_id),
            (O.payment_method_id, payment_method_id),
            (P.group_id, product_group_id),
        ):
            if vals:
                q = q.where(col.in_(vals))
        return q.group_by(*cols) if cols else q

    def meas(m) -> Measures:
        return Measures(
            sum=m["sum"] or 0,
            qty=m["qty"] or 0,
            volume=Decimal(m["volume"] or 0).quantize(Decimal("0.001")),
            weight=Decimal(m["weight"] or 0).quantize(Decimal("0.001")),
            akb=m["akb"] or 0,
            orders=m["orders"] or 0,
        )

    tot: dict[str | None, Measures] = {}
    for r in (await session.execute(base(O.status.label("st")))).all():
        tot[r._mapping["st"]] = meas(r._mapping)
    all_m = meas((await session.execute(base())).one()._mapping)
    agents: dict[uuid.UUID | None, AgentRow] = {}

    def agent(aid) -> AgentRow:
        return agents.setdefault(
            aid, AgentRow(agent_id=aid, total=Measures(), shipped=Measures(), delivered=Measures())
        )

    for r in (await session.execute(base(O.agent_id.label("a")))).all():
        agent(r._mapping["a"]).total = meas(r._mapping)
    for r in (await session.execute(base(O.agent_id.label("a"), O.status.label("st")))).all():
        st = r._mapping["st"]
        if st in ("shipped", "delivered"):
            setattr(agent(r._mapping["a"]), st, meas(r._mapping))
    cats = [
        AgentCategoryRow(agent_id=r._mapping["a"], category_id=r._mapping["c"], m=meas(r._mapping))
        for r in (await session.execute(base(O.agent_id.label("a"), P.category_id.label("c")))).all()
    ]
    # оплаты агентов за тот же период (по дате оплаты); возврат денег клиенту уменьшает сумму
    pay_sign = case((Payment.kind == "refund", -1), else_=1)
    pq = select(
        Payment.agent_id,
        func.sum(case((Payment.status == "confirmed", pay_sign * Payment.amount), else_=0)),
        func.sum(case((Payment.status == "unconfirmed", pay_sign * Payment.amount), else_=0)),
    ).where(Payment.status.in_(("confirmed", "unconfirmed")))
    if start:
        pq = pq.where(Payment.paid_at >= start)
    if end:
        pq = pq.where(Payment.paid_at <= end)
    if agent_id:
        pq = pq.where(Payment.agent_id.in_(agent_id))
    if payment_method_id:
        pq = pq.where(Payment.payment_method_id.in_(payment_method_id))
    paid = unconf = Decimal(0)
    for aid, ok, wait in (await session.execute(pq.group_by(Payment.agent_id))).all():
        if aid in agents:
            agents[aid].paid, agents[aid].unconfirmed = ok or 0, wait or 0
        paid += ok or 0
        unconf += wait or 0
    return AgentOrdersOut(
        total=all_m,
        shipped=tot.get("shipped", Measures()),
        delivered=tot.get("delivered", Measures()),
        paid=paid,
        unconfirmed=unconf,
        agents=sorted(agents.values(), key=lambda a: -a.total.sum),
        categories=cats,
    )
