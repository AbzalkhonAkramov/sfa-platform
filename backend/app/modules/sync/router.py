"""Синхронизация мобильного приложения агента.

Вниз (`GET /sync/pull`) — полный снимок того, что нужно агенту офлайн: его клиенты с днями посещения и балансами,
товары, текущие цены, доступные остатки складов, справочники, его заказы и оплаты за последние дни и настройки
приложения. «Сервер прав»: устройство заменяет локальные справочники снимком целиком.

Вверх документы идут обычными `POST /orders` и `POST /payments` с UUID, созданным на устройстве, —
повторная отправка того же документа возвращает уже созданный, дублей не бывает.
"""

import uuid
from datetime import timedelta
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crud import check_perm
from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import AppError
from app.core.schemas import ReqStr, Str
from app.modules.catalog.models import Product, ProductBarcode
from app.modules.catalog.router import current_prices
from app.modules.crm.models import Client, ClientAssignment
from app.modules.crm.router import client_before
from app.modules.finance import ledger
from app.modules.finance.models import Payment
from app.modules.identity.models import User
from app.modules.identity.service import effective_permissions
from app.modules.inventory.models import StockBalance, Warehouse
from app.modules.org.models import Employee
from app.modules.ref.models import MODELS
from app.modules.sales.models import SalesOrder, SalesOrderLine
from app.modules.system.audit import audit
from app.modules.system.models import AppConfig, MobileDevice

router = APIRouter(prefix="/sync", tags=["sync"])
ZERO = Decimal(0)
HISTORY_DAYS = 30
REFS = (
    "price_type",
    "payment_method",
    "return_reason",
    "reject_reason",
    "trade_direction",
    "territory",
    "client_category",
    "product_category",
    "brand",
    "unit",
    "tag",
    "photo_category",
)

# Значения по умолчанию (ТЗ §13.2). Офис меняет их на странице «Мобильные приложения».
DEFAULT_CONFIG: dict[str, Any] = {
    "client": {
        "can_create": True,
        "can_edit": False,
        "show_balance": True,
        "phone_prefix": "+998",
        "require_location": True,
        "require_phone": True,
    },
    "order": {
        "hide_out_of_stock": False,
        "comment_required": False,
        "min_sum": 0,
        "allow_shelf_return": True,
        "allow_exchange": False,
        "allow_manual_price_type": False,
        "ship_date_required": False,
    },
    "payment": {"allowed": True, "required": False},
    "visit": {
        "geofence_m": 250,
        "require_gps": False,
        "min_minutes": 0,
        "order_requires_visit": False,
        "photo_required": False,
    },
    "photo": {"max_width": 1600, "quality": 70},
    "gps": {"tracking": False, "interval_sec": 300, "min_distance_m": 50},
    "sync": {"mandatory_hours": 24, "max_pending": 50},
}


def _merge(base: dict, over: dict) -> dict:
    out = dict(base)
    for k, v in (over or {}).items():
        out[k] = _merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


async def effective_config(session: AsyncSession, employee_id: uuid.UUID | None) -> dict:
    rows = {
        r.employee_id: r.config
        for r in (
            await session.scalars(
                select(AppConfig).where((AppConfig.employee_id.is_(None)) | (AppConfig.employee_id == employee_id))
            )
        ).all()
    }
    cfg = _merge(DEFAULT_CONFIG, rows.get(None, {}))
    return _merge(cfg, rows.get(employee_id, {})) if employee_id else cfg


async def _agent(session: AsyncSession, user: User) -> Employee:
    emp = await session.scalar(select(Employee).where(Employee.user_id == user.id))
    if emp is None or not emp.is_active or emp.kind not in ("agent", "vanseller", "merchandiser"):
        raise AppError(403, "not_agent", "Приложение доступно только агентам — пользователь не привязан к агенту")
    return emp


def _num(v: Decimal | None) -> float | None:
    return None if v is None else float(v)


def _s(v: Any) -> str | None:
    return None if v is None else str(v)


def _client_json(c: Client, weekdays: list[int], bal: dict) -> dict:
    return {
        "id": str(c.id),
        "code": c.code,
        "name": c.name,
        "legal_name": c.legal_name,
        "contact_name": c.contact_name,
        "phone": c.phone,
        "address": c.address,
        "landmark": c.landmark,
        "lat": _num(c.lat),
        "lng": _num(c.lng),
        "territory_id": _s(c.territory_id),
        "category_id": _s(c.category_id),
        "price_type_id": _s(c.price_type_id),
        "credit_limit": _num(c.credit_limit),
        "status": c.status,
        "weekdays": weekdays,
        "balance": _num(sum(bal.values(), ZERO)),
        "balances": [{"trade_direction_id": _s(td), "balance": _num(v)} for td, v in bal.items() if v],
    }


@router.get("/pull")
async def pull(session: Session, user: CurrentUser):
    await check_perm(session, user, "orders.create")
    me = await _agent(session, user)
    perms = sorted(await effective_permissions(session, user))

    # клиенты агента (любой слот) и дни посещения
    assigned: dict[uuid.UUID, list[int]] = {}
    for cid, days in (
        await session.execute(
            select(ClientAssignment.client_id, ClientAssignment.weekdays).where(ClientAssignment.employee_id == me.id)
        )
    ).all():
        assigned.setdefault(cid, [])
        assigned[cid] = sorted(set(assigned[cid]) | set(days or []))
    clients = (
        list((await session.scalars(select(Client).where(Client.id.in_(assigned), Client.is_active))).all())
        if assigned
        else []
    )
    bal = await ledger.balances(session, "client", [c.id for c in clients]) if clients else {}

    products = list(
        (await session.scalars(select(Product).where(Product.is_active).order_by(Product.sort, Product.name))).all()
    )
    pids = [p.id for p in products]
    barcodes: dict[uuid.UUID, list[str]] = {}
    for bc, pid in (await session.execute(select(ProductBarcode.barcode, ProductBarcode.product_id))).all():
        barcodes.setdefault(pid, []).append(bc)
    prices = await current_prices(session, pids)

    # склады продаж: основные склады направления агента (без направления — все основные); у ван-селлера — его машина
    wq = select(Warehouse).where(Warehouse.is_active)
    warehouses = list((await session.scalars(wq.order_by(Warehouse.name))).all())
    if me.kind == "vanseller":
        mine = [w for w in warehouses if w.van_employee_id == me.id]
    else:
        mine = [
            w
            for w in warehouses
            if w.kind == "main"
            and (me.trade_direction_id is None or w.trade_direction_id in (None, me.trade_direction_id))
        ]
    stock = []
    if mine:
        for wid, pid, on_hand, reserved in (
            await session.execute(
                select(StockBalance.warehouse_id, StockBalance.product_id, StockBalance.on_hand, StockBalance.reserved)
                .where(StockBalance.warehouse_id.in_([w.id for w in mine]))
                .where(StockBalance.on_hand > 0)
            )
        ).all():
            stock.append({"warehouse_id": str(wid), "product_id": str(pid), "available": _num(on_hand - reserved)})

    refs: dict[str, list[dict]] = {}
    for kind in REFS:
        m = MODELS.get(kind)
        if m is None:
            continue
        rows = (await session.scalars(select(m).where(m.is_active).order_by(m.sort, m.name))).all()
        refs[kind] = [
            {"id": str(r.id), "name": r.name, "code": getattr(r, "code", None), **(getattr(r, "extra", None) or {})}
            for r in rows
        ]

    since = ledger.now() - timedelta(days=HISTORY_DAYS)
    from app.modules.field.models import Visit  # поле зависит от sync (настройки) — импорт здесь

    visits = (
        await session.execute(
            select(Visit.id, Visit.client_id, Visit.started_at, Visit.ended_at, Visit.reject_reason_id)
            .where(Visit.agent_id == me.id, Visit.started_at >= ledger.now() - timedelta(days=7))
            .order_by(Visit.started_at.desc())
        )
    ).all()
    orders = list(
        (
            await session.scalars(
                select(SalesOrder)
                .where(SalesOrder.agent_id == me.id, SalesOrder.ordered_at >= since)
                .order_by(SalesOrder.ordered_at.desc())
            )
        ).all()
    )
    lines: dict[uuid.UUID, list[dict]] = {}
    if orders:
        for ln in (
            await session.scalars(
                select(SalesOrderLine)
                .where(SalesOrderLine.order_id.in_([o.id for o in orders]))
                .order_by(SalesOrderLine.line_no)
            )
        ).all():
            lines.setdefault(ln.order_id, []).append(
                {
                    "product_id": str(ln.product_id),
                    "qty": _num(ln.qty),
                    "price": _num(ln.price),
                    "discount_pct": _num(ln.discount_pct),
                    "sum": _num(ln.sum),
                    "is_bonus": ln.is_bonus,
                }
            )
    payments = list(
        (
            await session.scalars(
                select(Payment)
                .where(Payment.collected_by == me.id, Payment.paid_at >= since)
                .order_by(Payment.paid_at.desc())
            )
        ).all()
    )
    return {
        "server_time": ledger.now().isoformat(),
        "me": {
            "user_id": str(user.id),
            "employee_id": str(me.id),
            "name": me.full_name,
            "kind": me.kind,
            "trade_direction_id": _s(me.trade_direction_id),
            "permissions": perms,
        },
        "config": await effective_config(session, me.id),
        "clients": [_client_json(c, assigned.get(c.id, []), bal.get(c.id, {})) for c in clients],
        "products": [
            {
                "id": str(p.id),
                "code": p.code,
                "name": p.name,
                "name_uz": p.name_uz,
                "category_id": _s(p.category_id),
                "brand_id": _s(p.brand_id),
                "unit_id": _s(p.unit_id),
                "trade_direction_id": _s(p.trade_direction_id),
                "pcs_in_block": p.pcs_in_block,
                "sell_by_block": p.sell_by_block,
                "barcodes": barcodes.get(p.id, []),
                "prices": {pt: _num(v) for pt, v in prices.get(p.id, {}).items()},
            }
            for p in products
        ],
        "warehouses": [
            {"id": str(w.id), "name": w.name, "kind": w.kind, "trade_direction_id": _s(w.trade_direction_id)}
            for w in mine
        ],
        "stock": stock,
        "refs": refs,
        "orders": [
            {
                "id": str(o.id),
                "number": o.number,
                "kind": o.kind,
                "status": o.status,
                "client_id": str(o.client_id),
                "warehouse_id": str(o.warehouse_id),
                "price_type_id": _s(o.price_type_id),
                "ordered_at": o.ordered_at.isoformat(),
                "ship_date": o.ship_date.isoformat() if o.ship_date else None,
                "total": _num(o.total),
                "comment": o.comment,
                "visit_id": _s(o.visit_id),
                "violations": o.violations,
                "lines": lines.get(o.id, []),
            }
            for o in orders
        ],
        "visits": [
            {
                "id": str(vid),
                "client_id": str(cid),
                "started_at": st.isoformat(),
                "ended_at": en.isoformat(),
                "reject_reason_id": _s(rr),
            }
            for vid, cid, st, en, rr in visits
        ],
        "payments": [
            {
                "id": str(p.id),
                "number": p.number,
                "client_id": str(p.client_id),
                "order_id": _s(p.order_id),
                "amount": _num(p.amount),
                "status": p.status,
                "paid_at": p.paid_at.isoformat(),
                "payment_method_id": _s(p.payment_method_id),
                "comment": p.comment,
            }
            for p in payments
        ],
    }


class HelloIn(BaseModel):
    device_id: str = Field(min_length=1, max_length=128)
    device: str | None = Field(None, max_length=128)
    app_version: str | None = Field(None, max_length=32)
    pending: int = Field(0, ge=0)


@router.post("/status", status_code=204)
async def status(body: HelloIn, request: Request, session: Session, user: CurrentUser):
    """Устройство сообщает о завершённой синхронизации (видно офису на странице «Мобильные приложения»)."""
    row = await session.get(MobileDevice, user.id)
    if row is None:
        row = MobileDevice(user_id=user.id, device_id=body.device_id)
        session.add(row)
    row.device_id, row.device, row.app_version, row.pending = (
        body.device_id,
        body.device,
        body.app_version,
        body.pending,
    )
    row.last_sync_at = ledger.now()
    row.ip = client_ip(request)
    await session.commit()


# ---------- офис: настройки и устройства ----------
class ConfigIn(BaseModel):
    employee_id: uuid.UUID | None = None
    config: dict


@router.get("/config")
async def get_config(session: Session, user: CurrentUser, employee_id: uuid.UUID | None = Query(None)):
    await check_perm(session, user, "team.app_config")
    own = await session.scalar(
        select(AppConfig.config).where(
            AppConfig.employee_id == employee_id if employee_id else AppConfig.employee_id.is_(None)
        )
    )
    return {"defaults": DEFAULT_CONFIG, "config": own or {}, "effective": await effective_config(session, employee_id)}


@router.put("/config")
async def put_config(body: ConfigIn, request: Request, session: Session, user: CurrentUser):
    await check_perm(session, user, "team.app_config")
    unknown = set(body.config) - set(DEFAULT_CONFIG)
    if unknown:
        raise AppError(400, "bad_section", f"Неизвестные разделы: {', '.join(sorted(unknown))}")
    row = await session.scalar(
        select(AppConfig).where(
            AppConfig.employee_id == body.employee_id if body.employee_id else AppConfig.employee_id.is_(None)
        )
    )
    before = row.config if row else None
    if row is None:
        row = AppConfig(employee_id=body.employee_id)
        session.add(row)
    row.config = body.config
    row.updated_by = user.id
    audit(
        session,
        user_id=user.id,
        entity="app_config",
        entity_id=str(body.employee_id or "global"),
        action="update",
        before=before,
        after=body.config,
        ip=client_ip(request),
    )
    await session.commit()
    return {
        "defaults": DEFAULT_CONFIG,
        "config": row.config,
        "effective": await effective_config(session, body.employee_id),
    }


@router.get("/devices")
async def devices(session: Session, user: CurrentUser):
    await check_perm(session, user, "team.app_config")
    rows = (
        await session.execute(
            select(MobileDevice, Employee.id, Employee.full_name)
            .outerjoin(Employee, Employee.user_id == MobileDevice.user_id)
            .order_by(MobileDevice.last_sync_at.desc())
        )
    ).all()
    return [
        {
            "user_id": str(d.user_id),
            "employee_id": _s(eid),
            "name": name,
            "device_id": d.device_id,
            "device": d.device,
            "app_version": d.app_version,
            "pending": d.pending,
            "last_sync_at": d.last_sync_at.isoformat(),
        }
        for d, eid, name in rows
    ]


# ---------- новый клиент из приложения ----------
class MobileClientIn(BaseModel):
    """Точка, найденная агентом в поле. Создаётся со статусом «Ждёт проверки» и закрепляется за агентом."""

    id: uuid.UUID = Field(description="UUID с устройства: повторная отправка не создаёт дубль")
    name: ReqStr = Field(min_length=1, max_length=255)
    territory_id: uuid.UUID
    category_id: uuid.UUID
    legal_name: Str = Field(None, max_length=255)
    contact_name: Str = Field(None, max_length=128)
    phone: Str = Field(None, max_length=32)
    address: Str = Field(None, max_length=255)
    landmark: Str = Field(None, max_length=255)
    inn: Str = Field(None, pattern=r"^\d{9}(\d{5})?$")
    lat: Decimal | None = Field(None, ge=-90, le=90)
    lng: Decimal | None = Field(None, ge=-180, le=180)
    type_id: uuid.UUID | None = None
    channel_id: uuid.UUID | None = None
    note: Str = Field(None, max_length=1000)
    weekdays: list[int] = Field(default_factory=list, max_length=7)

    @field_validator("weekdays")
    @classmethod
    def _days(cls, v: list[int]) -> list[int]:
        if any(d < 1 or d > 7 for d in v):
            raise ValueError("Дни недели: 1..7")
        return sorted(set(v))


@router.post("/clients", status_code=201)
async def create_client(body: MobileClientIn, request: Request, session: Session, user: CurrentUser):
    await check_perm(session, user, "clients.create")
    me = await _agent(session, user)
    cfg = await effective_config(session, me.id)
    if not cfg["client"].get("can_create", True):
        raise AppError(403, "client_create_disabled", "Добавление клиентов из приложения отключено")
    if (dup := await session.get(Client, body.id)) is not None:  # повторная отправка
        if dup.created_by != user.id:
            raise AppError(409, "id_taken", "Клиент с таким идентификатором уже существует")
        c = dup
    else:
        if cfg["client"].get("require_location") and (body.lat is None or body.lng is None):
            raise AppError(422, "location_required", "Нужны координаты точки")
        if cfg["client"].get("require_phone") and not body.phone:
            raise AppError(422, "phone_required", "Укажите телефон клиента")
        data = body.model_dump(exclude={"id", "weekdays"})
        data["code"] = None
        c = Client(id=body.id, status="pending", created_by=user.id, updated_by=user.id)
        await client_before(session, c, data, user)
        for k, v in data.items():
            setattr(c, k, v)
        session.add(c)
        await session.flush()
        session.add(ClientAssignment(client_id=c.id, slot=1, employee_id=me.id, weekdays=body.weekdays))
        audit(
            session,
            user_id=user.id,
            entity="client",
            entity_id=c.id,
            action="create",
            after={**body.model_dump(mode="json"), "source": "mobile"},
            ip=client_ip(request),
        )
        await session.commit()
        await session.refresh(c)
    days = (
        await session.scalar(
            select(ClientAssignment.weekdays).where(
                ClientAssignment.client_id == c.id, ClientAssignment.employee_id == me.id
            )
        )
    ) or []
    bal = (await ledger.balances(session, "client", [c.id])).get(c.id, {})
    return _client_json(c, sorted(days), bal)
