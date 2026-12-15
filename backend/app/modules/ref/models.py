import uuid

from sqlalchemy import Boolean, ForeignKey, Index, Integer, String, func, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, Timestamps, UUIDPk
from app.modules.ref.kinds import KINDS

SCHEMA = "ref"


def _make(table: str, tree: bool) -> type:
    ns: dict = {
        "__tablename__": table,
        "__annotations__": {},
        "code": mapped_column(String(32)),
        "name": mapped_column(String(160)),
        "sort": mapped_column(Integer, default=0, server_default="0"),
        "is_active": mapped_column(Boolean, default=True, server_default="true"),
        "extra": mapped_column(JSONB, default=dict, server_default=text("'{}'::jsonb")),
        "legacy_id": mapped_column(String(64), unique=True),
    }
    ns["__annotations__"].update(
        code=Mapped[str | None],
        name=Mapped[str],
        sort=Mapped[int],
        is_active=Mapped[bool],
        extra=Mapped[dict],
        legacy_id=Mapped[str | None],
    )
    name_key = [func.lower(text("name"))]
    if tree:
        ns["parent_id"] = mapped_column(UUID(as_uuid=True), ForeignKey(f"{SCHEMA}.{table}.id", ondelete="RESTRICT"))
        ns["__annotations__"]["parent_id"] = Mapped[uuid.UUID | None]
        name_key = [text("coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid)"), func.lower(text("name"))]
    ns["__table_args__"] = (
        Index(f"uq_{table}_name", *name_key, unique=True),
        Index(f"uq_{table}_code", "code", unique=True, postgresql_where=text("code IS NOT NULL")),
        {"schema": SCHEMA},
    )
    cls_name = "".join(p.title() for p in table.split("_"))
    return type(cls_name, (UUIDPk, Timestamps, Base), ns)


MODELS: dict[str, type] = {k: _make(k, v.tree) for k, v in KINDS.items()}
