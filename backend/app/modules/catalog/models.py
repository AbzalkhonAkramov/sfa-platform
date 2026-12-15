import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, Numeric, String, func, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, Timestamps, UUIDPk

SCHEMA = "catalog"


def ref(table: str):
    return ForeignKey(f"ref.{table}.id", ondelete="RESTRICT")


class Product(UUIDPk, Timestamps, Base):
    __tablename__ = "product"
    __table_args__ = (
        Index("uq_product_code", "code", unique=True),
        Index("uq_product_sku", "sku", unique=True, postgresql_where=text("sku IS NOT NULL")),
        Index("ix_product_name", func.lower(text("name"))),
        {"schema": SCHEMA},
    )
    code: Mapped[str] = mapped_column(String(32))
    sku: Mapped[str | None] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(String(255))
    name_uz: Mapped[str | None] = mapped_column(String(255))
    category_id: Mapped[uuid.UUID] = mapped_column(ref("product_category"))
    trade_direction_id: Mapped[uuid.UUID | None] = mapped_column(ref("trade_direction"))
    unit_id: Mapped[uuid.UUID | None] = mapped_column(ref("unit"))
    brand_id: Mapped[uuid.UUID | None] = mapped_column(ref("brand"))
    group_id: Mapped[uuid.UUID | None] = mapped_column(ref("product_group"))
    manufacturer_id: Mapped[uuid.UUID | None] = mapped_column(ref("manufacturer"))
    volume: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    weight_kg: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    pcs_in_block: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    blocks_in_box: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    shelf_life_days: Mapped[int | None] = mapped_column(Integer)
    sell_by_block: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    is_mml: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    is_power_sku: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    ikpu_code: Mapped[str | None] = mapped_column(String(32))
    sort: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    legacy_id: Mapped[str | None] = mapped_column(String(64), unique=True)


class ProductBarcode(Base):
    __tablename__ = "product_barcode"
    __table_args__ = {"schema": SCHEMA}
    barcode: Mapped[str] = mapped_column(String(64), primary_key=True)
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.product.id", ondelete="CASCADE"), index=True)


class PriceList(UUIDPk, Base):
    """Прайс-лист: набор цен одного типа, действующий с даты. Цена на дату — из последнего прайс-листа."""

    __tablename__ = "price_list"
    __table_args__ = (Index("ix_price_list_type_from", "price_type_id", "effective_from"), {"schema": SCHEMA})
    price_type_id: Mapped[uuid.UUID] = mapped_column(ref("price_type"))
    effective_from: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    comment: Mapped[str | None] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("identity.user.id", ondelete="SET NULL"))


class Price(Base):
    __tablename__ = "price"
    __table_args__ = {"schema": SCHEMA}
    price_list_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(f"{SCHEMA}.price_list.id", ondelete="CASCADE"), primary_key=True
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey(f"{SCHEMA}.product.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    price: Mapped[Decimal] = mapped_column(Numeric(18, 2))
