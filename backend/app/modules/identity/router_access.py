import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from sqlalchemy import delete, func, select

from app.core.deps import Session, client_ip, require
from app.core.errors import bad_request, not_found
from app.modules.identity.catalog import LEAF_PERMISSIONS
from app.modules.identity.models import Permission, Role, RolePermission, User, UserPermission
from app.modules.identity.schemas import PermissionNode, PermissionSet, RoleOut, UserOverrides
from app.modules.system.audit import audit

router = APIRouter(prefix="/access", tags=["access"])
AccessAdmin = Annotated[User, Depends(require("settings.access"))]


def _validate(codes: list[str]) -> list[str]:
    unknown = sorted(set(codes) - set(LEAF_PERMISSIONS))
    if unknown:
        raise bad_request("unknown_permission", f"Неизвестные права: {', '.join(unknown)}")
    return sorted(set(codes))


@router.get("/roles", response_model=list[RoleOut])
async def roles(session: Session, _: AccessAdmin):
    counts = dict((await session.execute(select(User.role_code, func.count()).group_by(User.role_code))).all())
    rows = (await session.scalars(select(Role))).all()
    return [RoleOut(code=r.code, name=r.name, users=counts.get(r.code, 0)) for r in rows]


@router.get("/permissions", response_model=list[PermissionNode])
async def permissions(session: Session, _: AccessAdmin):
    rows = (await session.scalars(select(Permission).order_by(Permission.sort))).all()
    groups = [PermissionNode(code=p.code, name=p.name_ru) for p in rows if p.parent_code is None]
    by = {g.code: g for g in groups}
    for p in rows:
        if p.parent_code in by:
            by[p.parent_code].children.append(PermissionNode(code=p.code, name=p.name_ru))
    return groups


@router.get("/roles/{code}/permissions", response_model=PermissionSet)
async def role_permissions(code: str, session: Session, _: AccessAdmin):
    if not await session.get(Role, code):
        raise not_found("Роль")
    if code == "admin":
        return PermissionSet(permissions=LEAF_PERMISSIONS)
    rows = (await session.scalars(select(RolePermission.permission_code).where(RolePermission.role_code == code))).all()
    return PermissionSet(permissions=sorted(rows))


@router.put("/roles/{code}/permissions", response_model=PermissionSet)
async def set_role_permissions(code: str, body: PermissionSet, request: Request, session: Session, me: AccessAdmin):
    if not await session.get(Role, code):
        raise not_found("Роль")
    if code == "admin":
        raise bad_request("admin_fixed", "У администратора всегда все права")
    codes = _validate(body.permissions)
    before = sorted(
        (await session.scalars(select(RolePermission.permission_code).where(RolePermission.role_code == code))).all()
    )
    await session.execute(delete(RolePermission).where(RolePermission.role_code == code))
    session.add_all(RolePermission(role_code=code, permission_code=c) for c in codes)
    audit(
        session,
        user_id=me.id,
        entity="role",
        entity_id=code,
        action="set_permissions",
        before={"permissions": before},
        after={"permissions": codes},
        ip=client_ip(request),
    )
    await session.commit()
    return PermissionSet(permissions=codes)


@router.get("/users/{user_id}/overrides", response_model=UserOverrides)
async def user_overrides(user_id: uuid.UUID, session: Session, _: AccessAdmin):
    if not await session.get(User, user_id):
        raise not_found("Учётная запись")
    rows = (
        await session.execute(
            select(UserPermission.permission_code, UserPermission.granted).where(UserPermission.user_id == user_id)
        )
    ).all()
    return UserOverrides(grant=sorted(c for c, g in rows if g), deny=sorted(c for c, g in rows if not g))


@router.put("/users/{user_id}/overrides", response_model=UserOverrides)
async def set_user_overrides(
    user_id: uuid.UUID, body: UserOverrides, request: Request, session: Session, me: AccessAdmin
):
    if not await session.get(User, user_id):
        raise not_found("Учётная запись")
    grant, deny = _validate(body.grant), _validate(body.deny)
    if set(grant) & set(deny):
        raise bad_request("conflict", "Одно право нельзя одновременно выдать и запретить")
    await session.execute(delete(UserPermission).where(UserPermission.user_id == user_id))
    session.add_all(
        [UserPermission(user_id=user_id, permission_code=c, granted=True) for c in grant]
        + [UserPermission(user_id=user_id, permission_code=c, granted=False) for c in deny]
    )
    audit(
        session,
        user_id=me.id,
        entity="user",
        entity_id=user_id,
        action="set_overrides",
        after={"grant": grant, "deny": deny},
        ip=client_ip(request),
    )
    await session.commit()
    return UserOverrides(grant=grant, deny=deny)
