import uuid
from collections.abc import Callable
from typing import Annotated

import jwt
from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.core.errors import AppError, forbidden, unauthorized
from app.core.security import decode_access_token
from app.modules.identity.models import User
from app.modules.identity.service import effective_permissions

Session = Annotated[AsyncSession, Depends(get_session)]
_bearer = HTTPBearer(auto_error=False)


async def current_user(
    session: Session, creds: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)]
) -> User:
    if creds is None:
        raise unauthorized()
    try:
        payload = decode_access_token(creds.credentials)
        user_id = uuid.UUID(payload["sub"])
    except (jwt.PyJWTError, ValueError, KeyError):
        raise unauthorized("Сессия истекла") from None
    user = await session.get(User, user_id)
    if user is None or not user.is_active:
        raise unauthorized()
    return user


CurrentUser = Annotated[User, Depends(current_user)]


def require(*codes: str) -> Callable:
    """Зависимость: нужен хотя бы один из перечисленных прав."""

    async def checker(session: Session, user: CurrentUser) -> User:
        if user.must_change_password:
            raise AppError(403, "password_change_required", "Смените временный пароль")
        perms = await effective_permissions(session, user)
        if not perms.intersection(codes):
            raise forbidden()
        return user

    return checker


def client_ip(request: Request) -> str | None:
    return request.client.host if request.client else None
