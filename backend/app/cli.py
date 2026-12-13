"""Служебные команды:
python -m app.cli sync-access      — роли и права из каталога в БД
python -m app.cli create-admin     — первый администратор (пароль вводится скрыто)
"""

import asyncio
import getpass
import sys

from sqlalchemy import func, select

from app.core.db import SessionLocal
from app.core.security import hash_password, password_problem
from app.modules.identity.models import User
from app.modules.identity.service import sync_access_catalog


async def _sync() -> None:
    async with SessionLocal() as s:
        print(await sync_access_catalog(s))


async def _create_admin() -> None:
    login = input("Логин администратора: ").strip()
    full_name = input("Ф.И.О.: ").strip() or "Администратор"
    password = getpass.getpass("Пароль: ")
    if password != getpass.getpass("Повторите пароль: "):
        sys.exit("Пароли не совпадают")
    if problem := password_problem(password):
        sys.exit(problem)
    async with SessionLocal() as s:
        await sync_access_catalog(s)
        if await s.scalar(select(User.id).where(func.lower(User.login) == login.lower())):
            sys.exit("Такой логин уже есть")
        s.add(User(login=login, full_name=full_name, role_code="admin", password_hash=hash_password(password)))
        await s.commit()
    print(f"Администратор «{login}» создан")


def main() -> None:
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "sync-access":
        asyncio.run(_sync())
    elif cmd == "create-admin":
        asyncio.run(_create_admin())
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
