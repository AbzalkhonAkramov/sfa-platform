"""Заказы: сборка из входных данных, замечания, резерв и складские эффекты статусов.

Переходы:
  создан → new (замечания сохраняются в violations, но заказ не останавливают)  резерв +
  approve/reject и pending_approval — только для старых заказов, новые туда не попадают
  ship:    new → shipped                                      резерв −, FIFO-списание (возврат с полки — приход)
  deliver: shipped → delivered
  partial_return: shipped/delivered                           приход возвращённого, сумма заказа уменьшается
  cancel:  pending_approval/new → cancelled                   резерв −
           shipped/delivered → cancelled                      сторно всех движений заказа
  return:  shipped/delivered → returned                       сторно всех движений заказа
  reopen:  shipped/cancelled → new                            (сторно, если было отгружено) + резерв
Долг клиента появится с модулем финансов (этап 5) — точка подключения `client_debt`.
"""

import uuid
from collections import defaultdict
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, bad_request
from app.modules.catalog.models import Product
from app.modules.catalog.router import current_prices
from app.modules.crm.models import Client
from app.modules.finance import ledger
from app.modules.identity.models import User
from app.modules.inventory import stock
from app.modules.inventory.models import StockMovement, Warehouse
from app.modules.org.models import Employee
from app.modules.ref.models import MODELS
from app.modules.sales.models import SalesOrder, SalesOrderLine, SalesOrderStatusLog

ZERO = Decimal(0)
CENT = Decimal("0.01")
OUTGOING = ("sale", "exchange")  # резервируют и списывают товар
OPEN = ("pending_approval", "new")
SHIPPED = ("shipped", "delivered")


def now() -> datetime:
    return datetime.now(UTC)


def money(v: Decimal) -> Decimal:
    return v.quantize(CENT, rounding=ROUND_HALF_UP)


async def client_debt(session: AsyncSession, client_id: uuid.UUID) -> Decimal:
    """Текущий долг клиента (с учётом предоплаты) — из журнала долгов."""
    return await ledger.client_debt(session, client_id)


def post_debt(session: AsyncSession, order: SalesOrder, amount: Decimal, comment: str) -> None:
    """Проводка по долгу клиента от заказа: минус — долг растёт."""
    ledger.post(
        session,
        party_type="client",
        party_id=order.client_id,
        amount=amount,
        doc_type="order",
        doc_id=order.id,
        trade_direction_id=order.trade_direction_id,
        doc_number=order.number,
        comment=comment,
    )


# ---------- сборка заказа ----------
async def resolve_head(session: AsyncSession, data: dict, current: SalesOrder | None = None) -> dict:
    """Проверяет ссылки и подставляет значения по умолчанию: направление — агента, склад — по направлению
    (у ван-селлера — его машина), тип цены — клиента или первый «продажный»."""
    client = await session.get(Client, data["client_id"])
    if client is None or not client.is_active:
        raise bad_request("bad_client", "Клиент не найден или неактивен")
    agent = None
    if not data.get("agent_id"):  # по умолчанию — агент, закреплённый за клиентом (первый слот)
        from app.modules.crm.models import ClientAssignment

        data = {
            **data,
            "agent_id": await session.scalar(
                select(ClientAssignment.employee_id)
                .where(ClientAssignment.client_id == client.id)
                .order_by(ClientAssignment.slot)
                .limit(1)
            ),
        }
    if data.get("agent_id"):
        agent = await session.get(Employee, data["agent_id"])
        if agent is None or agent.kind not in ("agent", "vanseller", "merchandiser") or not agent.is_active:
            raise bad_request("bad_agent", "Агент не найден или неактивен")
    if data.get("expeditor_id"):
        e = await session.get(Employee, data["expeditor_id"])
        if e is None or e.kind != "expeditor":
            raise bad_request("bad_expeditor", "Экспедитор не найден")
    td = data.get("trade_direction_id") or (agent.trade_direction_id if agent else None)
    wh_id = data.get("warehouse_id")
    if not wh_id and agent and agent.kind == "vanseller":
        wh_id = await session.scalar(
            select(Warehouse.id).where(Warehouse.van_employee_id == agent.id, Warehouse.is_active)
        )
    if not wh_id and td:
        wh_id = await session.scalar(
            select(Warehouse.id)
            .where(Warehouse.trade_direction_id == td, Warehouse.kind == "main", Warehouse.is_active)
            .limit(1)
        )
    if not wh_id:
        raise bad_request("no_warehouse", "Не удалось определить склад — укажите склад или направление торговли")
    wh = await session.get(Warehouse, wh_id)
    if wh is None or not wh.is_active:
        raise bad_request("bad_warehouse", "Склад не найден или неактивен")
    pt_model = MODELS["price_type"]
    pt = data.get("price_type_id") or client.price_type_id
    if not pt:
        rows = (
            await session.scalars(select(pt_model).where(pt_model.is_active).order_by(pt_model.sort, pt_model.name))
        ).all()
        pt = next((r.id for r in rows if (r.extra or {}).get("kind") == "sale"), None)
    for field, table in (
        ("price_type_id", "price_type"),
        ("payment_method_id", "payment_method"),
        ("return_reason_id", "return_reason"),
        ("tag_id", "tag"),
        ("trade_direction_id", "trade_direction"),
    ):
        val = pt if field == "price_type_id" else (td if field == "trade_direction_id" else data.get(field))
        if val and await session.get(MODELS[table], val) is None:
            raise bad_request("bad_reference", f"Не найдено: {field}")
    if data.get("kind") in ("shelf_return",) and not data.get("return_reason_id"):
        raise bad_request("reason_required", "Укажите причину возврата")
    return {**data, "client": client, "trade_direction_id": td, "warehouse_id": wh_id, "price_type_id": pt}


async def build_lines(
    session: AsyncSession, kind: str, price_type_id: uuid.UUID | None, items: list[dict]
) -> list[SalesOrderLine]:
    ids = {i["product_id"] for i in items}
    products = {p.id: p for p in (await session.scalars(select(Product).where(Product.id.in_(ids)))).all()}
    if missing := ids - set(products):
        raise bad_request("unknown_product", f"Товары не найдены: {len(missing)}")
    prices = await current_prices(session, list(ids))
    lines = []
    for n, i in enumerate(items, start=1):
        p = products[i["product_id"]]
        list_price = prices.get(p.id, {}).get(str(price_type_id)) if price_type_id else None
        price = i.get("price")
        if price is None:
            if list_price is None and not i.get("is_bonus") and kind != "exchange":
                raise bad_request("no_price", f"Нет цены для «{p.name}» в выбранном типе цены — укажите цену вручную")
            price = list_price or ZERO
        if i.get("is_bonus"):
            price = ZERO
        line = SalesOrderLine(
            line_no=n,
            product_id=p.id,
            qty=i["qty"],
            price=price,
            list_price=list_price,
            discount_pct=i.get("discount_pct") or ZERO,
            is_bonus=bool(i.get("is_bonus")),
            returned_qty=ZERO,
        )
        line.sum = line_sum(kind, line)
        lines.append(line)
    return lines


def line_sum(kind: str, line: SalesOrderLine) -> Decimal:
    if kind == "exchange" or line.is_bonus:
        return ZERO  # обмен денег не меняет, бонус бесплатный
    qty = line.qty - (line.returned_qty or ZERO)
    return money(line.price * qty * (1 - (line.discount_pct or ZERO) / 100))


def totals(order: SalesOrder, lines: list[SalesOrderLine]) -> None:
    order.total = sum((ln.sum for ln in lines), ZERO)
    gross = sum(
        (money(ln.price * (ln.qty - ln.returned_qty)) for ln in lines if not ln.is_bonus and order.kind != "exchange"),
        ZERO,
    )
    order.discount_total = gross - order.total


async def check_rules(
    session: AsyncSession, order: SalesOrder, lines: list[SalesOrderLine], client: Client
) -> list[str]:
    """Замечания к заказу: показываются офису и агенту, заказ не останавливают."""
    v: list[str] = []
    if client.status == "pending":
        v.append("Клиент не подтверждён")
    names = dict(
        (
            await session.execute(
                select(Product.id, Product.name).where(Product.id.in_({ln.product_id for ln in lines}))
            )
        ).all()
    )
    if order.kind in OUTGOING:
        need: dict[uuid.UUID, Decimal] = defaultdict(lambda: ZERO)
        for ln in lines:
            need[ln.product_id] += ln.qty
        for pid, qty in need.items():
            have = await stock.available(session, order.warehouse_id, pid)
            if have < qty:
                v.append(f"Недостаточно остатка: {names.get(pid, '')} (доступно {have.normalize():f})")
    if order.kind == "sale" and client.credit_limit > 0:
        if await client_debt(session, client.id) + order.total > client.credit_limit:
            v.append("Превышен лимит долга")
    for ln in lines:
        if not ln.is_bonus and ln.list_price is not None and ln.price < ln.list_price:
            v.append(f"Цена ниже прайса: {names.get(ln.product_id, '')}")
    return v


async def reserve_lines(session: AsyncSession, order: SalesOrder, lines: list[SalesOrderLine], sign: int) -> None:
    if order.kind not in OUTGOING:
        return
    for ln in sorted(lines, key=lambda x: str(x.product_id)):
        await stock.reserve(session, order.warehouse_id, ln.product_id, ln.qty * sign)


async def get_lines(session: AsyncSession, order_id: uuid.UUID) -> list[SalesOrderLine]:
    return list(
        (
            await session.scalars(
                select(SalesOrderLine).where(SalesOrderLine.order_id == order_id).order_by(SalesOrderLine.line_no)
            )
        ).all()
    )


async def next_number(session: AsyncSession) -> str:
    n = await session.scalar(text("SELECT nextval('sales.order_seq')"))
    return f"ORD-{n:06d}"


def log(
    session: AsyncSession,
    order: SalesOrder,
    frm: str | None,
    action: str,
    user: User | None,
    comment: str | None = None,
) -> None:
    session.add(
        SalesOrderStatusLog(
            order_id=order.id,
            from_status=frm,
            to_status=order.status,
            action=action,
            comment=comment,
            by=user.id if user else None,
        )
    )


# ---------- складские эффекты ----------
async def _defect_warehouse(session: AsyncSession, order: SalesOrder) -> uuid.UUID:
    rows = (await session.scalars(select(Warehouse).where(Warehouse.kind == "defect", Warehouse.is_active))).all()
    same = [w for w in rows if w.trade_direction_id == order.trade_direction_id]
    return (same or rows)[0].id if rows else order.warehouse_id


async def ship(session: AsyncSession, order: SalesOrder, lines: list[SalesOrderLine]) -> None:
    at = now()
    await reserve_lines(session, order, lines, -1)
    cost_total = ZERO
    for ln in sorted(lines, key=lambda x: (str(x.product_id), x.line_no)):
        if order.kind in OUTGOING:
            pieces = await stock.consume(
                session,
                warehouse_id=order.warehouse_id,
                product_id=ln.product_id,
                qty=ln.qty,
                at=at,
                doc_type="order",
                doc_id=order.id,
                line_id=ln.id,
            )
            ln.cost = money(sum((p.qty * p.unit_cost for p in pieces), ZERO))
            if order.kind == "exchange":
                # клиент сдаёт такой же товар — он идёт на склад брака по той же себестоимости
                await stock.receive(
                    session,
                    warehouse_id=await _defect_warehouse(session, order),
                    product_id=ln.product_id,
                    qty=ln.qty,
                    unit_cost=(ln.cost / ln.qty).quantize(Decimal("0.0001")),
                    at=at,
                    doc_type="order",
                    doc_id=order.id,
                    line_id=ln.id,
                )
        else:  # возврат с полки — приход на склад по текущей средней себестоимости
            unit = await stock.average_cost(session, order.warehouse_id, ln.product_id)
            await stock.receive(
                session,
                warehouse_id=order.warehouse_id,
                product_id=ln.product_id,
                qty=ln.qty,
                unit_cost=unit,
                at=at,
                doc_type="order",
                doc_id=order.id,
                line_id=ln.id,
            )
            ln.cost = money(ln.qty * unit)
        cost_total += ln.cost
    order.cost_total = cost_total
    order.shipped_at = at
    totals(order, lines)
    if order.kind == "sale":
        post_debt(session, order, -order.total, "Отгрузка")
    elif order.kind == "shelf_return":
        post_debt(session, order, order.total, "Возврат с полки")


async def unship(session: AsyncSession, order: SalesOrder, lines: list[SalesOrderLine]) -> None:
    await stock.reverse(session, doc_id=order.id, at=now(), doc_type="order")
    await ledger.reverse(session, order.id, "Отмена отгрузки")
    for ln in lines:
        ln.cost = None
        ln.returned_qty = ZERO
        ln.sum = line_sum(order.kind, ln)
    totals(order, lines)
    order.cost_total = None


async def partial_return(
    session: AsyncSession, order: SalesOrder, lines: list[SalesOrderLine], items: list[dict]
) -> Decimal:
    if order.kind != "sale":
        raise bad_request("bad_kind", "Частичный возврат возможен только для продажи")
    by_id = {ln.id: ln for ln in lines}
    at = now()
    returned = ZERO
    for i in sorted(items, key=lambda x: str(x["line_id"])):
        ln = by_id.get(i["line_id"])
        if ln is None:
            raise bad_request("bad_line", "Строка не из этого заказа")
        qty = i["qty"]
        if qty <= 0:
            continue
        if ln.returned_qty + qty > ln.qty:
            raise bad_request("too_much", "Нельзя вернуть больше, чем отгружено")
        unit = (ln.cost or ZERO) / ln.qty
        await stock.receive(
            session,
            warehouse_id=order.warehouse_id,
            product_id=ln.product_id,
            qty=qty,
            unit_cost=unit.quantize(Decimal("0.0001")),
            at=at,
            doc_type="order",
            doc_id=order.id,
            line_id=ln.id,
        )
        ln.returned_qty += qty
        returned += qty
        ln.sum = line_sum(order.kind, ln)
        order.cost_total = (order.cost_total or ZERO) - money(unit * qty)
    if returned == 0:
        raise bad_request("nothing", "Укажите количество к возврату")
    before = order.total
    totals(order, lines)
    post_debt(session, order, before - order.total, "Частичный возврат")
    return returned


# ---------- переходы ----------
ACTIONS: dict[str, tuple[tuple[str, ...], str]] = {
    "approve": (("pending_approval",), "new"),
    "reject": (("pending_approval",), "rejected"),
    "ship": (("new",), "shipped"),
    "deliver": (("shipped",), "delivered"),
    "cancel": (("pending_approval", "new", "shipped", "delivered"), "cancelled"),
    "return": (("shipped", "delivered"), "returned"),
    "reopen": (("shipped", "cancelled"), "new"),
    "partial_return": (("shipped", "delivered"), ""),
}
ACTION_PERM = {
    "approve": "orders.approve",
    "reject": "orders.approve",
    "ship": "orders.status",
    "deliver": "orders.status",
    "cancel": "orders.status",
    "return": "orders.cancel_shipped",
    "reopen": "orders.status",
    "partial_return": "orders.cancel_shipped",
}


async def transition(
    session: AsyncSession,
    order: SalesOrder,
    action: str,
    user: User,
    comment: str | None = None,
    items: list[dict] | None = None,
) -> None:
    allowed, target = ACTIONS[action]
    if order.status not in allowed:
        raise AppError(409, "bad_status", f"Действие недоступно для заказа в статусе «{STATUS_NAMES[order.status]}»")
    frm = order.status
    lines = await get_lines(session, order.id)
    if action == "partial_return":
        qty = await partial_return(session, order, lines, items or [])
        log(session, order, frm, action, user, comment or f"Частичный возврат: {qty.normalize():f} шт")
        return
    if action == "reject" or (action == "cancel" and frm in OPEN):
        await reserve_lines(session, order, lines, -1)
    elif action == "ship":
        await ship(session, order, lines)
    elif action in ("cancel", "return") and frm in SHIPPED:
        await unship(session, order, lines)
    elif action == "reopen":
        if frm == "shipped":
            await unship(session, order, lines)
        await reserve_lines(session, order, lines, +1)
        order.cancelled_at = None
        order.shipped_at = None
    if action == "approve":
        order.violations = []
    if action == "deliver":
        order.delivered_at = now()
    if target in ("cancelled", "returned", "rejected"):
        order.cancelled_at = now()
    order.status = target
    order.updated_by = user.id
    log(session, order, frm, action, user, comment)


STATUS_NAMES = {
    "pending_approval": "На одобрении",
    "new": "Новый",
    "shipped": "Отгружен",
    "delivered": "Доставлен",
    "returned": "Возврат",
    "cancelled": "Отменён",
    "rejected": "Отклонён",
}


async def order_cost_by_line(session: AsyncSession, order_id: uuid.UUID) -> dict[uuid.UUID, Decimal]:
    rows = await session.execute(
        select(StockMovement.doc_line_id, func.sum(-StockMovement.qty * StockMovement.unit_cost))
        .where(StockMovement.doc_id == order_id)
        .group_by(StockMovement.doc_line_id)
    )
    return {lid: v for lid, v in rows.all() if lid}
