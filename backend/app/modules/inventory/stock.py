"""Движение остатков. Любое изменение остатка идёт только через эти функции:
партия (stock_lot) + запись журнала (stock_movement) + материализованный остаток (stock_balance)
в одной транзакции вызывающего кода."""

import uuid
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.modules.catalog.models import Product
from app.modules.inventory.models import StockBalance, StockLot, StockMovement

ZERO = Decimal(0)


@dataclass
class Piece:
    """Часть расхода из одной партии."""

    lot: StockLot
    qty: Decimal
    unit_cost: Decimal


class InsufficientStock(AppError):
    def __init__(self, product: str, need: Decimal, have: Decimal):
        super().__init__(
            409, "insufficient_stock", f"Недостаточно товара «{product}»: нужно {_n(need)}, на складе {_n(have)}"
        )


def _n(v: Decimal) -> str:
    return f"{v.normalize():f}"


async def _balance(session: AsyncSession, warehouse_id: uuid.UUID, product_id: uuid.UUID, delta: Decimal) -> None:
    if delta < 0:
        # расход возможен только из существующих партий, значит строка остатка уже есть
        # (INSERT … ON CONFLICT проверил бы CHECK on_hand >= 0 на вставляемой строке)
        await session.execute(
            update(StockBalance)
            .where(StockBalance.warehouse_id == warehouse_id, StockBalance.product_id == product_id)
            .values(on_hand=StockBalance.on_hand + delta)
        )
        return
    stmt = insert(StockBalance).values(warehouse_id=warehouse_id, product_id=product_id, on_hand=delta)
    stmt = stmt.on_conflict_do_update(
        index_elements=[StockBalance.warehouse_id, StockBalance.product_id],
        set_={"on_hand": StockBalance.on_hand + stmt.excluded.on_hand},
    )
    await session.execute(stmt)


def _move(
    lot: StockLot,
    qty: Decimal,
    at: datetime,
    doc_type: str,
    doc_id: uuid.UUID,
    line_id: uuid.UUID | None,
    reversal: bool = False,
) -> StockMovement:
    return StockMovement(
        at=at,
        product_id=lot.product_id,
        warehouse_id=lot.warehouse_id,
        lot_id=lot.id,
        qty=qty,
        unit_cost=lot.unit_cost,
        doc_type=doc_type,
        doc_id=doc_id,
        doc_line_id=line_id,
        reversal=reversal,
    )


async def receive(
    session: AsyncSession,
    *,
    warehouse_id: uuid.UUID,
    product_id: uuid.UUID,
    qty: Decimal,
    unit_cost: Decimal,
    at: datetime,
    doc_type: str,
    doc_id: uuid.UUID,
    line_id: uuid.UUID | None = None,
    received_at: datetime | None = None,
    expires_at: date | None = None,
    source_lot_id: uuid.UUID | None = None,
    lot_doc_id: uuid.UUID | None = None,
    lot_doc_type: str | None = None,
) -> StockLot:
    """Приход: новая партия. received_at задаёт место партии в очереди FIFO (при перемещении — дата исходной партии)."""
    if qty <= 0:
        raise AppError(422, "bad_qty", "Количество должно быть больше нуля")
    lot = StockLot(
        product_id=product_id,
        warehouse_id=warehouse_id,
        source_lot_id=source_lot_id,
        doc_id=lot_doc_id or doc_id,
        received_at=received_at or at,
        expires_at=expires_at,
        unit_cost=unit_cost,
        qty_in=qty,
        qty_left=qty,
    )
    session.add(lot)
    await session.flush()
    session.add(_move(lot, qty, at, doc_type, doc_id, line_id))
    await _balance(session, warehouse_id, product_id, qty)
    return lot


async def lock_open_lots(session: AsyncSession, warehouse_id: uuid.UUID, product_id: uuid.UUID) -> list[StockLot]:
    q = (
        select(StockLot)
        .where(StockLot.warehouse_id == warehouse_id, StockLot.product_id == product_id, StockLot.qty_left > 0)
        .order_by(StockLot.received_at, StockLot.created_at, StockLot.id)
        .with_for_update()
    )
    return list((await session.scalars(q)).all())


async def on_hand(session: AsyncSession, warehouse_id: uuid.UUID, product_id: uuid.UUID) -> Decimal:
    v = await session.scalar(
        select(StockBalance.on_hand).where(
            StockBalance.warehouse_id == warehouse_id, StockBalance.product_id == product_id
        )
    )
    return v or ZERO


async def consume(
    session: AsyncSession,
    *,
    warehouse_id: uuid.UUID,
    product_id: uuid.UUID,
    qty: Decimal,
    at: datetime,
    doc_type: str,
    doc_id: uuid.UUID,
    line_id: uuid.UUID | None = None,
) -> list[Piece]:
    """Расход по FIFO (по дате прихода партии). Не хватает — 409 с названием товара и остатком."""
    if qty <= 0:
        raise AppError(422, "bad_qty", "Количество должно быть больше нуля")
    lots = await lock_open_lots(session, warehouse_id, product_id)
    have = sum((lot.qty_left for lot in lots), ZERO)
    if have < qty:
        name = await session.scalar(select(Product.name).where(Product.id == product_id)) or str(product_id)
        raise InsufficientStock(name, qty, have)
    pieces: list[Piece] = []
    left = qty
    for lot in lots:
        if left <= 0:
            break
        take = min(lot.qty_left, left)
        lot.qty_left -= take
        left -= take
        session.add(_move(lot, -take, at, doc_type, doc_id, line_id))
        pieces.append(Piece(lot, take, lot.unit_cost))
    await _balance(session, warehouse_id, product_id, -qty)
    return pieces


async def reverse(session: AsyncSession, *, doc_id: uuid.UUID, at: datetime, doc_type: str) -> None:
    """Сторно всех движений документа. Приход, из которого уже был расход, отменить нельзя."""
    moves = (
        await session.scalars(
            select(StockMovement)
            .where(
                StockMovement.doc_id == doc_id, StockMovement.reversal.is_(False), StockMovement.reversed_at.is_(None)
            )
            .order_by(StockMovement.created_at.desc())
        )
    ).all()
    lot_ids = sorted({m.lot_id for m in moves}, key=str)
    lots = {
        lot.id: lot
        for lot in (
            await session.scalars(
                select(StockLot).where(StockLot.id.in_(lot_ids)).order_by(StockLot.id).with_for_update()
            )
        ).all()
    }
    for m in moves:
        lot = lots[m.lot_id]
        if m.qty > 0 and lot.qty_left < m.qty:
            name = await session.scalar(select(Product.name).where(Product.id == m.product_id)) or ""
            raise AppError(
                409,
                "already_used",
                f"Товар «{name}» из этого документа уже израсходован — сначала отмените расходные документы",
            )
        lot.qty_left -= m.qty
        m.reversed_at = at
        session.add(_move(lot, -m.qty, at, doc_type, doc_id, m.doc_line_id, reversal=True))
        await _balance(session, m.warehouse_id, m.product_id, -m.qty)


async def average_cost(session: AsyncSession, warehouse_id: uuid.UUID, product_id: uuid.UUID) -> Decimal:
    """Средняя себестоимость открытых партий; если их нет — последней партии товара на любом складе."""
    lots = (
        await session.scalars(
            select(StockLot).where(
                StockLot.warehouse_id == warehouse_id, StockLot.product_id == product_id, StockLot.qty_left > 0
            )
        )
    ).all()
    qty = sum((lot.qty_left for lot in lots), ZERO)
    if qty > 0:
        return (sum((lot.qty_left * lot.unit_cost for lot in lots), ZERO) / qty).quantize(Decimal("0.0001"))
    last = await session.scalar(
        select(StockLot.unit_cost)
        .where(StockLot.product_id == product_id)
        .order_by(StockLot.received_at.desc(), StockLot.created_at.desc())
        .limit(1)
    )
    return last or ZERO


async def reserve(session: AsyncSession, warehouse_id: uuid.UUID, product_id: uuid.UUID, delta: Decimal) -> None:
    """Резерв под заказы «На одобрении»/«Новый»: доступно = on_hand − reserved."""
    if delta == 0:
        return
    if delta < 0:
        await session.execute(
            update(StockBalance)
            .where(StockBalance.warehouse_id == warehouse_id, StockBalance.product_id == product_id)
            .values(reserved=func.greatest(StockBalance.reserved + delta, 0))
        )
        return
    stmt = insert(StockBalance).values(warehouse_id=warehouse_id, product_id=product_id, on_hand=ZERO, reserved=delta)
    stmt = stmt.on_conflict_do_update(
        index_elements=[StockBalance.warehouse_id, StockBalance.product_id],
        set_={"reserved": StockBalance.reserved + stmt.excluded.reserved},
    )
    await session.execute(stmt)


async def available(session: AsyncSession, warehouse_id: uuid.UUID, product_id: uuid.UUID) -> Decimal:
    b = await session.scalar(
        select(StockBalance).where(StockBalance.warehouse_id == warehouse_id, StockBalance.product_id == product_id)
    )
    return (b.on_hand - b.reserved) if b else ZERO
