import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    ARRAY,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    func,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, Timestamps, UUIDPk

SCHEMA = "sales"
ORDER_KINDS = ("sale", "shelf_return", "exchange")
ORDER_STATUSES = ("pending_approval", "new", "shipped", "delivered", "returned", "cancelled", "rejected")
TRIP_STATUSES = ("loading", "on_route", "done")


def ref(table: str):
    return ForeignKey(f"ref.{table}.id", ondelete="RESTRICT")


class Trip(UUIDPk, Timestamps, Base):
    """Рейс: машина + экспедитор + набор отгруженных заказов."""

    __tablename__ = "trip"
    __table_args__ = (
        CheckConstraint("status IN ('loading','on_route','done')", name="status"),
        {"schema": SCHEMA},
    )
    number: Mapped[str] = mapped_column(String(32), unique=True)
    trip_date: Mapped[date] = mapped_column(Date)
    expeditor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("org.employee.id", ondelete="RESTRICT"))
    vehicle: Mapped[str | None] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(16), default="loading", server_default="loading")
    comment: Mapped[str | None] = mapped_column(String(500))


class SalesOrder(UUIDPk, Timestamps, Base):
    __tablename__ = "sales_order"
    __table_args__ = (
        Index("ix_sales_order_ordered", "ordered_at"),
        Index("ix_sales_order_status", "status"),
        Index("ix_sales_order_client", "client_id"),
        Index("ix_sales_order_agent", "agent_id"),
        CheckConstraint("kind IN ('sale','shelf_return','exchange')", name="kind"),
        CheckConstraint(
            "status IN ('pending_approval','new','shipped','delivered','returned','cancelled','rejected')",
            name="status",
        ),
        {"schema": SCHEMA},
    )
    number: Mapped[str] = mapped_column(String(32), unique=True)
    kind: Mapped[str] = mapped_column(String(16), default="sale", server_default="sale")
    status: Mapped[str] = mapped_column(String(20))
    sub_status: Mapped[str | None] = mapped_column(String(64))
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("crm.client.id", ondelete="RESTRICT"))
    agent_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("org.employee.id", ondelete="RESTRICT"))
    expeditor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("org.employee.id", ondelete="RESTRICT"))
    warehouse_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("inventory.warehouse.id", ondelete="RESTRICT"))
    trade_direction_id: Mapped[uuid.UUID | None] = mapped_column(ref("trade_direction"))
    price_type_id: Mapped[uuid.UUID | None] = mapped_column(ref("price_type"))
    payment_method_id: Mapped[uuid.UUID | None] = mapped_column(ref("payment_method"))
    return_reason_id: Mapped[uuid.UUID | None] = mapped_column(ref("return_reason"))
    tag_id: Mapped[uuid.UUID | None] = mapped_column(ref("tag"))
    base_order_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey(f"{SCHEMA}.sales_order.id", ondelete="SET NULL"))
    trip_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey(f"{SCHEMA}.trip.id", ondelete="SET NULL"), index=True)
    trip_seq: Mapped[int | None] = mapped_column(Integer)
    # визит, во время которого создан заказ (UUID с устройства; без FK — визит может прийти позже заказа)
    visit_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), index=True)
    ordered_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ship_date: Mapped[date | None] = mapped_column(Date)
    payment_due: Mapped[date | None] = mapped_column(Date)
    consignment: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    total: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal(0), server_default="0")
    discount_total: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal(0), server_default="0")
    cost_total: Mapped[Decimal | None] = mapped_column(Numeric(18, 2))
    violations: Mapped[list[str]] = mapped_column(ARRAY(String(255)), default=list, server_default="{}")
    comment: Mapped[str | None] = mapped_column(String(1000))
    note: Mapped[str | None] = mapped_column(String(255))
    source: Mapped[str] = mapped_column(String(16), default="web", server_default="web")
    shipped_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class SalesOrderLine(UUIDPk, Base):
    __tablename__ = "sales_order_line"
    __table_args__ = (
        Index("ix_sales_order_line_order", "order_id", "line_no"),
        CheckConstraint("qty > 0 AND returned_qty >= 0 AND returned_qty <= qty", name="qty_range"),
        {"schema": SCHEMA},
    )
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.sales_order.id", ondelete="CASCADE"))
    line_no: Mapped[int] = mapped_column(Integer)
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("catalog.product.id", ondelete="RESTRICT"), index=True)
    qty: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    price: Mapped[Decimal] = mapped_column(Numeric(18, 2))
    list_price: Mapped[Decimal | None] = mapped_column(Numeric(18, 2))
    discount_pct: Mapped[Decimal] = mapped_column(Numeric(5, 2), default=Decimal(0), server_default="0")
    sum: Mapped[Decimal] = mapped_column(Numeric(18, 2))
    is_bonus: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    returned_qty: Mapped[Decimal] = mapped_column(Numeric(14, 3), default=Decimal(0), server_default="0")
    cost: Mapped[Decimal | None] = mapped_column(Numeric(18, 2))


class SalesOrderStatusLog(UUIDPk, Base):
    __tablename__ = "sales_order_status_log"
    __table_args__ = (Index("ix_sales_order_status_log_order", "order_id", "at"), {"schema": SCHEMA})
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.sales_order.id", ondelete="CASCADE"))
    from_status: Mapped[str | None] = mapped_column(String(20))
    to_status: Mapped[str] = mapped_column(String(20))
    action: Mapped[str] = mapped_column(String(32))
    comment: Mapped[str | None] = mapped_column(String(500))
    by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("identity.user.id", ondelete="SET NULL"))
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.clock_timestamp())
