import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, func, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, Timestamps, UUIDPk

SCHEMA = "identity"


class Role(Base):
    __tablename__ = "role"
    __table_args__ = {"schema": SCHEMA}
    code: Mapped[str] = mapped_column(String(32), primary_key=True)
    name: Mapped[str] = mapped_column(String(64))


class Permission(Base):
    __tablename__ = "permission"
    __table_args__ = {"schema": SCHEMA}
    code: Mapped[str] = mapped_column(String(64), primary_key=True)
    parent_code: Mapped[str | None] = mapped_column(String(64))
    name_ru: Mapped[str] = mapped_column(String(128))
    name_uz: Mapped[str | None] = mapped_column(String(128))
    sort: Mapped[int] = mapped_column(Integer, default=0)


class RolePermission(Base):
    __tablename__ = "role_permission"
    __table_args__ = {"schema": SCHEMA}
    role_code: Mapped[str] = mapped_column(ForeignKey(f"{SCHEMA}.role.code", ondelete="CASCADE"), primary_key=True)
    permission_code: Mapped[str] = mapped_column(
        ForeignKey(f"{SCHEMA}.permission.code", ondelete="CASCADE"), primary_key=True
    )


class User(UUIDPk, Timestamps, Base):
    __tablename__ = "user"
    __table_args__ = (Index("uq_user_login_lower", func.lower(text("login")), unique=True), {"schema": SCHEMA})
    login: Mapped[str] = mapped_column(String(64), unique=True)
    password_hash: Mapped[str | None] = mapped_column(String(256))
    full_name: Mapped[str] = mapped_column(String(128))
    phone: Mapped[str | None] = mapped_column(String(32))
    email: Mapped[str | None] = mapped_column(String(128))
    role_code: Mapped[str] = mapped_column(ForeignKey(f"{SCHEMA}.role.code"))
    lang: Mapped[str] = mapped_column(String(2), default="ru", server_default="ru")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    must_change_password: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    failed_logins: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    legacy_id: Mapped[str | None] = mapped_column(String(64), unique=True)


class UserPermission(Base):
    """Персональное переопределение: granted=true — выдать сверх роли, false — запретить."""

    __tablename__ = "user_permission"
    __table_args__ = {"schema": SCHEMA}
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.user.id", ondelete="CASCADE"), primary_key=True)
    permission_code: Mapped[str] = mapped_column(
        ForeignKey(f"{SCHEMA}.permission.code", ondelete="CASCADE"), primary_key=True
    )
    granted: Mapped[bool] = mapped_column(Boolean)


class RefreshToken(UUIDPk, Base):
    __tablename__ = "refresh_token"
    __table_args__ = {"schema": SCHEMA}
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.user.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # заменён новым токеном при обновлении (а не отозван выходом / сбросом)
    rotated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    user_agent: Mapped[str | None] = mapped_column(String(256))
    ip: Mapped[str | None] = mapped_column(String(64))


class Device(UUIDPk, Base):
    __tablename__ = "device"
    __table_args__ = {"schema": SCHEMA}
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey(f"{SCHEMA}.user.id", ondelete="CASCADE"), index=True)
    device_id: Mapped[str] = mapped_column(String(128))
    model: Mapped[str | None] = mapped_column(String(128))
    os: Mapped[str | None] = mapped_column(String(64))
    app_version: Mapped[str | None] = mapped_column(String(32))
    last_sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    is_blocked: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
