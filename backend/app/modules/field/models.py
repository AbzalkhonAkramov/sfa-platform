"""Полевая работа агента: визиты в торговые точки и фотоотчёты.

id визита и фото создаётся на устройстве (повторная отправка безопасна). Связи «фото → визит» и
«заказ → визит» без внешних ключей: документы приходят с телефона в произвольном порядке.
"""

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    SmallInteger,
    String,
    func,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base

SCHEMA = "field"


class Visit(Base):
    __tablename__ = "visit"
    __table_args__ = (
        CheckConstraint("ended_at >= started_at", name="ended_after_start"),
        Index("ix_field_visit_agent_started", "agent_id", "started_at"),
        Index("ix_field_visit_client_started", "client_id", "started_at"),
        {"schema": SCHEMA},
    )
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    agent_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("org.employee.id", ondelete="RESTRICT"))
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("crm.client.id", ondelete="RESTRICT"))
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ended_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    start_lat: Mapped[Decimal | None] = mapped_column(Numeric(9, 6))
    start_lng: Mapped[Decimal | None] = mapped_column(Numeric(9, 6))
    end_lat: Mapped[Decimal | None] = mapped_column(Numeric(9, 6))
    end_lng: Mapped[Decimal | None] = mapped_column(Numeric(9, 6))
    accuracy_m: Mapped[int | None] = mapped_column(Integer)
    # расстояние от точки начала визита до координат клиента и попадание в геозону (если координаты известны)
    distance_m: Mapped[int | None] = mapped_column(Integer)
    geofence_m: Mapped[int | None] = mapped_column(Integer)
    reject_reason_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("ref.reject_reason.id", ondelete="RESTRICT"))
    comment: Mapped[str | None] = mapped_column(String(1000))
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("identity.user.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Photo(Base):
    __tablename__ = "photo"
    __table_args__ = (
        Index("ix_field_photo_taken", "taken_at"),
        Index("ix_field_photo_client", "client_id", "taken_at"),
        CheckConstraint("rating BETWEEN 1 AND 5", name="rating_range"),
        {"schema": SCHEMA},
    )
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    agent_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("org.employee.id", ondelete="RESTRICT"))
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("crm.client.id", ondelete="RESTRICT"))
    visit_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), index=True)
    category_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("ref.photo_category.id", ondelete="RESTRICT"))
    taken_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    lat: Mapped[Decimal | None] = mapped_column(Numeric(9, 6))
    lng: Mapped[Decimal | None] = mapped_column(Numeric(9, 6))
    path: Mapped[str] = mapped_column(String(255))
    content_type: Mapped[str] = mapped_column(String(64))
    size: Mapped[int] = mapped_column(BigInteger)
    comment: Mapped[str | None] = mapped_column(String(1000))
    rating: Mapped[int | None] = mapped_column(SmallInteger)
    rated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("identity.user.id", ondelete="SET NULL"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("identity.user.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
