import uuid
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crud import crud_router
from app.core.schemas import ReqStr, Str
from app.modules.inventory.models import Supplier, Warehouse

Kind = Literal["main", "van", "defect"]


class WarehouseIn(BaseModel):
    name: ReqStr = Field(min_length=1, max_length=160)
    code: Str = Field(None, max_length=32)
    kind: Kind = "main"
    trade_direction_id: uuid.UUID | None = None
    storekeeper_id: uuid.UUID | None = None
    van_employee_id: uuid.UUID | None = None
    is_active: bool = True


class WarehousePatch(BaseModel):
    name: ReqStr | None = Field(None, min_length=1, max_length=160)
    code: Str = Field(None, max_length=32)
    kind: Kind | None = None
    trade_direction_id: uuid.UUID | None = None
    storekeeper_id: uuid.UUID | None = None
    van_employee_id: uuid.UUID | None = None
    is_active: bool | None = None


class WarehouseOut(WarehouseIn):
    id: uuid.UUID


class SupplierIn(BaseModel):
    name: ReqStr = Field(min_length=1, max_length=160)
    code: Str = Field(None, max_length=32)
    inn: Str = Field(None, pattern=r"^\d{9}(\d{5})?$")
    phone: Str = Field(None, max_length=32)
    address: Str = Field(None, max_length=255)
    bank: Str = Field(None, max_length=500)
    is_active: bool = True


class SupplierPatch(BaseModel):
    name: ReqStr | None = Field(None, min_length=1, max_length=160)
    code: Str = Field(None, max_length=32)
    inn: Str = Field(None, pattern=r"^\d{9}(\d{5})?$")
    phone: Str = Field(None, max_length=32)
    address: Str = Field(None, max_length=255)
    bank: Str = Field(None, max_length=500)
    is_active: bool | None = None


class SupplierOut(SupplierIn):
    id: uuid.UUID
    balance: Decimal = Field(Decimal(0), description="Минус — наш долг поставщику")


async def _suppliers_out(session: AsyncSession, rows) -> list[SupplierOut]:
    from app.modules.finance import ledger

    bal = await ledger.balance_totals(session, "supplier", [r.id for r in rows])
    return [
        SupplierOut(**{f: getattr(r, f) for f in SupplierIn.model_fields}, id=r.id, balance=bal.get(r.id, Decimal(0)))
        for r in rows
    ]


warehouses = crud_router(
    prefix="/warehouses",
    tag="warehouses",
    model=Warehouse,
    entity="warehouse",
    title="Склад",
    schema_in=WarehouseIn,
    schema_patch=WarehousePatch,
    schema_out=WarehouseOut,
    read_perm=None,
    write_perm="settings.dictionaries",
    filters=("kind", "trade_direction_id"),
    unique_messages={
        "uq_warehouse_name": "Склад с таким названием уже есть",
        "uq_warehouse_code": "Склад с таким кодом уже есть",
    },
)
suppliers = crud_router(
    prefix="/suppliers",
    tag="suppliers",
    model=Supplier,
    entity="supplier",
    title="Поставщик",
    schema_in=SupplierIn,
    schema_patch=SupplierPatch,
    schema_out=SupplierOut,
    read_perm=None,
    write_perm="finance.suppliers",
    search=("name", "inn", "phone"),
    unique_messages={
        "uq_supplier_name": "Поставщик с таким названием уже есть",
        "uq_supplier_code": "Поставщик с таким кодом уже есть",
    },
    to_out=_suppliers_out,
)
