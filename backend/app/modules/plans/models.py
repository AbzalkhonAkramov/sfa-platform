"""Планы продаж на месяц: по агентам и категориям товаров (сумма, количество, объём, АКБ, заказы)
и план по товарам (агент × товар). Факт не хранится — считается из заказов."""

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Integer, Numeric, SmallInteger, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base

SCHEMA = "plans"


class PlanTarget(Base):
    """Строка плана: агент (или вся компания, если пусто) × категория (или итог, если пусто)."""

    __tablename__ = "target"
    __table_args__ = (
        CheckConstraint("month BETWEEN 1 AND 12", name="month_range"),
        Index(
            "uq_plans_target_key",
            "year",
            "month",
            "agent_id",
            "category_id",
            unique=True,
            postgresql_nulls_not_distinct=True,
        ),
        {"schema": SCHEMA},
    )
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    year: Mapped[int] = mapped_column(SmallInteger)
    month: Mapped[int] = mapped_column(SmallInteger)
    agent_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("org.employee.id", ondelete="CASCADE"))
    category_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("ref.product_category.id", ondelete="CASCADE"))
    sum: Mapped[Decimal | None] = mapped_column(Numeric(18, 2))
    qty: Mapped[Decimal | None] = mapped_column(Numeric(18, 3))
    volume: Mapped[Decimal | None] = mapped_column(Numeric(18, 3))
    akb: Mapped[int | None] = mapped_column(Integer)
    orders: Mapped[int | None] = mapped_column(Integer)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("identity.user.id", ondelete="SET NULL"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class PlanProduct(Base):
    """План по товару для агента на месяц: количество и/или сумма."""

    __tablename__ = "product"
    __table_args__ = (
        CheckConstraint("month BETWEEN 1 AND 12", name="month_range"),
        Index("uq_plans_product_key", "year", "month", "agent_id", "product_id", unique=True),
        {"schema": SCHEMA},
    )
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    year: Mapped[int] = mapped_column(SmallInteger)
    month: Mapped[int] = mapped_column(SmallInteger)
    agent_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("org.employee.id", ondelete="CASCADE"))
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("catalog.product.id", ondelete="CASCADE"))
    qty: Mapped[Decimal | None] = mapped_column(Numeric(18, 3))
    sum: Mapped[Decimal | None] = mapped_column(Numeric(18, 2))
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("identity.user.id", ondelete="SET NULL"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
