import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from fastapi import Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, insert, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crud import crud_router
from app.core.errors import bad_request
from app.core.schemas import ReqStr, Str
from app.modules.crm.models import Client, ClientAssignment, ClientTag
from app.modules.finance import ledger
from app.modules.identity.models import User
from app.modules.org.models import Employee
from app.modules.ref.models import MODELS


class Assignment(BaseModel):
    slot: int = Field(ge=1, le=3)
    employee_id: uuid.UUID
    weekdays: list[int] = Field(default_factory=list, description="1=Пн … 7=Вс")
    week_period: int = Field(1, ge=1, le=4, description="1 — каждую неделю, 2 — раз в 2 недели, 4 — раз в 4 недели")

    @field_validator("weekdays")
    @classmethod
    def _days(cls, v: list[int]) -> list[int]:
        if any(d < 1 or d > 7 for d in v):
            raise ValueError("Дни недели: 1..7")
        return sorted(set(v))


Status = Literal["pending", "active"]


class _ClientBase(BaseModel):
    legal_name: Str = Field(None, max_length=255)
    contact_name: Str = Field(None, max_length=128)
    phone: Str = Field(None, max_length=32)
    address: Str = Field(None, max_length=255)
    landmark: Str = Field(None, max_length=255)
    lat: Decimal | None = Field(None, ge=-90, le=90)
    lng: Decimal | None = Field(None, ge=-180, le=180)
    type_id: uuid.UUID | None = None
    channel_id: uuid.UUID | None = None
    class_id: uuid.UUID | None = None
    price_type_id: uuid.UUID | None = None
    expeditor_id: uuid.UUID | None = None
    inn: Str = Field(None, pattern=r"^\d{9}(\d{5})?$")
    contract_no: Str = Field(None, max_length=64)
    credit_limit: Decimal = Field(Decimal(0), ge=0)
    credit_days: int = Field(0, ge=0, le=365)
    note: Str = Field(None, max_length=1000)


class ClientIn(_ClientBase):
    name: ReqStr = Field(min_length=1, max_length=255)
    code: Str = Field(None, max_length=32, description="Пусто — присвоится автоматически")
    territory_id: uuid.UUID
    category_id: uuid.UUID
    status: Status = "active"
    is_active: bool = True
    assignments: list[Assignment] = []
    tag_ids: list[uuid.UUID] = []


class ClientPatch(BaseModel):
    name: ReqStr | None = Field(None, min_length=1, max_length=255)
    code: Str = Field(None, max_length=32)
    territory_id: uuid.UUID | None = None
    category_id: uuid.UUID | None = None
    legal_name: Str = Field(None, max_length=255)
    contact_name: Str = Field(None, max_length=128)
    phone: Str = Field(None, max_length=32)
    address: Str = Field(None, max_length=255)
    landmark: Str = Field(None, max_length=255)
    lat: Decimal | None = Field(None, ge=-90, le=90)
    lng: Decimal | None = Field(None, ge=-180, le=180)
    type_id: uuid.UUID | None = None
    channel_id: uuid.UUID | None = None
    class_id: uuid.UUID | None = None
    price_type_id: uuid.UUID | None = None
    expeditor_id: uuid.UUID | None = None
    inn: Str = Field(None, pattern=r"^\d{9}(\d{5})?$")
    contract_no: Str = Field(None, max_length=64)
    credit_limit: Decimal | None = Field(None, ge=0)
    credit_days: int | None = Field(None, ge=0, le=365)
    note: Str = Field(None, max_length=1000)
    status: Status | None = None
    is_active: bool | None = None
    assignments: list[Assignment] | None = None
    tag_ids: list[uuid.UUID] | None = None


class ClientOut(_ClientBase):
    id: uuid.UUID
    code: str
    name: str
    territory_id: uuid.UUID
    category_id: uuid.UUID
    status: str
    is_active: bool
    assignments: list[Assignment]
    tag_ids: list[uuid.UUID]
    balance: Decimal = Field(Decimal(0), description="Баланс по журналу долгов (все направления); минус — долг")
    created_at: datetime | None = None


async def clients_out(session: AsyncSession, rows) -> list[ClientOut]:
    ids = [r.id for r in rows]
    asg: dict[uuid.UUID, list[Assignment]] = {}
    for a in (
        await session.scalars(
            select(ClientAssignment).where(ClientAssignment.client_id.in_(ids)).order_by(ClientAssignment.slot)
        )
    ).all():
        asg.setdefault(a.client_id, []).append(
            Assignment(
                slot=a.slot, employee_id=a.employee_id, weekdays=list(a.weekdays or []), week_period=a.week_period
            )
        )
    bal = await ledger.balance_totals(session, "client", ids)
    tags: dict[uuid.UUID, list[uuid.UUID]] = {}
    for cid, tid in (
        await session.execute(select(ClientTag.client_id, ClientTag.tag_id).where(ClientTag.client_id.in_(ids)))
    ).all():
        tags.setdefault(cid, []).append(tid)
    return [
        ClientOut.model_validate(
            {
                **{
                    c: getattr(r, c)
                    for c in ClientOut.model_fields
                    if hasattr(r, c) and c not in ("assignments", "tag_ids", "balance")
                },
                "assignments": asg.get(r.id, []),
                "tag_ids": tags.get(r.id, []),
                "balance": bal.get(r.id, Decimal(0)),
            }
        )
        for r in rows
    ]


REF_FIELDS = {
    "territory_id": "territory",
    "category_id": "client_category",
    "type_id": "client_type",
    "channel_id": "channel",
    "class_id": "client_class",
    "price_type_id": "price_type",
}


async def client_before(session: AsyncSession, row: Client, data: dict, user: User) -> None:
    for f, table in REF_FIELDS.items():
        if data.get(f) and await session.get(MODELS[table], data[f]) is None:
            raise bad_request("bad_reference", f"Не найдено: {f}")
    if data.get("expeditor_id"):
        e = await session.get(Employee, data["expeditor_id"])
        if e is None or e.kind != "expeditor":
            raise bad_request("bad_expeditor", "Экспедитор не найден")
    if "code" in data and not data["code"]:
        if row.code:
            data.pop("code")
        else:
            n = await session.scalar(text("SELECT nextval('crm.client_code_seq')"))
            data["code"] = f"C-{n:05d}"


async def client_after(session: AsyncSession, row: Client, data: dict, user: User) -> None:
    if data.get("assignments") is not None:
        items = data["assignments"]
        if len({a["slot"] for a in items}) != len(items):
            raise bad_request("duplicate_slot", "Слот агента указан дважды")
        emp_ids = {a["employee_id"] for a in items}
        kinds = dict((await session.execute(select(Employee.id, Employee.kind).where(Employee.id.in_(emp_ids)))).all())
        if any(kinds.get(e) not in ("agent", "vanseller", "merchandiser") for e in emp_ids):
            raise bad_request("bad_agent", "Закрепить можно только агента, ван-селлера или мерчендайзера")
        await session.execute(delete(ClientAssignment).where(ClientAssignment.client_id == row.id))
        if items:
            await session.execute(insert(ClientAssignment), [{"client_id": row.id, **a} for a in items])
    if data.get("tag_ids") is not None:
        tag = MODELS["tag"]
        found = set((await session.scalars(select(tag.id).where(tag.id.in_(data["tag_ids"])))).all())
        if set(data["tag_ids"]) - found:
            raise bad_request("unknown_tag", "Тег не найден")
        await session.execute(delete(ClientTag).where(ClientTag.client_id == row.id))
        if data["tag_ids"]:
            await session.execute(insert(ClientTag), [{"client_id": row.id, "tag_id": t} for t in set(data["tag_ids"])])


def _client_filter(request: Request, stmt):
    agents = request.query_params.getlist("employee_id")
    if agents:
        try:
            ids = [uuid.UUID(a) for a in agents]
        except ValueError:
            raise bad_request("bad_filter", "Неверный employee_id") from None
        stmt = stmt.where(
            Client.id.in_(select(ClientAssignment.client_id).where(ClientAssignment.employee_id.in_(ids)))
        )
    day = request.query_params.get("weekday")
    if day and day.isdigit():
        stmt = stmt.where(
            Client.id.in_(select(ClientAssignment.client_id).where(ClientAssignment.weekdays.any(int(day))))
        )
    return stmt


clients = crud_router(
    prefix="/clients",
    tag="clients",
    model=Client,
    entity="client",
    title="Клиент",
    schema_in=ClientIn,
    schema_patch=ClientPatch,
    schema_out=ClientOut,
    read_perm="clients.view",
    write_perm="clients.edit",
    create_perm="clients.create",
    search=("name", "code", "legal_name", "phone", "inn", "address"),
    filters=("territory_id", "category_id", "type_id", "channel_id", "status", "expeditor_id"),
    order_by=[func.lower(Client.name)],
    unique_messages={"uq_client_code": "Клиент с таким кодом уже есть"},
    before_save=client_before,
    after_save=client_after,
    to_out=clients_out,
    extra_filter=_client_filter,
    allow_delete=False,
    max_limit=10000,
)
