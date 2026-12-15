import uuid
from decimal import Decimal

from sqlalchemy import Boolean, Column, ForeignKey, Index, Numeric, String, Table, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, Timestamps, UUIDPk

SCHEMA = "org"


class Company(UUIDPk, Timestamps, Base):
    """Профиль компании (одна строка)."""

    __tablename__ = "company"
    __table_args__ = {"schema": SCHEMA}
    name: Mapped[str] = mapped_column(String(160))
    legal_name: Mapped[str | None] = mapped_column(String(255))
    region: Mapped[str | None] = mapped_column(String(128))
    phone: Mapped[str | None] = mapped_column(String(32))
    support_phone: Mapped[str | None] = mapped_column(String(32))
    email: Mapped[str | None] = mapped_column(String(128))
    address: Mapped[str | None] = mapped_column(String(255))
    director: Mapped[str | None] = mapped_column(String(128))
    bank: Mapped[str | None] = mapped_column(String(500))
    vat_rate: Mapped[Decimal] = mapped_column(Numeric(5, 2), default=Decimal(12), server_default="12")
    settings: Mapped[dict] = mapped_column(JSONB, default=dict, server_default=text("'{}'::jsonb"))


employee_price_type = Table(
    "employee_price_type",
    Base.metadata,
    Column(
        "employee_id", UUID(as_uuid=True), ForeignKey(f"{SCHEMA}.employee.id", ondelete="CASCADE"), primary_key=True
    ),
    Column("price_type_id", UUID(as_uuid=True), ForeignKey("ref.price_type.id", ondelete="CASCADE"), primary_key=True),
    schema=SCHEMA,
)

EMPLOYEE_KINDS = ("agent", "vanseller", "supervisor", "expeditor", "merchandiser", "cashier", "storekeeper")


class Employee(UUIDPk, Timestamps, Base):
    __tablename__ = "employee"
    __table_args__ = (
        Index("uq_employee_code", "code", unique=True, postgresql_where=text("code IS NOT NULL")),
        Index("ix_employee_kind", "kind"),
        {"schema": SCHEMA},
    )
    kind: Mapped[str] = mapped_column(String(16))
    code: Mapped[str | None] = mapped_column(String(32))
    full_name: Mapped[str] = mapped_column(String(128))
    phone: Mapped[str | None] = mapped_column(String(32))
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("identity.user.id", ondelete="SET NULL"), unique=True)
    supervisor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey(f"{SCHEMA}.employee.id", ondelete="SET NULL"))
    trade_direction_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("ref.trade_direction.id", ondelete="RESTRICT")
    )
    vehicle: Mapped[str | None] = mapped_column(String(64))
    debt_limit: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal(0), server_default="0")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    legacy_id: Mapped[str | None] = mapped_column(String(64), unique=True)
