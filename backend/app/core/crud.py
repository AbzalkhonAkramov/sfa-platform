"""Генератор типовых REST-роутеров: список (поиск, фильтры, страницы), карточка, создание,
изменение, удаление — с проверкой прав, журналом действий и понятными ошибками уникальности/ссылок."""

import uuid
from collections.abc import Awaitable, Callable, Sequence
from typing import Any, Generic, TypeVar

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel
from sqlalchemy import Select, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import AppError, conflict, forbidden, not_found
from app.modules.identity.models import User
from app.modules.identity.service import effective_permissions
from app.modules.system.audit import audit

Hook = Callable[[AsyncSession, Any, dict, User], Awaitable[None]]


T = TypeVar("T")


class Page(BaseModel, Generic[T]):
    items: list[T]
    total: int


def integrity_error(e: IntegrityError, messages: dict[str, str] | None = None) -> AppError:
    msg = str(e.orig)
    for key, text in (messages or {}).items():
        if key in msg:
            return conflict("duplicate", text)
    if "foreign key" in msg.lower() and ("still referenced" in msg or "is referenced" in msg):
        return conflict("in_use", "Запись используется в других документах — её можно только деактивировать")
    if "foreign key" in msg.lower():
        return conflict("bad_reference", "Ссылка на несуществующую запись")
    if "unique" in msg.lower() or "duplicate" in msg.lower():
        return conflict("duplicate", "Такая запись уже есть")
    return conflict("conflict", "Конфликт данных")


async def check_perm(session: AsyncSession, user: User, perm: str | None) -> None:
    if perm is None:
        return
    if user.must_change_password:
        raise AppError(403, "password_change_required", "Смените временный пароль")
    if perm not in await effective_permissions(session, user):
        raise forbidden()


def snapshot(row: Any, fields: Sequence[str]) -> dict:
    return {f: getattr(row, f, None) for f in fields}


def crud_router(
    *,
    prefix: str,
    tag: str,
    model: type,
    entity: str,
    title: str,
    schema_in: type[BaseModel],
    schema_patch: type[BaseModel],
    schema_out: type[BaseModel],
    read_perm: str | None,
    write_perm: str,
    search: Sequence[str] = ("name",),
    filters: Sequence[str] = (),
    order_by: Sequence[Any] | None = None,
    unique_messages: dict[str, str] | None = None,
    before_save: Hook | None = None,
    after_save: Hook | None = None,
    to_out: Callable[[AsyncSession, Sequence[Any]], Awaitable[list[Any]]] | None = None,
    base_query: Callable[[], Select] | None = None,
    allow_delete: bool = True,
    max_limit: int = 5000,
    create_perm: str | None = None,
    extra_filter: Callable[[Request, Select], Select] | None = None,
) -> APIRouter:
    router = APIRouter(prefix=prefix, tags=[tag])
    audit_fields = [f for f in schema_out.model_fields if f not in ("id",)]

    async def out(session: AsyncSession, rows: Sequence[Any]) -> list[Any]:
        if to_out:
            return await to_out(session, rows)
        return [schema_out.model_validate(r, from_attributes=True) for r in rows]

    async def load(session: AsyncSession, item_id: uuid.UUID) -> Any:
        row = await session.get(model, item_id)
        if row is None:
            raise not_found(title)
        return row

    async def save(
        session: AsyncSession, row: Any, data: dict, user: User, request: Request, action: str, before: dict | None
    ):
        if before_save:
            await before_save(session, row, data, user)
        for k, v in data.items():
            if hasattr(model, k):
                setattr(row, k, v)
        if hasattr(row, "updated_by"):
            row.updated_by = user.id
        if action == "create":
            if hasattr(row, "created_by"):
                row.created_by = user.id
            session.add(row)
        try:
            await session.flush()
            if after_save:
                await after_save(session, row, data, user)
                await session.flush()
        except IntegrityError as e:
            await session.rollback()
            raise integrity_error(e, unique_messages) from None
        audit(
            session,
            user_id=user.id,
            entity=entity,
            entity_id=row.id,
            action=action,
            before=before,
            after=snapshot(row, audit_fields),
            ip=client_ip(request),
        )
        await session.commit()
        await session.refresh(row)
        return (await out(session, [row]))[0]

    @router.get("", response_model=Page[schema_out])  # type: ignore[valid-type]
    async def list_rows(
        request: Request,
        session: Session,
        user: CurrentUser,
        q: str | None = None,
        active: bool | None = None,
        limit: int = Query(1000, ge=1, le=max_limit),
        offset: int = Query(0, ge=0),
    ):
        await check_perm(session, user, read_perm)
        stmt = base_query() if base_query else select(model)
        if q and search:
            like = f"%{q.strip()}%"
            stmt = stmt.where(or_(*[getattr(model, c).ilike(like) for c in search]))
        if active is not None and hasattr(model, "is_active"):
            stmt = stmt.where(model.is_active == active)
        for f in filters:
            vals = request.query_params.getlist(f)
            if vals:
                col = getattr(model, f)
                try:
                    parsed = [uuid.UUID(v) for v in vals] if f.endswith("_id") else vals
                except ValueError:
                    raise AppError(422, "bad_filter", f"Неверное значение фильтра {f}") from None
                stmt = stmt.where(col.in_(parsed))
        if extra_filter:
            stmt = extra_filter(request, stmt)
        total = await session.scalar(select(func.count()).select_from(stmt.order_by(None).subquery())) or 0
        order = order_by if order_by is not None else [func.lower(model.name)]
        rows = (await session.scalars(stmt.order_by(*order).limit(limit).offset(offset))).all()
        return {"items": await out(session, rows), "total": total}

    @router.get("/{item_id}", response_model=schema_out)
    async def get_row(item_id: uuid.UUID, session: Session, user: CurrentUser):
        await check_perm(session, user, read_perm)
        return (await out(session, [await load(session, item_id)]))[0]

    @router.post("", response_model=schema_out, status_code=201)
    async def create_row(body: schema_in, request: Request, session: Session, user: CurrentUser):  # type: ignore[valid-type]
        await check_perm(session, user, create_perm or write_perm)
        return await save(session, model(), body.model_dump(), user, request, "create", None)

    @router.patch("/{item_id}", response_model=schema_out)
    async def update_row(item_id: uuid.UUID, body: schema_patch, request: Request, session: Session, user: CurrentUser):  # type: ignore[valid-type]
        await check_perm(session, user, write_perm)
        row = await load(session, item_id)
        before = snapshot(row, audit_fields)
        return await save(session, row, body.model_dump(exclude_unset=True), user, request, "update", before)

    if allow_delete:

        @router.delete("/{item_id}", status_code=204)
        async def delete_row(item_id: uuid.UUID, request: Request, session: Session, user: CurrentUser):
            await check_perm(session, user, write_perm)
            row = await load(session, item_id)
            before = snapshot(row, audit_fields)
            await session.delete(row)
            try:
                await session.flush()
            except IntegrityError as e:
                await session.rollback()
                raise integrity_error(e, unique_messages) from None
            audit(
                session,
                user_id=user.id,
                entity=entity,
                entity_id=item_id,
                action="delete",
                before=before,
                ip=client_ip(request),
            )
            await session.commit()

    return router
