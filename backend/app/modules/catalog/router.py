import uuid
from datetime import UTC, datetime
from decimal import Decimal

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, insert, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crud import check_perm, crud_router
from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import bad_request, conflict, not_found
from app.core.schemas import ReqStr, Str
from app.modules.catalog.models import Price, PriceList, Product, ProductBarcode
from app.modules.identity.models import User
from app.modules.ref.models import MODELS
from app.modules.system.audit import audit


def _check_barcodes(v: list[str] | None) -> list[str] | None:
    if v is None:
        return None
    out = sorted({b.strip() for b in v if b and b.strip()})
    for b in out:
        if not b.isdigit() or not 6 <= len(b) <= 20:
            raise ValueError(f"Неверный штрихкод: {b}")
    return out


class ProductIn(BaseModel):
    name: ReqStr = Field(min_length=1, max_length=255)
    code: Str = Field(None, max_length=32, description="Пусто — присвоится автоматически")
    sku: Str = Field(None, max_length=64)
    name_uz: Str = Field(None, max_length=255)
    category_id: uuid.UUID
    trade_direction_id: uuid.UUID | None = None
    unit_id: uuid.UUID | None = None
    brand_id: uuid.UUID | None = None
    group_id: uuid.UUID | None = None
    manufacturer_id: uuid.UUID | None = None
    volume: Decimal | None = Field(None, ge=0)
    weight_kg: Decimal | None = Field(None, ge=0)
    pcs_in_block: int = Field(1, ge=1, le=100000)
    blocks_in_box: int = Field(1, ge=1, le=100000)
    shelf_life_days: int | None = Field(None, ge=0)
    sell_by_block: bool = False
    is_mml: bool = False
    is_power_sku: bool = False
    ikpu_code: Str = Field(None, pattern=r"^\d{17}$")
    sort: int = 0
    is_active: bool = True
    barcodes: list[str] = []

    _bc = field_validator("barcodes")(_check_barcodes)


class ProductPatch(BaseModel):
    name: ReqStr | None = Field(None, min_length=1, max_length=255)
    code: Str = Field(None, max_length=32)
    sku: Str = Field(None, max_length=64)
    name_uz: Str = Field(None, max_length=255)
    category_id: uuid.UUID | None = None
    trade_direction_id: uuid.UUID | None = None
    unit_id: uuid.UUID | None = None
    brand_id: uuid.UUID | None = None
    group_id: uuid.UUID | None = None
    manufacturer_id: uuid.UUID | None = None
    volume: Decimal | None = Field(None, ge=0)
    weight_kg: Decimal | None = Field(None, ge=0)
    pcs_in_block: int | None = Field(None, ge=1, le=100000)
    blocks_in_box: int | None = Field(None, ge=1, le=100000)
    shelf_life_days: int | None = Field(None, ge=0)
    sell_by_block: bool | None = None
    is_mml: bool | None = None
    is_power_sku: bool | None = None
    ikpu_code: Str = Field(None, pattern=r"^\d{17}$")
    sort: int | None = None
    is_active: bool | None = None
    barcodes: list[str] | None = None

    _bc = field_validator("barcodes")(_check_barcodes)


class ProductOut(BaseModel):
    id: uuid.UUID
    code: str
    sku: str | None
    name: str
    name_uz: str | None
    category_id: uuid.UUID
    trade_direction_id: uuid.UUID | None
    unit_id: uuid.UUID | None
    brand_id: uuid.UUID | None
    group_id: uuid.UUID | None
    manufacturer_id: uuid.UUID | None
    volume: Decimal | None
    weight_kg: Decimal | None
    pcs_in_block: int
    blocks_in_box: int
    shelf_life_days: int | None
    sell_by_block: bool
    is_mml: bool
    is_power_sku: bool
    ikpu_code: str | None
    sort: int
    is_active: bool
    barcodes: list[str]
    prices: dict[str, Decimal] = Field(description="Текущие цены: id типа цены → цена")
    created_at: datetime


async def current_prices(
    session: AsyncSession, product_ids: list[uuid.UUID] | None = None, at: datetime | None = None
) -> dict[uuid.UUID, dict[str, Decimal]]:
    """Цена на дату: по каждому типу цены и товару — из последнего прайс-листа с effective_from ≤ даты."""
    at = at or datetime.now(UTC)
    q = (
        select(PriceList.price_type_id, Price.product_id, Price.price)
        .join(Price, Price.price_list_id == PriceList.id)
        .where(PriceList.effective_from <= at)
        .distinct(PriceList.price_type_id, Price.product_id)
        .order_by(
            PriceList.price_type_id, Price.product_id, PriceList.effective_from.desc(), PriceList.created_at.desc()
        )
    )
    if product_ids is not None:
        q = q.where(Price.product_id.in_(product_ids))
    out: dict[uuid.UUID, dict[str, Decimal]] = {}
    for pt, pid, price in (await session.execute(q)).all():
        out.setdefault(pid, {})[str(pt)] = price
    return out


async def products_out(session: AsyncSession, rows) -> list[ProductOut]:
    ids = [r.id for r in rows]
    bcs: dict[uuid.UUID, list[str]] = {}
    for pid, bc in (
        await session.execute(
            select(ProductBarcode.product_id, ProductBarcode.barcode).where(ProductBarcode.product_id.in_(ids))
        )
    ).all():
        bcs.setdefault(pid, []).append(bc)
    prices = await current_prices(session, ids)
    return [
        ProductOut.model_validate(
            {
                **{c: getattr(r, c) for c in ProductOut.model_fields if hasattr(r, c)},
                "barcodes": sorted(bcs.get(r.id, [])),
                "prices": prices.get(r.id, {}),
            }
        )
        for r in rows
    ]


REF_FIELDS = {
    "category_id": "product_category",
    "trade_direction_id": "trade_direction",
    "unit_id": "unit",
    "brand_id": "brand",
    "group_id": "product_group",
    "manufacturer_id": "manufacturer",
}


async def product_before(session: AsyncSession, row: Product, data: dict, user: User) -> None:
    for f, table in REF_FIELDS.items():
        if data.get(f) and await session.get(MODELS[table], data[f]) is None:
            raise bad_request("bad_reference", f"Не найдено: {f}")
    if "code" in data and not data["code"]:
        if row.code:
            data.pop("code")  # код не стирается
        else:
            while True:  # код мог быть задан вручную или пришёл из импорта — занятые пропускаем
                n = await session.scalar(text("SELECT nextval('catalog.product_code_seq')"))
                if not await session.scalar(select(Product.id).where(Product.code == f"{n:05d}")):
                    break
            data["code"] = f"{n:05d}"


async def product_after(session: AsyncSession, row: Product, data: dict, user: User) -> None:
    if data.get("barcodes") is None:
        return
    taken = (
        await session.execute(
            select(ProductBarcode.barcode, ProductBarcode.product_id).where(
                ProductBarcode.barcode.in_(data["barcodes"]), ProductBarcode.product_id != row.id
            )
        )
    ).all()
    if taken:
        raise conflict("barcode_taken", f"Штрихкод {taken[0][0]} уже у другого товара")
    await session.execute(delete(ProductBarcode).where(ProductBarcode.product_id == row.id))
    if data["barcodes"]:
        await session.execute(insert(ProductBarcode), [{"barcode": b, "product_id": row.id} for b in data["barcodes"]])


def _product_filter(request: Request, stmt):
    bc = request.query_params.get("barcode")
    if bc:
        stmt = stmt.where(Product.id.in_(select(ProductBarcode.product_id).where(ProductBarcode.barcode == bc.strip())))
    return stmt


products = crud_router(
    prefix="/products",
    tag="products",
    model=Product,
    entity="product",
    title="Товар",
    schema_in=ProductIn,
    schema_patch=ProductPatch,
    schema_out=ProductOut,
    read_perm=None,
    write_perm="settings.products",
    search=("name", "code", "sku"),
    filters=("category_id", "brand_id", "trade_direction_id", "group_id"),
    order_by=[Product.sort, func.lower(Product.name)],
    unique_messages={
        "uq_product_code": "Товар с таким кодом уже есть",
        "uq_product_sku": "Товар с таким артикулом уже есть",
    },
    before_save=product_before,
    after_save=product_after,
    to_out=products_out,
    extra_filter=_product_filter,
)

# ---------- цены ----------
prices = APIRouter(tags=["prices"])


class PriceItem(BaseModel):
    product_id: uuid.UUID
    price: Decimal = Field(ge=0, max_digits=18, decimal_places=2)


class PriceListIn(BaseModel):
    price_type_id: uuid.UUID
    effective_from: datetime | None = Field(None, description="Пусто — сейчас")
    comment: Str = Field(None, max_length=255)
    items: list[PriceItem] = Field(min_length=1, max_length=20000)


class PriceListOut(BaseModel):
    id: uuid.UUID
    price_type_id: uuid.UUID
    effective_from: datetime
    comment: str | None
    created_at: datetime
    created_by_name: str | None
    items_count: int


class CurrentPrice(BaseModel):
    product_id: uuid.UUID
    price: Decimal


@prices.get("/prices/current", response_model=list[CurrentPrice])
async def get_current(session: Session, _: CurrentUser, price_type_id: uuid.UUID, at: datetime | None = None):
    data = await current_prices(session, None, at)
    key = str(price_type_id)
    return [CurrentPrice(product_id=pid, price=p[key]) for pid, p in data.items() if key in p]


@prices.get("/price-lists", response_model=list[PriceListOut])
async def list_price_lists(
    session: Session, user: CurrentUser, price_type_id: uuid.UUID | None = None, limit: int = Query(100, le=1000)
):
    await check_perm(session, user, "settings.products")
    cnt = select(Price.price_list_id, func.count().label("n")).group_by(Price.price_list_id).subquery()
    q = (
        select(PriceList, User.full_name, cnt.c.n)
        .join(cnt, cnt.c.price_list_id == PriceList.id)
        .outerjoin(User, User.id == PriceList.created_by)
        .order_by(PriceList.effective_from.desc(), PriceList.created_at.desc())
        .limit(limit)
    )
    if price_type_id:
        q = q.where(PriceList.price_type_id == price_type_id)
    return [
        PriceListOut(
            id=pl.id,
            price_type_id=pl.price_type_id,
            effective_from=pl.effective_from,
            comment=pl.comment,
            created_at=pl.created_at,
            created_by_name=name,
            items_count=n,
        )
        for pl, name, n in (await session.execute(q)).all()
    ]


@prices.post("/price-lists", response_model=PriceListOut, status_code=201)
async def create_price_list(body: PriceListIn, request: Request, session: Session, user: CurrentUser):
    await check_perm(session, user, "settings.products")
    if await session.get(MODELS["price_type"], body.price_type_id) is None:
        raise not_found("Тип цены")
    ids = [i.product_id for i in body.items]
    if len(set(ids)) != len(ids):
        raise bad_request("duplicate_product", "Товар указан в прайс-листе дважды")
    found = set((await session.scalars(select(Product.id).where(Product.id.in_(ids)))).all())
    if missing := set(ids) - found:
        raise bad_request("unknown_product", f"Товары не найдены: {len(missing)}")
    pl = PriceList(
        price_type_id=body.price_type_id,
        effective_from=body.effective_from or datetime.now(UTC),
        comment=body.comment,
        created_by=user.id,
    )
    session.add(pl)
    await session.flush()
    await session.execute(
        insert(Price), [{"price_list_id": pl.id, "product_id": i.product_id, "price": i.price} for i in body.items]
    )
    audit(
        session,
        user_id=user.id,
        entity="price_list",
        entity_id=pl.id,
        action="create",
        after={"price_type_id": body.price_type_id, "effective_from": pl.effective_from, "items": len(body.items)},
        ip=client_ip(request),
    )
    await session.commit()
    await session.refresh(pl)
    return PriceListOut(
        id=pl.id,
        price_type_id=pl.price_type_id,
        effective_from=pl.effective_from,
        comment=pl.comment,
        created_at=pl.created_at,
        created_by_name=user.full_name,
        items_count=len(body.items),
    )
