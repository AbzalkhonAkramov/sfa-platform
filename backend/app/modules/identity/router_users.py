import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import Session, client_ip, require
from app.core.errors import bad_request, conflict, not_found
from app.core.security import generate_temp_password, hash_password, password_problem
from app.modules.identity import service
from app.modules.identity.models import Role, User
from app.modules.identity.schemas import TempPasswordOut, UserCreate, UserCreated, UserOut, UserPage, UserUpdate
from app.modules.system.audit import audit

router = APIRouter(prefix="/users", tags=["users"])
Admin = Annotated[User, Depends(require("settings.users"))]

AUDIT_FIELDS = ("login", "full_name", "phone", "email", "role_code", "lang", "is_active")


def snap(u: User) -> dict:
    return {f: getattr(u, f) for f in AUDIT_FIELDS}


async def _check_role(session: AsyncSession, code: str) -> None:
    if not await session.get(Role, code):
        raise bad_request("unknown_role", f"Роль «{code}» не найдена")


async def _admins_left(session: AsyncSession, excluding: uuid.UUID) -> int:
    return (
        await session.scalar(
            select(func.count())
            .select_from(User)
            .where(User.role_code == "admin", User.is_active, User.id != excluding)
        )
        or 0
    )


@router.get("", response_model=UserPage)
async def list_users(
    session: Session,
    _: Admin,
    search: str | None = None,
    role: Annotated[list[str] | None, Query()] = None,
    active: bool | None = None,
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
):
    q = select(User)
    if search:
        like = f"%{search.strip()}%"
        q = q.where(
            or_(User.login.ilike(like), User.full_name.ilike(like), User.phone.ilike(like), User.email.ilike(like))
        )
    if role:
        q = q.where(User.role_code.in_(role))
    if active is not None:
        q = q.where(User.is_active == active)
    total = await session.scalar(select(func.count()).select_from(q.subquery())) or 0
    items = (await session.scalars(q.order_by(User.full_name).limit(limit).offset(offset))).all()
    return UserPage(items=[UserOut.model_validate(u) for u in items], total=total)


@router.post("", response_model=UserCreated, status_code=201)
async def create_user(body: UserCreate, request: Request, session: Session, me: Admin):
    await _check_role(session, body.role_code)
    if await session.scalar(select(User.id).where(func.lower(User.login) == body.login.lower())):
        raise conflict("login_taken", "Такой логин уже есть")
    temp = None
    if body.password:
        if problem := password_problem(body.password):
            raise bad_request("weak_password", problem)
        password = body.password
    else:
        password = temp = generate_temp_password()
    user = User(
        login=body.login,
        full_name=body.full_name,
        role_code=body.role_code,
        phone=body.phone,
        email=body.email,
        lang=body.lang,
        password_hash=hash_password(password),
        must_change_password=True,
        created_by=me.id,
        updated_by=me.id,
    )
    session.add(user)
    await session.flush()
    audit(
        session,
        user_id=me.id,
        entity="user",
        entity_id=user.id,
        action="create",
        after=snap(user),
        ip=client_ip(request),
    )
    await session.commit()
    await session.refresh(user)
    return UserCreated(user=UserOut.model_validate(user), temp_password=temp)


@router.get("/{user_id}", response_model=UserOut)
async def get_user(user_id: uuid.UUID, session: Session, _: Admin):
    user = await session.get(User, user_id)
    if not user:
        raise not_found("Учётная запись")
    return user


@router.patch("/{user_id}", response_model=UserOut)
async def update_user(user_id: uuid.UUID, body: UserUpdate, request: Request, session: Session, me: Admin):
    user = await session.get(User, user_id)
    if not user:
        raise not_found("Учётная запись")
    patch = body.model_dump(exclude_unset=True)
    if "role_code" in patch:
        await _check_role(session, patch["role_code"])
    demoting = user.role_code == "admin" and (
        patch.get("role_code", "admin") != "admin" or patch.get("is_active") is False
    )
    if demoting and await _admins_left(session, user.id) == 0:
        raise conflict("last_admin", "Нельзя снять последнего активного администратора")
    before = snap(user)
    for k, v in patch.items():
        setattr(user, k, v)
    user.updated_by = me.id
    if patch.get("is_active") is False or ("role_code" in patch and patch["role_code"] != before["role_code"]):
        await service.revoke_all(session, user.id)
    audit(
        session,
        user_id=me.id,
        entity="user",
        entity_id=user.id,
        action="update",
        before=before,
        after=snap(user),
        ip=client_ip(request),
    )
    await session.commit()
    await session.refresh(user)
    return user


@router.post("/{user_id}/reset-password", response_model=TempPasswordOut)
async def reset_password(user_id: uuid.UUID, request: Request, session: Session, me: Admin):
    user = await session.get(User, user_id)
    if not user:
        raise not_found("Учётная запись")
    temp = generate_temp_password()
    user.password_hash = hash_password(temp)
    user.must_change_password = True
    user.failed_logins = 0
    user.locked_until = None
    user.updated_by = me.id
    await service.revoke_all(session, user.id)
    audit(session, user_id=me.id, entity="user", entity_id=user.id, action="reset_password", ip=client_ip(request))
    await session.commit()
    return TempPasswordOut(temp_password=temp)
