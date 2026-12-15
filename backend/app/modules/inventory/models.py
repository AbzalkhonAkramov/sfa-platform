import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import Boolean, CheckConstraint, Date, DateTime, ForeignKey, Index, Integer, Numeric, String, func, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, Timestamps, UUIDPk

SCHEMA = "inventory"
WAREHOUSE_KINDS = ("main", "van", "defect")


class Warehouse(UUIDPk, Timestamps, Base):
    __tablename__ = "warehouse"
    __table_args__ = (Index("uq_warehouse_name", func.lower(text("name")), unique=True), {"schema": SCHEMA})
    code: Mapped[str | None] = mapped_column(String(32), unique=True)
    name: Mapped[str] = mapped_column(String(160))
    kind: Mapped[str] = mapped_column(String(16), default="main", server_default="main")
    trade_direction_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("ref.trade_direction.id", ondelete="RESTRICT")
    )
    storekeeper_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("org.employee.id", ondelete="SET NULL"))
    van_employee_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("org.employee.id", ondelete="SET NULL"))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    legacy_id: Mapped[str | None] = mapped_column(String(64), unique=True)


class Supplier(UUIDPk, Timestamps, Base):
    __tablename__ = "supplier"
    __table_args__ = (Index("uq_supplier_name", func.lower(text("name")), unique=True), {"schema": SCHEMA})
    code: Mapped[str | None] = mapped_column(String(32), unique=True)
    name: Mapped[str] = mapped_column(String(160))
    inn: Mapped[str | None] = mapped_column(String(14))
    phone: Mapped[str | None] = mapped_column(String(32))
    address: Mapped[str | None] = mapped_column(String(255))
    bank: Mapped[str | None] = mapped_column(String(500))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    legacy_id: Mapped[str | None] = mapped_column(String(64), unique=True)


# ---------- документы, партии, движения ----------
DOC_KINDS = ("purchase", "transfer", "adjustment", "writeoff", "supplier_return")
DOC_STATUSES = ("draft", "pending", "confirmed", "cancelled")
DOC_PREFIX = {"purchase": "PU", "transfer": "TF", "adjustment": "ADJ", "writeoff": "WO", "supplier_return": "SR"}


class StockDoc(UUIDPk, Timestamps, Base):
    """Складской документ. Остатки меняет только проведение (confirm) и его отмена (cancel)."""

    __tablename__ = "stock_doc"
    __table_args__ = (
        Index("uq_stock_doc_number", "kind", "number", unique=True),
        Index("ix_stock_doc_kind_date", "kind", "doc_date"),
        CheckConstraint("kind IN ('purchase','transfer','adjustment','writeoff','supplier_return')", name="kind"),
        CheckConstraint("status IN ('draft','pending','confirmed','cancelled')", name="status"),
        {"schema": SCHEMA},
    )
    kind: Mapped[str] = mapped_column(String(16))
    number: Mapped[str] = mapped_column(String(32))
    doc_date: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(16), default="draft", server_default="draft")
    warehouse_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.warehouse.id", ondelete="RESTRICT"))
    to_warehouse_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey(f"{SCHEMA}.warehouse.id", ondelete="RESTRICT"))
    supplier_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey(f"{SCHEMA}.supplier.id", ondelete="RESTRICT"))
    price_type_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("ref.price_type.id", ondelete="RESTRICT"))
    sale_price_type_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("ref.price_type.id", ondelete="RESTRICT"))
    transfer_kind: Mapped[str | None] = mapped_column(String(16))
    reason: Mapped[str | None] = mapped_column(String(255))
    comment: Mapped[str | None] = mapped_column(String(1000))
    extra_cost: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal(0), server_default="0")
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    confirmed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("identity.user.id", ondelete="SET NULL"))
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("identity.user.id", ondelete="SET NULL"))


class StockDocLine(UUIDPk, Base):
    __tablename__ = "stock_doc_line"
    __table_args__ = (Index("ix_stock_doc_line_doc", "doc_id", "line_no"), {"schema": SCHEMA})
    doc_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.stock_doc.id", ondelete="CASCADE"))
    line_no: Mapped[int] = mapped_column(Integer)
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("catalog.product.id", ondelete="RESTRICT"))
    # для инвентаризации qty — фактическое количество, qty_book фиксируется при проведении
    qty: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    qty_book: Mapped[Decimal | None] = mapped_column(Numeric(14, 3))
    price: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal(0), server_default="0")
    expires_at: Mapped[date | None] = mapped_column(Date)
    comment: Mapped[str | None] = mapped_column(String(255))


class StockLot(UUIDPk, Base):
    """Партия: приход товара на склад с себестоимостью и сроком годности. Расход — по FIFO."""

    __tablename__ = "stock_lot"
    __table_args__ = (
        Index(
            "ix_stock_lot_fifo",
            "warehouse_id",
            "product_id",
            "received_at",
            "created_at",
            postgresql_where=text("qty_left > 0"),
        ),
        CheckConstraint("qty_left >= 0 AND qty_left <= qty_in", name="qty_range"),
        {"schema": SCHEMA},
    )
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("catalog.product.id", ondelete="RESTRICT"))
    warehouse_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.warehouse.id", ondelete="RESTRICT"))
    source_lot_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey(f"{SCHEMA}.stock_lot.id", ondelete="RESTRICT"))
    # документ-источник партии: складской документ или заказ (возврат), поэтому без внешнего ключа
    doc_type: Mapped[str | None] = mapped_column(String(32))
    doc_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), index=True)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[date | None] = mapped_column(Date)
    unit_cost: Mapped[Decimal] = mapped_column(Numeric(18, 4))
    qty_in: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    qty_left: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.clock_timestamp())


class StockMovement(UUIDPk, Base):
    """Журнал движений — единственный источник истины об остатках."""

    __tablename__ = "stock_movement"
    __table_args__ = (
        Index("ix_stock_movement_pw_at", "product_id", "warehouse_id", "at"),
        Index("ix_stock_movement_doc", "doc_id"),
        {"schema": SCHEMA},
    )
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("catalog.product.id", ondelete="RESTRICT"))
    warehouse_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.warehouse.id", ondelete="RESTRICT"))
    lot_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.stock_lot.id", ondelete="RESTRICT"))
    qty: Mapped[Decimal] = mapped_column(Numeric(14, 3))
    unit_cost: Mapped[Decimal] = mapped_column(Numeric(18, 4))
    doc_type: Mapped[str] = mapped_column(String(32))
    doc_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    doc_line_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    reversal: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # исходное движение уже сторнировано (документ можно провести и отменить несколько раз — заказы)
    reversed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.clock_timestamp())


class StockBalance(Base):
    """Остаток (материализованный агрегат движений). reserved заполняет модуль заказов."""

    __tablename__ = "stock_balance"
    __table_args__ = (CheckConstraint("on_hand >= 0", name="on_hand_nonneg"), {"schema": SCHEMA})
    warehouse_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(f"{SCHEMA}.warehouse.id", ondelete="RESTRICT"), primary_key=True
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("catalog.product.id", ondelete="RESTRICT"), primary_key=True
    )
    on_hand: Mapped[Decimal] = mapped_column(Numeric(14, 3), default=Decimal(0), server_default="0")
    reserved: Mapped[Decimal] = mapped_column(Numeric(14, 3), default=Decimal(0), server_default="0")
