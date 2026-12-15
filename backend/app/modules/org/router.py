import uuid
from decimal import Decimal
from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import delete, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crud import check_perm, crud_router, snapshot
from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import bad_request, conflict
from app.core.schemas import ReqStr, Str
from app.core.security import generate_temp_password, hash_password
from app.modules.identity.models import User
from app.modules.identity.service import revoke_all
from app.modules.org.models import Company, Employee, employee_price_type
from app.modules.ref.models import MODELS
from app.modules.system.audit import audit

EmpKind = Literal["agent", "vanseller", "supervisor", "expeditor", "merchandiser", "cashier", "storekeeper"]
ROLE_OF_KIND = {
    "agent": "agent",
    "vanseller": "agent",
    "supervisor": "supervisor",
    "expeditor": "expeditor",
    "merchandiser": "merchandiser",
    "cashier": "cashier",
    "storekeeper": "storekeeper",
}


class EmployeeIn(BaseModel):
    kind: EmpKind
    full_name: ReqStr = Field(min_length=1, max_length=128)
    code: Str = Field(None, max_length=32)
    phone: Str = Field(None, max_length=32)
    supervisor_id: uuid.UUID | None = None
    trade_direction_id: uuid.UUID | None = None
    vehicle: Str = Field(None, max_length=64)
    debt_limit: Decimal = Field(Decimal(0), ge=0)
    is_active: bool = True
    price_type_ids: list[uuid.UUID] = []
    login: Str = Field(None, pattern=r"^[a-zA-Z0-9._-]{3,64}$", description="Создать учётную запись для входа")


class EmployeePatch(BaseModel):
    kind: EmpKind | None = None
    full_name: ReqStr | None = Field(None, min_length=1, max_length=128)
    code: Str = Field(None, max_length=32)
    phone: Str = Field(None, max_length=32)
    supervisor_id: uuid.UUID | None = None
    trade_direction_id: uuid.UUID | None = None
    vehicle: Str = Field(None, max_length=64)
    debt_limit: Decimal | None = Field(None, ge=0)
    is_active: bool | None = None
    price_type_ids: list[uuid.UUID] | None = None
    login: Str = Field(None, pattern=r"^[a-zA-Z0-9._-]{3,64}$")


class EmployeeOut(BaseModel):
    id: uuid.UUID
    kind: str
    full_name: str
    code: str | None
    phone: str | None
    supervisor_id: uuid.UUID | None
    trade_direction_id: uuid.UUID | None
    vehicle: str | None
    debt_limit: Decimal
    is_active: bool
    price_type_ids: list[uuid.UUID]
    user_id: uuid.UUID | None
    login: str | None
    temp_password: str | None = Field(None, description="Только при создании учётной записи; показывается один раз")


async def employees_out(session: AsyncSession, rows) -> list[EmployeeOut]:
    ids = [r.id for r in rows]
    pts: dict[uuid.UUID, list[uuid.UUID]] = {}
    for eid, pid in (
        await session.execute(
            select(employee_price_type.c.employee_id, employee_price_type.c.price_type_id).where(
                employee_price_type.c.employee_id.in_(ids)
            )
        )
    ).all():
        pts.setdefault(eid, []).append(pid)
    user_ids = [r.user_id for r in rows if r.user_id]
    logins = (
        dict((await session.execute(select(User.id, User.login).where(User.id.in_(user_ids)))).all())
        if user_ids
        else {}
    )
    return [
        EmployeeOut(
            id=r.id,
            kind=r.kind,
            full_name=r.full_name,
            code=r.code,
            phone=r.phone,
            supervisor_id=r.supervisor_id,
            trade_direction_id=r.trade_direction_id,
            vehicle=r.vehicle,
            debt_limit=r.debt_limit,
            is_active=r.is_active,
            price_type_ids=sorted(pts.get(r.id, []), key=str),
            user_id=r.user_id,
            login=logins.get(r.user_id),
            temp_password=getattr(r, "_temp_password", None),
        )
        for r in rows
    ]


async def employee_before(session: AsyncSession, row: Employee, data: dict, user: User) -> None:
    sup = data.get("supervisor_id")
    if sup:
        if row.id and sup == row.id:
            raise bad_request("self_supervisor", "Сотрудник не может быть своим супервайзером")
        s = await session.get(Employee, sup)
        if s is None or s.kind != "supervisor":
            raise bad_request("bad_supervisor", "Супервайзер не найден")


async def employee_after(session: AsyncSession, row: Employee, data: dict, user: User) -> None:
    if data.get("price_type_ids") is not None:
        pts = data["price_type_ids"]
        found = set(
            (await session.scalars(select(MODELS["price_type"].id).where(MODELS["price_type"].id.in_(pts)))).all()
        )
        if missing := set(pts) - found:
            raise bad_request("unknown_price_type", f"Типы цен не найдены: {len(missing)}")
        await session.execute(delete(employee_price_type).where(employee_price_type.c.employee_id == row.id))
        if pts:
            await session.execute(
                insert(employee_price_type), [{"employee_id": row.id, "price_type_id": p} for p in set(pts)]
            )
    login = data.get("login")
    if login and row.user_id is None:
        from sqlalchemy import func

        if await session.scalar(select(User.id).where(func.lower(User.login) == login.lower())):
            raise conflict("login_taken", "Такой логин уже есть")
        temp = generate_temp_password()
        u = User(
            login=login,
            full_name=row.full_name,
            phone=row.phone,
            role_code=ROLE_OF_KIND[row.kind],
            password_hash=hash_password(temp),
            must_change_password=True,
            is_active=row.is_active,
            created_by=user.id,
        )
        session.add(u)
        await session.flush()
        row.user_id = u.id
        row._temp_password = temp  # type: ignore[attr-defined]
    elif row.user_id:
        u = await session.get(User, row.user_id)
        if u:
            u.full_name = row.full_name
            u.phone = row.phone
            if "kind" in data:
                u.role_code = ROLE_OF_KIND[row.kind] if u.role_code != "admin" else u.role_code
            if data.get("is_active") is False and u.is_active:
                u.is_active = False
                await revoke_all(session, u.id)
            elif data.get("is_active") is True:
                u.is_active = True


employees = crud_router(
    prefix="/employees",
    tag="employees",
    model=Employee,
    entity="employee",
    title="Сотрудник",
    schema_in=EmployeeIn,
    schema_patch=EmployeePatch,
    schema_out=EmployeeOut,
    read_perm=None,
    write_perm="team.agents",
    search=("full_name", "code", "phone"),
    filters=("kind", "supervisor_id", "trade_direction_id"),
    order_by=[Employee.full_name],
    unique_messages={"uq_employee_code": "Сотрудник с таким кодом уже есть"},
    before_save=employee_before,
    after_save=employee_after,
    to_out=employees_out,
    allow_delete=False,
)

# ---------- профиль компании ----------
company = APIRouter(prefix="/company", tags=["company"])


class CompanyIn(BaseModel):
    name: ReqStr = Field(min_length=1, max_length=160)
    legal_name: Str = Field(None, max_length=255)
    region: Str = Field(None, max_length=128)
    phone: Str = Field(None, max_length=32)
    support_phone: Str = Field(None, max_length=32)
    email: EmailStr | None = None
    address: Str = Field(None, max_length=255)
    director: Str = Field(None, max_length=128)
    bank: Str = Field(None, max_length=500)
    vat_rate: Decimal = Field(Decimal(12), ge=0, le=100)
    settings: dict[str, Any] = {}


class CompanyOut(CompanyIn):
    email: str | None = None


async def _company(session: AsyncSession) -> Company | None:
    return await session.scalar(select(Company).limit(1))


@company.get("", response_model=CompanyOut | None)
async def get_company(session: Session, _: CurrentUser):
    c = await _company(session)
    return CompanyOut.model_validate(c, from_attributes=True) if c else None


@company.put("", response_model=CompanyOut)
async def put_company(body: CompanyIn, request: Request, session: Session, user: CurrentUser):
    await check_perm(session, user, "settings.dictionaries")
    c = await _company(session)
    fields = list(CompanyIn.model_fields)
    before = snapshot(c, fields) if c else None
    if c is None:
        c = Company(created_by=user.id)
        session.add(c)
    for k, v in body.model_dump().items():
        setattr(c, k, v)
    c.updated_by = user.id
    await session.flush()
    audit(
        session,
        user_id=user.id,
        entity="company",
        entity_id=c.id,
        action="update",
        before=before,
        after=snapshot(c, fields),
        ip=client_ip(request),
    )
    await session.commit()
    return CompanyOut.model_validate(c, from_attributes=True)
