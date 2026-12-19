import asyncio

from alembic import context
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import get_settings
from app.core.db import Base
from app.modules.catalog import models as _catalog  # noqa: F401
from app.modules.crm import models as _crm  # noqa: F401
from app.modules.field import models as _field  # noqa: F401
from app.modules.finance import models as _finance  # noqa: F401
from app.modules.identity import models as _identity  # noqa: F401
from app.modules.inventory import models as _inventory  # noqa: F401
from app.modules.org import models as _org  # noqa: F401
from app.modules.plans import models as _plans  # noqa: F401
from app.modules.ref import models as _ref  # noqa: F401
from app.modules.sales import models as _sales  # noqa: F401
from app.modules.system import models as _system  # noqa: F401
from app.modules.telegram import models as _telegram  # noqa: F401

SCHEMAS = [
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
]
target_metadata = Base.metadata


def include_name(name, type_, parent_names):
    if type_ == "schema":
        return name in SCHEMAS
    return True


def do_run(connection):
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        include_schemas=True,
        include_name=include_name,
        version_table_schema="public",
        compare_type=True,
    )
    with context.begin_transaction():
        context.run_migrations()


async def run_online():
    engine = create_async_engine(get_settings().database_url)
    async with engine.connect() as conn:
        await conn.run_sync(do_run)
    await engine.dispose()


if context.is_offline_mode():
    context.configure(
        url=get_settings().database_url, target_metadata=target_metadata, literal_binds=True, include_schemas=True
    )
    with context.begin_transaction():
        context.run_migrations()
else:
    asyncio.run(run_online())
