import hashlib
import re
import secrets
import uuid
from datetime import UTC, datetime, timedelta

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

from app.core.config import get_settings

_ph = PasswordHasher()
# хэш для выравнивания времени ответа, когда логин не найден
_DUMMY_HASH = _ph.hash(secrets.token_urlsafe(16))


def hash_password(password: str) -> str:
    return _ph.hash(password)


def verify_password(password: str, password_hash: str | None) -> bool:
    try:
        return _ph.verify(password_hash or _DUMMY_HASH, password) and password_hash is not None
    except (VerificationError, InvalidHashError):
        return False


def needs_rehash(password_hash: str) -> bool:
    return _ph.check_needs_rehash(password_hash)


def password_problem(password: str) -> str | None:
    """Текст ошибки, если пароль слабый; иначе None."""
    if len(password) < 8:
        return "Пароль должен быть не короче 8 символов"
    if not (re.search(r"\d", password) and re.search(r"[^\W\d_]", password)):
        return "Пароль должен содержать буквы и цифры"
    return None


def generate_temp_password() -> str:
    # без похожих символов (0/O, 1/l), обязательно буквы и цифры
    alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789"
    while True:
        p = "".join(secrets.choice(alphabet) for _ in range(12))
        if password_problem(p) is None:
            return p


def create_access_token(user_id: uuid.UUID, role: str) -> tuple[str, int]:
    s = get_settings()
    now = datetime.now(UTC)
    ttl = s.access_ttl_minutes * 60
    payload = {"sub": str(user_id), "role": role, "iat": now, "exp": now + timedelta(seconds=ttl), "iss": s.jwt_issuer}
    return jwt.encode(payload, s.jwt_secret, algorithm="HS256"), ttl


def decode_access_token(token: str) -> dict:
    s = get_settings()
    return jwt.decode(
        token, s.jwt_secret, algorithms=["HS256"], issuer=s.jwt_issuer, options={"require": ["exp", "sub"]}
    )


def new_refresh_token() -> tuple[str, str]:
    """(токен для клиента, sha256-хэш для БД)"""
    raw = secrets.token_urlsafe(48)
    return raw, hash_refresh_token(raw)


def hash_refresh_token(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()
