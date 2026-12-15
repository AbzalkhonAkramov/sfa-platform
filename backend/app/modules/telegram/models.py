"""Telegram: привязки чатов к клиентам/сотрудникам, одноразовые коды подключения, очередь сообщений."""

import uuid
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, UUIDPk

SCHEMA = "telegram"
PARTY_TYPES = ("client", "employee")


class Binding(UUIDPk, Base):
    """Чат Telegram ↔ клиент или сотрудник. У одного контрагента может быть несколько чатов (владелец, бухгалтер)."""

    __tablename__ = "binding"
    __table_args__ = (
        UniqueConstraint("party_type", "party_id", "chat_id", name="uq_binding_party_chat"),
        Index("ix_telegram_binding_chat", "chat_id"),
        {"schema": SCHEMA},
    )
    party_type: Mapped[str] = mapped_column(String(16))
    party_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), index=True)
    chat_id: Mapped[int] = mapped_column(BigInteger)
    username: Mapped[str | None] = mapped_column(String(64))
    first_name: Mapped[str | None] = mapped_column(String(128))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class LinkCode(Base):
    """Одноразовый код для ссылки t.me/<бот>?start=<код>; живёт сутки."""

    __tablename__ = "link_code"
    __table_args__ = {"schema": SCHEMA}
    code: Mapped[str] = mapped_column(String(32), primary_key=True)
    party_type: Mapped[str] = mapped_column(String(16))
    party_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("identity.user.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Message(UUIDPk, Base):
    """Исходящее уведомление. Пишется в той же транзакции, что и документ; отправляет воркер."""

    __tablename__ = "message"
    __table_args__ = (Index("ix_telegram_message_pending", "status", "created_at"), {"schema": SCHEMA})
    chat_id: Mapped[int] = mapped_column(BigInteger)
    binding_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey(f"{SCHEMA}.binding.id", ondelete="SET NULL"))
    event: Mapped[str] = mapped_column(String(32))  # payment_created | payment_disputed | order_pending | statement
    ref_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    text: Mapped[str] = mapped_column(Text)
    buttons: Mapped[list | None] = mapped_column(JSONB)  # [[{"text":…, "data":…}]]
    meta: Mapped[dict | None] = mapped_column(JSONB)  # для event=statement: {"client_id", "date_from", "date_to"}
    status: Mapped[str] = mapped_column(String(16), default="pending", server_default="pending")  # pending|sent|failed
    attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
