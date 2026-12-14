import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.errors import AppError, unauthorized
from app.core.security import (
    create_access_token,
    hash_password,
    hash_refresh_token,
    needs_rehash,
    new_refresh_token,
    verify_password,
)
from app.modules.identity.catalog import DEFAULT_ROLE_PERMISSIONS, LEAF_PERMISSIONS, PERMISSIONS, ROLES
from app.modules.identity.models import Permission, RefreshToken, Role, RolePermission, User, UserPermission

INVALID = "Неверный логин или пароль"


def now() -> datetime:
    return datetime.now(UTC)


async def effective_permissions(session: AsyncSession, user: User) -> set[str]:
    if user.role_code == "admin":
        return set(LEAF_PERMISSIONS)
    role = set(
        (
            await session.scalars(
                select(RolePermission.permission_code).where(RolePermission.role_code == user.role_code)
            )
        ).all()
    )
    rows = (
        await session.execute(
            select(UserPermission.permission_code, UserPermission.granted).where(UserPermission.user_id == user.id)
        )
    ).all()
    for code, granted in rows:
        (role.add if granted else role.discard)(code)
    return role


async def issue_tokens(
    session: AsyncSession, user: User, *, user_agent: str | None, ip: str | None
) -> tuple[str, int, str]:
    access, ttl = create_access_token(user.id, user.role_code)
    raw, digest = new_refresh_token()
    session.add(
        RefreshToken(
            user_id=user.id,
            token_hash=digest,
            expires_at=now() + timedelta(days=get_settings().refresh_ttl_days),
            user_agent=(user_agent or "")[:256],
            ip=ip,
        )
    )
    return access, ttl, raw


async def authenticate(session: AsyncSession, login: str, password: str) -> User:
    s = get_settings()
    user = await session.scalar(select(User).where(func.lower(User.login) == login.strip().lower()))
    if user is None:
        verify_password(password, None)  # выравниваем время ответа
        raise unauthorized(INVALID)
    if user.locked_until and user.locked_until > now():
        raise AppError(423, "locked", "Слишком много попыток. Повторите позже.")
    if not verify_password(password, user.password_hash):
        user.failed_logins += 1
        if user.failed_logins >= s.max_failed_logins:
            user.locked_until = now() + timedelta(minutes=s.lockout_minutes)
            user.failed_logins = 0
        await session.commit()
        raise unauthorized(INVALID)
    if not user.is_active:
        raise unauthorized(INVALID)
    user.failed_logins = 0
    user.locked_until = None
    user.last_login_at = now()
    if user.password_hash and needs_rehash(user.password_hash):
        user.password_hash = hash_password(password)
    return user


ROTATION_GRACE = timedelta(seconds=30)


async def rotate_refresh(
    session: AsyncSession, raw: str, *, user_agent: str | None, ip: str | None
) -> tuple[User, str, int, str]:
    token = await session.scalar(
        select(RefreshToken).where(RefreshToken.token_hash == hash_refresh_token(raw)).with_for_update()
    )
    if token is None:
        raise unauthorized("Сессия истекла, войдите снова")
    if token.rotated_at is not None and now() - token.rotated_at < ROTATION_GRACE:
        # две вкладки/запроса обновили сессию одновременно: второй просто повторит запрос с новой cookie
        raise AppError(401, "refresh_race", "Сессия уже обновлена, повторите запрос")
    if token.revoked_at is not None:
        # повторное использование отозванного токена — вероятная кража: завершаем все сессии
        await revoke_all(session, token.user_id)
        await session.commit()
        raise unauthorized("Сессия завершена, войдите снова")
    if token.expires_at <= now():
        raise unauthorized("Сессия истекла, войдите снова")
    user = await session.get(User, token.user_id)
    if user is None or not user.is_active:
        raise unauthorized("Сессия завершена, войдите снова")
    token.revoked_at = token.rotated_at = now()
    access, ttl, new_raw = await issue_tokens(session, user, user_agent=user_agent, ip=ip)
    return user, access, ttl, new_raw


async def revoke_refresh(session: AsyncSession, raw: str) -> None:
    await session.execute(
        update(RefreshToken)
        .where(RefreshToken.token_hash == hash_refresh_token(raw), RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now())
    )


async def revoke_all(session: AsyncSession, user_id: uuid.UUID, except_hash: str | None = None) -> None:
    q = update(RefreshToken).where(RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None))
    if except_hash:
        q = q.where(RefreshToken.token_hash != except_hash)
    await session.execute(q.values(revoked_at=now()))


async def sync_access_catalog(session: AsyncSession) -> dict[str, int]:
    """Добавляет новые роли/права из каталога. Права ролей задаются по умолчанию только для новых ролей."""
    existing_roles = set((await session.scalars(select(Role.code))).all())
    for code, name in ROLES.items():
        if code in existing_roles:
            await session.execute(update(Role).where(Role.code == code).values(name=name))
        else:
            session.add(Role(code=code, name=name))
    existing_perms = set((await session.scalars(select(Permission.code))).all())
    for i, (code, (parent, name)) in enumerate(PERMISSIONS.items()):
        if code in existing_perms:
            await session.execute(
                update(Permission).where(Permission.code == code).values(parent_code=parent, name_ru=name, sort=i)
            )
        else:
            session.add(Permission(code=code, parent_code=parent, name_ru=name, sort=i))
    removed = existing_perms - set(PERMISSIONS)
    if removed:
        await session.execute(delete(Permission).where(Permission.code.in_(removed)))
    await session.flush()
    new_roles = set(ROLES) - existing_roles
    for role in new_roles:
        for p in DEFAULT_ROLE_PERMISSIONS.get(role, []):
            session.add(RolePermission(role_code=role, permission_code=p))
    await session.commit()
    return {
        "roles_added": len(new_roles),
        "permissions_added": len(set(PERMISSIONS) - existing_perms),
        "permissions_removed": len(removed),
    }
