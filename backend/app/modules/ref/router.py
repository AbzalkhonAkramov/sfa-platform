import uuid
from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field, ValidationError, field_validator
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import bad_request, conflict, forbidden, not_found
from app.modules.identity.service import effective_permissions
from app.modules.ref.kinds import KINDS, Kind
from app.modules.ref.models import MODELS
from app.modules.system.audit import audit

router = APIRouter(prefix="/ref", tags=["dictionaries"])


def _strip(v):
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


class RefIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    code: str | None = Field(None, max_length=32)
    sort: int = 0
    is_active: bool = True
    parent_id: uuid.UUID | None = None
    extra: dict[str, Any] = {}

    _s = field_validator("name", "code", mode="before")(_strip)


class RefPatch(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=160)
    code: str | None = Field(None, max_length=32)
    sort: int | None = None
    is_active: bool | None = None
    parent_id: uuid.UUID | None = None
    extra: dict[str, Any] | None = None

    _s = field_validator("name", "code", mode="before")(_strip)


class RefOut(BaseModel):
    id: uuid.UUID
    code: str | None
    name: str
    sort: int
    is_active: bool
    parent_id: uuid.UUID | None = None
    extra: dict[str, Any]


class KindOut(BaseModel):
    kind: str
    title: str
    tree: bool


def _kind(kind: str) -> tuple[Kind, type]:
    if kind not in KINDS:
        raise not_found("Справочник")
    return KINDS[kind], MODELS[kind]


def _extra(k: Kind, data: dict) -> dict:
    try:
        return k.extra.model_validate(data).model_dump()
    except ValidationError as e:
        raise bad_request(
            "invalid_extra", "; ".join(f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in e.errors())
        ) from None


def _out(row: Any, k: Kind) -> RefOut:
    return RefOut(
        id=row.id,
        code=row.code,
        name=row.name,
        sort=row.sort,
        is_active=row.is_active,
        parent_id=getattr(row, "parent_id", None) if k.tree else None,
        extra=row.extra or {},
    )


def _snap(row: Any) -> dict:
    return {c: getattr(row, c, None) for c in ("code", "name", "sort", "is_active", "parent_id", "extra")}


async def _can_edit(session, user, k: Kind) -> None:
    if k.perm not in await effective_permissions(session, user):
        raise forbidden()


async def _check_parent(session, model, k: Kind, row_id: uuid.UUID | None, parent_id: uuid.UUID | None) -> None:
    if not parent_id:
        return
    if not k.tree:
        raise bad_request("no_tree", "У этого справочника нет вложенности")
    seen = set()
    cur = parent_id
    while cur:
        if cur == row_id or cur in seen:
            raise bad_request("cycle", "Элемент не может быть вложен сам в себя")
        seen.add(cur)
        parent = await session.get(model, cur)
        if parent is None:
            raise bad_request("unknown_parent", "Родительский элемент не найден")
        cur = parent.parent_id


def _integrity(e: IntegrityError) -> Exception:
    msg = str(e.orig)
    if "_name" in msg:
        return conflict("duplicate_name", "Запись с таким названием уже есть")
    if "_code" in msg:
        return conflict("duplicate_code", "Запись с таким кодом уже есть")
    if "foreign key" in msg.lower():
        return conflict("in_use", "Запись используется — её можно только деактивировать")
    return conflict("conflict", "Конфликт данных")


@router.get("", response_model=list[KindOut])
async def kinds(_: CurrentUser):
    return [KindOut(kind=k, title=v.title, tree=v.tree) for k, v in KINDS.items()]


@router.get("/{kind}", response_model=list[RefOut])
async def list_items(kind: str, session: Session, _: CurrentUser, active: bool | None = None):
    k, model = _kind(kind)
    q = select(model)
    if active is not None:
        q = q.where(model.is_active == active)
    rows = (await session.scalars(q.order_by(model.sort, func.lower(model.name)))).all()
    return [_out(r, k) for r in rows]


@router.post("/{kind}", response_model=RefOut, status_code=201)
async def create_item(kind: str, body: RefIn, request: Request, session: Session, user: CurrentUser):
    k, model = _kind(kind)
    await _can_edit(session, user, k)
    if body.name is None:
        raise bad_request("name_required", "Укажите название")
    await _check_parent(session, model, k, None, body.parent_id)
    data = dict(
        code=body.code,
        name=body.name,
        sort=body.sort,
        is_active=body.is_active,
        extra=_extra(k, body.extra),
        created_by=user.id,
        updated_by=user.id,
    )
    if k.tree:
        data["parent_id"] = body.parent_id
    row = model(**data)
    session.add(row)
    try:
        await session.flush()
    except IntegrityError as e:
        await session.rollback()
        raise _integrity(e) from None
    audit(
        session,
        user_id=user.id,
        entity=kind,
        entity_id=row.id,
        action="create",
        after=_snap(row),
        ip=client_ip(request),
    )
    await session.commit()
    return _out(row, k)


@router.patch("/{kind}/{item_id}", response_model=RefOut)
async def update_item(
    kind: str, item_id: uuid.UUID, body: RefPatch, request: Request, session: Session, user: CurrentUser
):
    k, model = _kind(kind)
    await _can_edit(session, user, k)
    row = await session.get(model, item_id)
    if row is None:
        raise not_found()
    patch = body.model_dump(exclude_unset=True)
    if "name" in patch and not patch["name"]:
        raise bad_request("name_required", "Укажите название")
    if "parent_id" in patch:
        await _check_parent(session, model, k, row.id, patch["parent_id"])
    if "extra" in patch:
        patch["extra"] = _extra(k, {**(row.extra or {}), **(patch["extra"] or {})})
    before = _snap(row)
    for f, v in patch.items():
        setattr(row, f, v)
    row.updated_by = user.id
    try:
        await session.flush()
    except IntegrityError as e:
        await session.rollback()
        raise _integrity(e) from None
    audit(
        session,
        user_id=user.id,
        entity=kind,
        entity_id=row.id,
        action="update",
        before=before,
        after=_snap(row),
        ip=client_ip(request),
    )
    await session.commit()
    return _out(row, k)


@router.delete("/{kind}/{item_id}", status_code=204)
async def delete_item(kind: str, item_id: uuid.UUID, request: Request, session: Session, user: CurrentUser):
    k, model = _kind(kind)
    await _can_edit(session, user, k)
    row = await session.get(model, item_id)
    if row is None:
        raise not_found()
    before = _snap(row)
    await session.delete(row)
    try:
        await session.flush()
    except IntegrityError as e:
        await session.rollback()
        raise _integrity(e) from None
    audit(
        session, user_id=user.id, entity=kind, entity_id=item_id, action="delete", before=before, ip=client_ip(request)
    )
    await session.commit()
