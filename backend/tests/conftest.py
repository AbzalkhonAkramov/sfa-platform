import os

os.environ.setdefault("ENV", "test")
os.environ["DATABASE_URL"] = os.environ.get(
    "TEST_DATABASE_URL", "postgresql+asyncpg://agentify:agentify@localhost:5433/agentify_test"
)
os.environ.setdefault("JWT_SECRET", "test-secret-" + "x" * 40)
# настоящий токен из backend/.env в тестах не нужен: бот проверяется на подменённом Bot API
os.environ["TELEGRAM_BOT_TOKEN"] = ""
os.environ["TELEGRAM_BOT_USERNAME"] = ""
os.environ.setdefault("MEDIA_DIR", os.path.join(os.path.dirname(__file__), "..", "var", "test-media"))

import pytest  # noqa: E402
from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from httpx import ASGITransport, AsyncClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from app.core.db import SessionLocal, engine  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.main import app  # noqa: E402
from app.modules.identity.models import User  # noqa: E402
from app.modules.identity.service import sync_access_catalog  # noqa: E402

ADMIN_PASSWORD = "Admin-pass-123"


def pytest_collection_modifyitems(items):
    # один event loop на всю сессию: общий пул соединений с БД
    marker = pytest.mark.asyncio(loop_scope="session")
    for item in items:
        if _is_async(item):
            item.add_marker(marker, append=False)


def _is_async(item) -> bool:
    import inspect

    return inspect.iscoroutinefunction(getattr(item, "function", None))


SCHEMAS = (
    "identity",
    "system",
    "ref",
    "org",
    "inventory",
    "catalog",
    "crm",
    "sales",
    "finance",
    "field",
    "plans",
    "telegram",
)


@pytest.fixture(scope="session", autouse=True)
async def database():
    async with engine.begin() as c:
        for schema in SCHEMAS:
            await c.execute(text(f"DROP SCHEMA IF EXISTS {schema} CASCADE"))
        await c.execute(text("DROP TABLE IF EXISTS alembic_version"))
    await engine.dispose()
    cfg = Config("alembic.ini")
    import asyncio

    await asyncio.to_thread(command.upgrade, cfg, "head")
    async with SessionLocal() as s:
        await sync_access_catalog(s)
    yield
    await engine.dispose()


@pytest.fixture(autouse=True)
async def clean(database):
    async with engine.begin() as c:
        # все таблицы, кроме системного каталога ролей и прав
        tables = (
            (
                await c.execute(
                    text(
                        "SELECT format('%I.%I', schemaname, tablename) FROM pg_tables WHERE schemaname = ANY(:s) "
                        "AND NOT (schemaname = 'identity' AND tablename IN ('role', 'permission', 'role_permission'))"
                    ),
                    {"s": list(SCHEMAS)},
                )
            )
            .scalars()
            .all()
        )
        await c.execute(text(f"TRUNCATE {', '.join(tables)} RESTART IDENTITY CASCADE"))
        seqs = (
            ["catalog.product_code_seq", "crm.client_code_seq", "sales.order_seq", "sales.trip_seq"]
            + [
                f"finance.{k}_seq"
                for k in ("payment", "supplier_payment", "expense", "cash_income", "cash_transfer", "opening_balance")
            ]
            + [
                f"inventory.stock_doc_{k}_seq"
                for k in ("purchase", "transfer", "adjustment", "writeoff", "supplier_return")
            ]
        )
        for seq in seqs:
            await c.execute(text(f"ALTER SEQUENCE {seq} RESTART"))
        await c.execute(text("DELETE FROM identity.role_permission"))
    async with SessionLocal() as s:
        # вернуть права ролей по умолчанию
        from app.modules.identity.catalog import DEFAULT_ROLE_PERMISSIONS
        from app.modules.identity.models import RolePermission

        for role, perms in DEFAULT_ROLE_PERMISSIONS.items():
            s.add_all(RolePermission(role_code=role, permission_code=p) for p in perms)
        s.add(
            User(
                login="admin", full_name="Администратор", role_code="admin", password_hash=hash_password(ADMIN_PASSWORD)
            )
        )
        await s.commit()


@pytest.fixture
async def client():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


async def login(client: AsyncClient, login: str, password: str, mobile: bool = False) -> dict:
    r = await client.post(
        "/api/auth/login", json={"login": login, "password": password}, headers={"X-Client": "mobile"} if mobile else {}
    )
    assert r.status_code == 200, r.text
    return r.json()


@pytest.fixture
async def admin(client) -> dict:
    tok = await login(client, "admin", ADMIN_PASSWORD)
    return {"Authorization": f"Bearer {tok['access_token']}"}
