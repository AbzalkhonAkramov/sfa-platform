import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.system.models import AuditLog

SECRET_FIELDS = {"password", "password_hash", "token_hash"}


def _clean(d: dict[str, Any] | None) -> dict[str, Any] | None:
    if d is None:
        return None
    return {
        k: (str(v) if isinstance(v, uuid.UUID) or hasattr(v, "isoformat") else v)
        for k, v in d.items()
        if k not in SECRET_FIELDS
    }


def audit(
    session: AsyncSession,
    *,
    user_id: uuid.UUID | None,
    entity: str,
    entity_id: Any,
    action: str,
    before: dict | None = None,
    after: dict | None = None,
    ip: str | None = None,
) -> None:
    """Запись в журнал действий; коммитится вместе с изменением."""
    session.add(
        AuditLog(
            user_id=user_id,
            entity=entity,
            entity_id=str(entity_id) if entity_id else None,
            action=action,
            before=_clean(before),
            after=_clean(after),
            ip=ip,
        )
    )
