import uuid

from sqlalchemy import Boolean, ForeignKey, Index, String, func, text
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
