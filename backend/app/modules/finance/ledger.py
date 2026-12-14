"""Проводки по долгам и кассам, сторно, расчёт балансов и долгов по заказам."""

import uuid
from collections import defaultdict
from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.modules.finance.models import DOC_PREFIX, CashMovement, LedgerEntry

ZERO = Decimal(0)


def now() -> datetime:
    return datetime.now(UTC)


async def next_number(session: AsyncSession, kind: str) -> str:
    n = await session.scalar(text(f"SELECT nextval('finance.{kind}_seq')"))
    return f"{DOC_PREFIX[kind]}-{n:06d}"


def post(
    session: AsyncSession,
    *,
    party_type: str,
    party_id: uuid.UUID,
    amount: Decimal,
    doc_type: str,
    doc_id: uuid.UUID,
    at: datetime | None = None,
    trade_direction_id: uuid.UUID | None = None,
    doc_number: str | None = None,
    comment: str | None = None,
) -> None:
    if amount == 0:
        return
    session.add(
        LedgerEntry(
            at=at or now(),
            party_type=party_type,
            party_id=party_id,
            trade_direction_id=trade_direction_id,
            amount=amount,
            doc_type=doc_type,
            doc_id=doc_id,
            doc_number=doc_number,
            comment=comment,
        )
    )


def cash(
    session: AsyncSession,
    *,
    cashbox_id: uuid.UUID,
    amount: Decimal,
    doc_type: str,
    doc_id: uuid.UUID,
    at: datetime | None = None,
    doc_number: str | None = None,
) -> None:
    session.add(
        CashMovement(
            at=at or now(),
            cashbox_id=cashbox_id,
            amount=amount,
            doc_type=doc_type,
            doc_id=doc_id,
            doc_number=doc_number,
        )
    )


async def reverse(session: AsyncSession, doc_id: uuid.UUID, comment: str | None = None) -> None:
    """Сторно всех действующих проводок документа (и по долгам, и по кассам)."""
    at = now()
    for e in (
        await session.scalars(
            select(LedgerEntry)
            .where(LedgerEntry.doc_id == doc_id, LedgerEntry.reversed_at.is_(None), ~LedgerEntry.reversal)
            .with_for_update()
        )
    ).all():
        e.reversed_at = at
        session.add(
            LedgerEntry(
                at=at,
                party_type=e.party_type,
                party_id=e.party_id,
                trade_direction_id=e.trade_direction_id,
                amount=-e.amount,
                doc_type=e.doc_type,
                doc_id=e.doc_id,
                doc_number=e.doc_number,
                comment=comment or "Сторно",
                reversal=True,
            )
        )
    for m in (
        await session.scalars(
            select(CashMovement)
            .where(CashMovement.doc_id == doc_id, CashMovement.reversed_at.is_(None), ~CashMovement.reversal)
            .with_for_update()
        )
    ).all():
        m.reversed_at = at
        session.add(
            CashMovement(
                at=at,
                cashbox_id=m.cashbox_id,
                amount=-m.amount,
                doc_type=m.doc_type,
                doc_id=m.doc_id,
                doc_number=m.doc_number,
                reversal=True,
            )
        )


# ---------- остатки ----------
async def balances(
    session: AsyncSession, party_type: str, party_ids: list[uuid.UUID] | None = None, at: datetime | None = None
) -> dict[uuid.UUID, dict[uuid.UUID | None, Decimal]]:
    """{контрагент: {направление: баланс}}; ключ None — без направления."""
    q = select(LedgerEntry.party_id, LedgerEntry.trade_direction_id, func.sum(LedgerEntry.amount)).where(
        LedgerEntry.party_type == party_type
    )
    if party_ids is not None:
        q = q.where(LedgerEntry.party_id.in_(party_ids))
    if at is not None:
        q = q.where(LedgerEntry.at <= at)
    out: dict[uuid.UUID, dict[uuid.UUID | None, Decimal]] = defaultdict(dict)
    for pid, td, s in (await session.execute(q.group_by(LedgerEntry.party_id, LedgerEntry.trade_direction_id))).all():
        out[pid][td] = s
    return out


async def balance_totals(
    session: AsyncSession, party_type: str, party_ids: list[uuid.UUID] | None = None
) -> dict[uuid.UUID, Decimal]:
    return {pid: sum(v.values(), ZERO) for pid, v in (await balances(session, party_type, party_ids)).items()}


async def client_debt(session: AsyncSession, client_id: uuid.UUID) -> Decimal:
    """Долг клиента (положительное число), с учётом предоплаты по всем направлениям."""
    bal = (await balance_totals(session, "client", [client_id])).get(client_id, ZERO)
    return max(ZERO, -bal)


async def cash_balances(session: AsyncSession, at: datetime | None = None) -> dict[uuid.UUID, Decimal]:
    q = select(CashMovement.cashbox_id, func.sum(CashMovement.amount))
    if at is not None:
        q = q.where(CashMovement.at <= at)
    return dict((await session.execute(q.group_by(CashMovement.cashbox_id))).all())


async def check_cash(session: AsyncSession, cashbox_id: uuid.UUID, amount: Decimal) -> None:
    """Касса не уходит в минус. Блокировка строки кассы — чтобы два расхода не прошли одновременно."""
    from app.modules.finance.models import Cashbox

    box = await session.scalar(select(Cashbox).where(Cashbox.id == cashbox_id).with_for_update())
    if box is None or not box.is_active:
        raise AppError(422, "bad_cashbox", "Касса не найдена или неактивна")
    have = (await cash_balances(session)).get(cashbox_id, ZERO)
    if have < amount:
        raise AppError(
            409,
            "insufficient_cash",
            f"В кассе «{box.name}» недостаточно денег: нужно {amount:,.0f}, есть {have:,.0f}".replace(",", " "),
        )


# ---------- долги по заказам ----------
async def order_debts(session: AsyncSession, client_ids: list[uuid.UUID]) -> dict[uuid.UUID, Decimal]:
    """Остаток долга по каждому отгруженному заказу-продаже клиента.

    Начисления: проводки заказов (минус) — по отдельности; прочие минусы (начальный долг, возврат денег) — как
    самый старый долг. Погашения: оплаты с указанным заказом сначала гасят свой заказ, остальное (оплаты без заказа,
    возвраты с полки, предоплата из начального сальдо) — по FIFO от старых заказов к новым.
    """
    if not client_ids:
        return {}
    rows = (
        await session.execute(
            select(
                LedgerEntry.party_id, LedgerEntry.doc_type, LedgerEntry.doc_id, LedgerEntry.at, LedgerEntry.amount
            ).where(LedgerEntry.party_type == "client", LedgerEntry.party_id.in_(client_ids))
        )
    ).all()
    from app.modules.finance.models import Payment
    from app.modules.sales.models import SalesOrder

    pay_ids = [r.doc_id for r in rows if r.doc_type == "payment"]
    pay_order = (
        dict((await session.execute(select(Payment.id, Payment.order_id).where(Payment.id.in_(pay_ids)))).all())
        if pay_ids
        else {}
    )
    order_ids = {r.doc_id for r in rows if r.doc_type == "order"}
    sale = (
        set(
            (
                await session.scalars(
                    select(SalesOrder.id).where(SalesOrder.id.in_(order_ids), SalesOrder.kind == "sale")
                )
            ).all()
        )
        if order_ids
        else set()
    )

    out: dict[uuid.UUID, Decimal] = {}
    by_client: dict[uuid.UUID, list] = defaultdict(list)
    for r in rows:
        by_client[r.party_id].append(r)
    for _cid, items in by_client.items():
        debt: dict[uuid.UUID, Decimal] = defaultdict(lambda: ZERO)  # заказ → остаток
        first: dict[uuid.UUID, datetime] = {}
        old_debt = ZERO
        free = ZERO
        targeted: dict[uuid.UUID, Decimal] = defaultdict(lambda: ZERO)
        for r in items:
            if r.doc_type == "order" and r.doc_id in sale:
                debt[r.doc_id] -= r.amount  # проводки заказа: −отгрузка, +частичный возврат, +сторно
                first[r.doc_id] = min(first.get(r.doc_id, r.at), r.at)
            elif r.doc_type == "payment" and pay_order.get(r.doc_id):
                targeted[pay_order[r.doc_id]] += r.amount
            elif r.amount < 0:
                old_debt -= r.amount
            else:
                free += r.amount
        # оплаты, привязанные к заказу: излишек (или к заказу без долга) — в общий котёл
        for oid, amt in targeted.items():
            if oid in debt:
                use = min(max(debt[oid], ZERO), amt)
                debt[oid] -= use
                free += amt - use
            else:
                free += amt
        use = min(old_debt, free)
        free -= use
        for oid in sorted(debt, key=lambda o: first[o]):
            left = max(debt[oid], ZERO)
            use = min(left, free)
            free -= use
            out[oid] = left - use
    return out
