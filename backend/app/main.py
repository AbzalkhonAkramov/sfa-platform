from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.core.config import get_settings
from app.core.db import engine
from app.modules.catalog import router as catalog
from app.modules.crm import router as crm
from app.modules.field import router as field
from app.modules.finance import router as finance
from app.modules.identity import router_access, router_auth, router_users
from app.modules.imports import router as imports
from app.modules.inventory import docs as stock_docs
from app.modules.inventory import router as inventory
from app.modules.org import router as org
from app.modules.plans import router as plans
from app.modules.ref import router as ref
from app.modules.reports import router as reports
from app.modules.sales import router as sales
from app.modules.sync import router as sync
from app.modules.system import periods
from app.modules.telegram import router as telegram


def create_app() -> FastAPI:
    s = get_settings()
    app = FastAPI(
        title="Agentify API",
        version="0.1.0",
        docs_url=None if s.is_prod else "/api/docs",
        openapi_url=None if s.is_prod else "/api/openapi.json",
    )
    app.add_middleware(
        CORSMiddleware, allow_origins=s.cors_origins, allow_credentials=True, allow_methods=["*"], allow_headers=["*"]
    )
    routers = (
        router_auth.router,
        router_users.router,
        router_access.router,
        ref.router,
        org.company,
        org.employees,
        inventory.warehouses,
        inventory.suppliers,
        catalog.products,
        catalog.prices,
        crm.clients,
        stock_docs.router,
        sales.router,
        finance.cashboxes,
        finance.router,
        reports.router,
        imports.router,
        sync.router,
        field.router,
        plans.router,
        telegram.router,
        periods.router,
    )
    for r in routers:
        app.include_router(r, prefix="/api")

    @app.get("/api/health", tags=["system"])
    async def health() -> dict:
        async with engine.connect() as c:
            await c.execute(text("select 1"))
        return {"status": "ok"}

    return app


app = create_app()
