import uuid
from decimal import Decimal

from sqlalchemy import ARRAY, Boolean, CheckConstraint, ForeignKey, Index, Integer, Numeric, SmallInteger, String, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, Timestamps, UUIDPk

SCHEMA = "crm"
CLIENT_STATUSES = ("pending", "active")


def ref(table: str):
    return ForeignKey(f"ref.{table}.id", ondelete="RESTRICT")


class Client(UUIDPk, Timestamps, Base):
    __tablename__ = "client"
    __table_args__ = (
        Index("uq_client_code", "code", unique=True),
        Index("ix_client_name", text("lower(name)")),
        {"schema": SCHEMA},
    )
    code: Mapped[str] = mapped_column(String(32))
    name: Mapped[str] = mapped_column(String(255))
    legal_name: Mapped[str | None] = mapped_column(String(255))
    contact_name: Mapped[str | None] = mapped_column(String(128))
    phone: Mapped[str | None] = mapped_column(String(32))
    address: Mapped[str | None] = mapped_column(String(255))
    landmark: Mapped[str | None] = mapped_column(String(255))
    lat: Mapped[Decimal | None] = mapped_column(Numeric(9, 6))
    lng: Mapped[Decimal | None] = mapped_column(Numeric(9, 6))
    territory_id: Mapped[uuid.UUID] = mapped_column(ref("territory"))
    category_id: Mapped[uuid.UUID] = mapped_column(ref("client_category"))
    type_id: Mapped[uuid.UUID | None] = mapped_column(ref("client_type"))
    channel_id: Mapped[uuid.UUID | None] = mapped_column(ref("channel"))
    class_id: Mapped[uuid.UUID | None] = mapped_column(ref("client_class"))
    price_type_id: Mapped[uuid.UUID | None] = mapped_column(ref("price_type"))
    expeditor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("org.employee.id", ondelete="SET NULL"))
    inn: Mapped[str | None] = mapped_column(String(14))
    contract_no: Mapped[str | None] = mapped_column(String(64))
    credit_limit: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal(0), server_default="0")
    credit_days: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    note: Mapped[str | None] = mapped_column(String(1000))
    status: Mapped[str] = mapped_column(String(16), default="active", server_default="active")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    legacy_id: Mapped[str | None] = mapped_column(String(64), unique=True)


class ClientAssignment(Base):
    """Закрепление клиента за агентом (до 3 слотов) с днями посещения."""

    __tablename__ = "client_assignment"
    __table_args__ = (CheckConstraint("slot BETWEEN 1 AND 3", name="slot_range"), {"schema": SCHEMA})
    client_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(f"{SCHEMA}.client.id", ondelete="CASCADE"), primary_key=True
    )
    slot: Mapped[int] = mapped_column(SmallInteger, primary_key=True)
    employee_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("org.employee.id", ondelete="CASCADE"), index=True)
    weekdays: Mapped[list[int]] = mapped_column(ARRAY(SmallInteger), default=list, server_default="{}")
    week_period: Mapped[int] = mapped_column(SmallInteger, default=1, server_default="1")


class ClientTag(Base):
    __tablename__ = "client_tag"
    __table_args__ = {"schema": SCHEMA}
    client_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(f"{SCHEMA}.client.id", ondelete="CASCADE"), primary_key=True
    )
    tag_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("ref.tag.id", ondelete="CASCADE"), primary_key=True)
