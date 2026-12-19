"""Планы продаж: установка на месяц, рекомендации по истории, выполнение (по месяцу, по дням,
по дням недели — Outlet), план по товарам.

Факт: заказы агента за месяц по дате отгрузки (отгружен/доставлен) или по дате заявки (все, кроме
отменённых/отклонённых/возвращённых). Возврат с полки по флагу уменьшает сумму и количество.
АКБ — разные клиенты с продажей, заказы — число заказов-продаж. Объём — количество × объём товара.
Рабочие дни — все дни месяца, кроме воскресений; прогноз = факт / отработано × рабочих дней.
"""

import calendar
import uuid
from datetime import date, datetime, time
from decimal import Decimal
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import case, delete, distinct, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crud import check_perm
from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import bad_request
from app.modules.catalog.models import Product
from app.modules.crm.models import Client, ClientAssignment
from app.modules.org.models import Employee
from app.modules.plans.models import PlanProduct, PlanTarget
from app.modules.ref.models import MODELS
from app.modules.sales.models import SalesOrder, SalesOrderLine
from app.modules.system.audit import audit

router = APIRouter(prefix="/plans", tags=["plans"])
TZ = ZoneInfo("Asia/Tashkent")
O, L, P = SalesOrder, SalesOrderLine, Product  # noqa: E741
Basis = Literal["shipped", "ordered"]
METRICS = ("sum", "qty", "volume", "akb", "orders")
EDIT_PERM, VIEW_PERM = "team.kpi", "reports.sales"


# ---------- календарь ----------
def _month_bounds(year: int, month: int) -> tuple[datetime, datetime]:
    last = calendar.monthrange(year, month)[1]
    return (
        datetime.combine(date(year, month, 1), time.min, TZ),
        datetime.combine(date(year, month, last), time.max, TZ),
    )


def _work_days(year: int, month: int, today: date | None = None) -> tuple[int, int]:
    """(рабочих дней в месяце, отработано на сегодня) — воскресенье выходной."""
    today = today or datetime.now(TZ).date()
    last = calendar.monthrange(year, month)[1]
    days = [date(year, month, d) for d in range(1, last + 1) if date(year, month, d).weekday() != 6]
    return len(days), sum(1 for d in days if d <= today)


def _check_month(year: int, month: int) -> None:
    if not (2000 <= year <= 2100 and 1 <= month <= 12):
        raise bad_request("bad_month", "Неверный год или месяц")


# ---------- факт ----------
def _scope(
    q,
    year: int,
    month: int,
    basis: Basis,
    shelf_returns: bool,
    *,
    category_id: list[uuid.UUID] | None = None,
    supervisor_id: uuid.UUID | None = None,
    agent_id: list[uuid.UUID] | None = None,
    month_range: tuple[datetime, datetime] | None = None,
):
    """Строки заказов месяца, которые идут в факт плана."""
    at = O.shipped_at if basis == "shipped" else O.ordered_at
    start, end = month_range or _month_bounds(year, month)
    q = (
        q.select_from(L)
        .join(O, O.id == L.order_id)
        .join(P, P.id == L.product_id)
        .where(at >= start, at <= end, O.agent_id.is_not(None))
        .where(O.kind.in_(("sale", "shelf_return") if shelf_returns else ("sale",)))
    )
    if basis == "shipped":
        q = q.where(O.status.in_(("shipped", "delivered")))
    else:
        q = q.where(O.status.not_in(("cancelled", "rejected", "returned")))
    if category_id:
        q = q.where(P.category_id.in_(category_id))
    if agent_id:
        q = q.where(O.agent_id.in_(agent_id))
    if supervisor_id:
        q = q.where(O.agent_id.in_(select(Employee.id).where(Employee.supervisor_id == supervisor_id)))
    return q


def _fact_query(
    year: int,
    month: int,
    basis: Basis,
    shelf_returns: bool,
    by: list,
    *,
    category_id: list[uuid.UUID] | None = None,
    supervisor_id: uuid.UUID | None = None,
    agent_id: list[uuid.UUID] | None = None,
    month_range: tuple[datetime, datetime] | None = None,
):
    sign = case((O.kind == "shelf_return", -1), else_=1)
    net = case((L.is_bonus, 0), else_=L.qty - L.returned_qty)
    is_sale = O.kind == "sale"
    q = select(
        *by,
        func.coalesce(func.sum(sign * L.sum), 0).label("sum"),
        func.coalesce(func.sum(sign * net), 0).label("qty"),
        func.coalesce(func.sum(sign * net * func.coalesce(P.volume, 0)), 0).label("volume"),
        func.count(distinct(case((is_sale, O.client_id)))).label("akb"),
        func.count(distinct(case((is_sale, O.id)))).label("orders"),
    )
    q = _scope(
        q,
        year,
        month,
        basis,
        shelf_returns,
        category_id=category_id,
        supervisor_id=supervisor_id,
        agent_id=agent_id,
        month_range=month_range,
    )
    if by:
        q = q.group_by(*by)
    return q


def _metrics(m) -> dict:
    return {
        "sum": Decimal(m["sum"] or 0),
        "qty": Decimal(m["qty"] or 0),
        "volume": Decimal(m["volume"] or 0),
        "akb": int(m["akb"] or 0),
        "orders": int(m["orders"] or 0),
    }


def _local_day(at):
    return func.extract("day", func.timezone("Asia/Tashkent", at))


# ---------- схемы ----------
class Metrics(BaseModel):
    sum: Decimal | None = Field(None, ge=0)
    qty: Decimal | None = Field(None, ge=0)
    volume: Decimal | None = Field(None, ge=0)
    akb: int | None = Field(None, ge=0)
    orders: int | None = Field(None, ge=0)


class TargetRow(Metrics):
    agent_id: uuid.UUID | None = None
    category_id: uuid.UUID | None = None


class TargetsIn(BaseModel):
    rows: list[TargetRow] = Field(default_factory=list, max_length=20000)


class TargetsOut(BaseModel):
    year: int
    month: int
    rows: list[TargetRow]
    updated_at: datetime | None = None


class ProductPlanRow(BaseModel):
    agent_id: uuid.UUID
    product_id: uuid.UUID
    qty: Decimal | None = Field(None, ge=0)
    sum: Decimal | None = Field(None, ge=0)


class ProductPlansIn(BaseModel):
    rows: list[ProductPlanRow] = Field(default_factory=list, max_length=100000)


# ---------- установка плана ----------
async def _targets(session: AsyncSession, year: int, month: int) -> list[PlanTarget]:
    return list(
        (await session.scalars(select(PlanTarget).where(PlanTarget.year == year, PlanTarget.month == month))).all()
    )


def _empty(r: Metrics) -> bool:
    return all(getattr(r, k) in (None, 0) for k in METRICS)


@router.get("/targets", response_model=TargetsOut)
async def get_targets(session: Session, user: CurrentUser, year: int, month: int):
    await check_perm(session, user, VIEW_PERM)
    _check_month(year, month)
    rows = await _targets(session, year, month)
    return TargetsOut(
        year=year,
        month=month,
        rows=[TargetRow(**{k: getattr(t, k) for k in ("agent_id", "category_id", *METRICS)}) for t in rows],
        updated_at=max((t.updated_at for t in rows), default=None),
    )


@router.put("/targets", response_model=TargetsOut)
async def put_targets(session: Session, user: CurrentUser, request: Request, year: int, month: int, body: TargetsIn):
    """Сохраняет план месяца целиком: строки, которых нет в запросе (или пустые), удаляются."""
    await check_perm(session, user, EDIT_PERM)
    _check_month(year, month)
    seen: set[tuple] = set()
    for r in body.rows:
        key = (r.agent_id, r.category_id)
        if key in seen:
            raise bad_request("duplicate_row", "Строка плана повторяется")
        seen.add(key)
    agents = {r.agent_id for r in body.rows if r.agent_id}
    cats = {r.category_id for r in body.rows if r.category_id}
    if agents:
        found = set((await session.scalars(select(Employee.id).where(Employee.id.in_(agents)))).all())
        if agents - found:
            raise bad_request("unknown_agent", "Агент не найден")
    if cats:
        cat_model = MODELS["product_category"]
        found = set((await session.scalars(select(cat_model.id).where(cat_model.id.in_(cats)))).all())
        if cats - found:
            raise bad_request("unknown_category", "Категория не найдена")
    before = await _targets(session, year, month)
    await session.execute(delete(PlanTarget).where(PlanTarget.year == year, PlanTarget.month == month))
    kept = [r for r in body.rows if not _empty(r)]
    for r in kept:
        session.add(PlanTarget(year=year, month=month, updated_by=user.id, **r.model_dump()))
    audit(
        session,
        user_id=user.id,
        entity="plans.target",
        entity_id=f"{year}-{month:02d}",
        action="update",
        before={"rows": len(before)},
        after={"rows": len(kept)},
        ip=client_ip(request),
    )
    await session.commit()
    return await get_targets(session, user, year, month)


@router.get("/recommend", response_model=TargetsOut)
async def recommend(
    session: Session,
    user: CurrentUser,
    year: int,
    month: int,
    history: int = Query(1, ge=1, le=12, description="сколько прошлых месяцев усреднять"),
    growth_pct: Decimal = Query(Decimal(0), ge=-100, le=1000),
    basis: Basis = "shipped",
    shelf_returns: bool = False,
):
    """Рекомендация плана: средний факт за прошлые месяцы × (1 + рост%). Ничего не сохраняет."""
    await check_perm(session, user, VIEW_PERM)
    _check_month(year, month)
    y, m0 = divmod(year * 12 + month - 1 - history, 12)
    start = datetime.combine(date(y, m0 + 1, 1), time.min, TZ)
    pm_year, pm = (year, month - 1) if month > 1 else (year - 1, 12)
    end = _month_bounds(pm_year, pm)[1]
    k = (1 + growth_pct / 100) / history
    out: list[TargetRow] = []
    for by, cat in ((O.agent_id, False), (P.category_id, True)):
        q = _fact_query(year, month, basis, shelf_returns, [by.label("key")], month_range=(start, end))
        for r in (await session.execute(q)).all():
            mt = _metrics(r._mapping)
            out.append(
                TargetRow(
                    agent_id=None if cat else r.key,
                    category_id=r.key if cat else None,
                    sum=(mt["sum"] * k).quantize(Decimal("1")) if mt["sum"] > 0 else None,
                    qty=(mt["qty"] * k).quantize(Decimal("1")) if mt["qty"] > 0 else None,
                    volume=(mt["volume"] * k).quantize(Decimal("0.001")) if mt["volume"] > 0 else None,
                    akb=round(mt["akb"] * k) or None,
                    orders=round(mt["orders"] * k) or None,
                )
            )
    return TargetsOut(year=year, month=month, rows=out)


# ---------- выполнение ----------
def _pct(fact: Decimal | int, plan: Decimal | int | None) -> float | None:
    return round(float(fact) / float(plan) * 100, 1) if plan else None


def _forecast(fact: Decimal | int, worked: int, total: int) -> Decimal:
    return (Decimal(fact) / worked * total).quantize(Decimal("0.01")) if worked else Decimal(0)


def _plan_dict(t: PlanTarget | None) -> dict:
    return {k: (getattr(t, k) if t else None) for k in METRICS}


@router.get("/results")
async def results(
    session: Session,
    user: CurrentUser,
    year: int,
    month: int,
    basis: Basis = "shipped",
    shelf_returns: bool = False,
    category_id: list[uuid.UUID] = Query(default=[]),
    supervisor_id: uuid.UUID | None = None,
):
    """Выполнение плана за месяц: агенты (с разбивкой по категориям) и карточки категорий."""
    await check_perm(session, user, VIEW_PERM)
    _check_month(year, month)
    total, worked = _work_days(year, month)
    flt = {"category_id": category_id, "supervisor_id": supervisor_id}
    targets = await _targets(session, year, month)
    agent_plan = {t.agent_id: t for t in targets if t.agent_id and not t.category_id}
    cat_plan = {t.category_id: t for t in targets if t.category_id and not t.agent_id}
    agent_cat_plan = {(t.agent_id, t.category_id): t for t in targets if t.agent_id and t.category_id}

    by_agent = {
        r.agent_id: _metrics(r._mapping)
        for r in (await session.execute(_fact_query(year, month, basis, shelf_returns, [O.agent_id], **flt))).all()
    }
    by_agent_cat: dict[uuid.UUID, list] = {}
    q = _fact_query(year, month, basis, shelf_returns, [O.agent_id, P.category_id], **flt)
    for r in (await session.execute(q)).all():
        by_agent_cat.setdefault(r.agent_id, []).append((r.category_id, _metrics(r._mapping)))
    by_cat = {
        r.category_id: _metrics(r._mapping)
        for r in (await session.execute(_fact_query(year, month, basis, shelf_returns, [P.category_id], **flt))).all()
    }
    total_fact = _metrics(
        (await session.execute(_fact_query(year, month, basis, shelf_returns, [], **flt))).one()._mapping
    )

    emp_q = select(Employee.id).where(Employee.kind.in_(("agent", "vanseller")))
    if supervisor_id:
        emp_q = emp_q.where(Employee.supervisor_id == supervisor_id)
    active = set((await session.scalars(emp_q.where(Employee.is_active))).all())
    agent_ids = (active | set(agent_plan) | set(by_agent)) & set((await session.scalars(emp_q)).all())

    zero = {k: Decimal(0) if k in ("sum", "qty", "volume") else 0 for k in METRICS}

    def row(plan: dict, fact: dict) -> dict:
        return {
            "plan": plan,
            "fact": fact,
            "pct": _pct(fact["sum"], plan["sum"]),
            "forecast": _forecast(fact["sum"], worked, total),
            "forecast_pct": _pct(_forecast(fact["sum"], worked, total), plan["sum"]),
            "need_per_day": (
                max(Decimal(0), (Decimal(plan["sum"]) - fact["sum"]) / (total - worked)).quantize(Decimal("0.01"))
                if plan["sum"] and total > worked
                else None
            ),
        }

    agents = []
    for aid in agent_ids:
        cats = [
            {"category_id": cid, **row(_plan_dict(agent_cat_plan.get((aid, cid))), f)}
            for cid, f in sorted(by_agent_cat.get(aid, []), key=lambda x: -x[1]["sum"])
        ]
        agents.append(
            {"agent_id": aid, **row(_plan_dict(agent_plan.get(aid)), by_agent.get(aid, zero)), "categories": cats}
        )
    agents.sort(key=lambda a: -(a["plan"]["sum"] or 0))
    categories = [
        {"category_id": cid, **row(_plan_dict(cat_plan.get(cid)), by_cat.get(cid, zero))}
        for cid in set(cat_plan) | set(by_cat)
        if not category_id or cid in category_id
    ]
    categories.sort(key=lambda c: (c["plan"]["sum"] is None, -(c["plan"]["sum"] or 0)))
    plan_total = {k: sum((getattr(t, k) or 0) for t in agent_plan.values() if t.agent_id in agent_ids) for k in METRICS}
    return {
        "year": year,
        "month": month,
        "work_days": total,
        "worked": worked,
        "left": total - worked,
        "total": row(plan_total, total_fact),
        "agents": agents,
        "categories": categories,
    }


@router.get("/daily")
async def daily(
    session: Session,
    user: CurrentUser,
    year: int,
    month: int,
    basis: Basis = "shipped",
    shelf_returns: bool = False,
    category_id: list[uuid.UUID] = Query(default=[]),
    supervisor_id: uuid.UUID | None = None,
):
    """Факт по дням месяца для каждого агента (сумма, количество, объём, АКБ, заказы)."""
    await check_perm(session, user, VIEW_PERM)
    _check_month(year, month)
    at = O.shipped_at if basis == "shipped" else O.ordered_at
    day = _local_day(at).label("day")
    q = _fact_query(
        year, month, basis, shelf_returns, [O.agent_id, day], category_id=category_id, supervisor_id=supervisor_id
    )
    days: dict[uuid.UUID, dict[int, dict]] = {}
    for r in (await session.execute(q)).all():
        days.setdefault(r.agent_id, {})[int(r.day)] = _metrics(r._mapping)
    total, worked = _work_days(year, month)
    return {
        "year": year,
        "month": month,
        "days_in_month": calendar.monthrange(year, month)[1],
        "sundays": [
            d for d in range(1, calendar.monthrange(year, month)[1] + 1) if date(year, month, d).weekday() == 6
        ],
        "work_days": total,
        "worked": worked,
        "left": total - worked,
        "agents": [{"agent_id": a, "days": d} for a, d in days.items()],
    }


@router.get("/outlet")
async def outlet(
    session: Session,
    user: CurrentUser,
    year: int,
    month: int,
    basis: Basis = "shipped",
    shelf_returns: bool = False,
    supervisor_id: uuid.UUID | None = None,
):
    """Outlet: по дням недели (1=Пн … 7=Вс) — ОКБ (клиенты маршрута), АКБ (из них с продажей), факт и прогноз.

    Прогноз дня недели = факт / прошедших таких дней × таких дней в месяце."""
    await check_perm(session, user, VIEW_PERM)
    _check_month(year, month)
    at = O.shipped_at if basis == "shipped" else O.ordered_at
    isodow = func.extract("isodow", func.timezone("Asia/Tashkent", at)).label("dow")
    fact_q = _fact_query(year, month, basis, shelf_returns, [O.agent_id, isodow], supervisor_id=supervisor_id)
    fact: dict[uuid.UUID, dict[int, dict]] = {}
    for r in (await session.execute(fact_q)).all():
        fact.setdefault(r.agent_id, {})[int(r.dow)] = _metrics(r._mapping)

    # маршрут: клиент × агент × день недели
    wd = func.unnest(ClientAssignment.weekdays).label("dow")
    route_q = (
        select(ClientAssignment.employee_id, ClientAssignment.client_id, wd)
        .join(Client, Client.id == ClientAssignment.client_id)
        .where(Client.is_active)
    )
    if supervisor_id:
        route_q = route_q.where(
            ClientAssignment.employee_id.in_(select(Employee.id).where(Employee.supervisor_id == supervisor_id))
        )
    route: dict[uuid.UUID, dict[int, set]] = {}
    all_clients: dict[uuid.UUID, set] = {}
    for emp, cl, dow in (await session.execute(route_q)).all():
        route.setdefault(emp, {}).setdefault(int(dow), set()).add(cl)
        all_clients.setdefault(emp, set()).add(cl)

    # клиенты с продажей (агент × день недели) — для АКБ среди клиентов маршрута
    sold_q = _scope(
        select(O.agent_id, O.client_id, isodow).where(O.kind == "sale").distinct(),
        year,
        month,
        basis,
        shelf_returns,
        supervisor_id=supervisor_id,
    )
    sold: dict[uuid.UUID, dict[int, set]] = {}
    sold_any: dict[uuid.UUID, set] = {}
    for a, cl, dow in (await session.execute(sold_q)).all():
        sold.setdefault(a, {}).setdefault(int(dow), set()).add(cl)
        sold_any.setdefault(a, set()).add(cl)

    today = datetime.now(TZ).date()
    last = calendar.monthrange(year, month)[1]
    occ = {d: 0 for d in range(1, 8)}
    passed = {d: 0 for d in range(1, 8)}
    for n in range(1, last + 1):
        d = date(year, month, n)
        occ[d.isoweekday()] += 1
        if d <= today:
            passed[d.isoweekday()] += 1

    agents = []
    for aid in set(fact) | set(route):
        week = {}
        for dow in range(1, 8):
            f = fact.get(aid, {}).get(dow)
            okb = route.get(aid, {}).get(dow, set())
            week[dow] = {
                "fact": f,
                "forecast": {
                    k: (f[k] / passed[dow] * occ[dow]).quantize(Decimal("0.01")) if f and passed[dow] else Decimal(0)
                    for k in ("sum", "qty", "volume")
                },
                "okb": len(okb),
                "akb": len(okb & sold.get(aid, {}).get(dow, set())),
            }
        agents.append(
            {
                "agent_id": aid,
                "week": week,
                "okb": len(all_clients.get(aid, set())),
                "akb": len(all_clients.get(aid, set()) & sold_any.get(aid, set())),
            }
        )
    total, worked = _work_days(year, month)
    return {
        "year": year,
        "month": month,
        "work_days": total,
        "worked": worked,
        "left": total - worked,
        "weekday_count": occ,
        "agents": agents,
    }


# ---------- план по товарам ----------
@router.get("/products")
async def product_plans(
    session: Session,
    user: CurrentUser,
    year: int,
    month: int,
    basis: Basis = "shipped",
    shelf_returns: bool = False,
):
    """План по товарам (агент × товар) и факт за месяц."""
    await check_perm(session, user, VIEW_PERM)
    _check_month(year, month)
    plans = (
        await session.scalars(select(PlanProduct).where(PlanProduct.year == year, PlanProduct.month == month))
    ).all()
    q = _fact_query(year, month, basis, shelf_returns, [O.agent_id, L.product_id])
    facts = {(r.agent_id, r.product_id): _metrics(r._mapping) for r in (await session.execute(q)).all()}
    keys = {(p.agent_id, p.product_id): p for p in plans}
    return {
        "year": year,
        "month": month,
        "rows": [
            {
                "agent_id": a,
                "product_id": pr,
                "plan_qty": keys[(a, pr)].qty if (a, pr) in keys else None,
                "plan_sum": keys[(a, pr)].sum if (a, pr) in keys else None,
                "fact_qty": facts.get((a, pr), {}).get("qty", Decimal(0)),
                "fact_sum": facts.get((a, pr), {}).get("sum", Decimal(0)),
            }
            for a, pr in set(keys) | set(facts)
        ],
    }


@router.put("/products")
async def put_product_plans(
    session: Session, user: CurrentUser, request: Request, year: int, month: int, body: ProductPlansIn
):
    """Сохраняет план по товарам на месяц целиком (пустые строки удаляются)."""
    await check_perm(session, user, EDIT_PERM)
    _check_month(year, month)
    seen: set[tuple] = set()
    for r in body.rows:
        if (r.agent_id, r.product_id) in seen:
            raise bad_request("duplicate_row", "Строка плана повторяется")
        seen.add((r.agent_id, r.product_id))
    agents = {r.agent_id for r in body.rows}
    prods = {r.product_id for r in body.rows}
    if agents - set((await session.scalars(select(Employee.id).where(Employee.id.in_(agents)))).all()):
        raise bad_request("unknown_agent", "Агент не найден")
    if prods - set((await session.scalars(select(Product.id).where(Product.id.in_(prods)))).all()):
        raise bad_request("unknown_product", "Товар не найден")
    old = await session.scalar(
        select(func.count()).select_from(PlanProduct).where(PlanProduct.year == year, PlanProduct.month == month)
    )
    await session.execute(delete(PlanProduct).where(PlanProduct.year == year, PlanProduct.month == month))
    kept = [r for r in body.rows if (r.qty or 0) > 0 or (r.sum or 0) > 0]
    for r in kept:
        session.add(PlanProduct(year=year, month=month, updated_by=user.id, **r.model_dump()))
    audit(
        session,
        user_id=user.id,
        entity="plans.product",
        entity_id=f"{year}-{month:02d}",
        action="update",
        before={"rows": old},
        after={"rows": len(kept)},
        ip=client_ip(request),
    )
    await session.commit()
    return await product_plans(session, user, year, month)
