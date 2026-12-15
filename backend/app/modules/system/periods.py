"""Закрытие периодов: проверка дат документов и API настройки."""

from datetime import date, datetime
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crud import check_perm
from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import AppError, bad_request
from app.modules.identity.models import Role, User
from app.modules.system.audit import audit
from app.modules.system.models import PeriodClose

TZ = ZoneInfo("Asia/Tashkent")

AREAS: dict[str, str] = {
    "sales": "Продажа — заказ, обмен, возврат",
    "cash": "Касса — оплаты, расходы, приходы, перемещения, начальные сальдо",
    "stock_purchase": "Склад — поступление",
    "stock_transfer": "Склад — перемещение",
    "stock_adjustment": "Склад — корректировка",
    "stock_writeoff": "Склад — списание",
    "stock_supplier_return": "Склад — возврат поставщику",
}


def local_day(v: datetime | date) -> date:
    if isinstance(v, datetime):
        return (v if v.tzinfo else v.replace(tzinfo=TZ)).astimezone(TZ).date()
    return v


async def ensure_open(session: AsyncSession, user: User, area: str, *moments: datetime | date | None) -> None:
    """409 period_closed, если хоть одна дата попадает в закрытый период раздела (и роль не освобождена)."""
    row = await session.get(PeriodClose, area)
    if row is None or row.closed_through is None or user.role_code in (row.exempt_roles or []):
        return
    for m in moments:
        if m is not None and local_day(m) <= row.closed_through:
            raise AppError(
                409,
                "period_closed",
                f"Период закрыт по {row.closed_through:%d.%m.%Y} ({AREAS[area]}): "
                f"документ от {local_day(m):%d.%m.%Y} нельзя создавать, менять или отменять",
            )


# ---------- API ----------
router = APIRouter(prefix="/period-closing", tags=["system"])


class AreaItem(BaseModel):
    area: str
    title: str = ""
    closed_through: date | None = None
    exempt_roles: list[str] = Field(default_factory=list, max_length=20)
    updated_at: datetime | None = None


class ClosingIn(BaseModel):
    items: list[AreaItem] = Field(max_length=len(AREAS))


async def _all(session: AsyncSession) -> list[AreaItem]:
    rows = {r.area: r for r in (await session.scalars(select(PeriodClose))).all()}
    return [
        AreaItem(
            area=a,
            title=t,
            closed_through=rows[a].closed_through if a in rows else None,
            exempt_roles=rows[a].exempt_roles if a in rows else [],
            updated_at=rows[a].updated_at if a in rows else None,
        )
        for a, t in AREAS.items()
    ]


@router.get("", response_model=list[AreaItem])
async def get_closing(session: Session, _: CurrentUser):
    """Читают все: формы показывают предупреждение до сохранения."""
    return await _all(session)


@router.put("", response_model=list[AreaItem])
async def set_closing(body: ClosingIn, request: Request, session: Session, user: CurrentUser):
    await check_perm(session, user, "settings.closing")
    roles = set((await session.scalars(select(Role.code))).all())
    before = {
        i.area: i.model_dump(mode="json", include={"closed_through", "exempt_roles"}) for i in await _all(session)
    }
    for it in body.items:
        if it.area not in AREAS:
            raise bad_request("bad_area", f"Неизвестный раздел: {it.area}")
        if bad := [r for r in it.exempt_roles if r not in roles]:
            raise bad_request("bad_role", f"Неизвестная роль: {', '.join(bad)}")
        row = await session.get(PeriodClose, it.area) or PeriodClose(area=it.area)
        row.closed_through = it.closed_through
        row.exempt_roles = sorted(set(it.exempt_roles))
        row.updated_by = user.id
        session.add(row)
    await session.flush()
    after = {i.area: i.model_dump(mode="json", include={"closed_through", "exempt_roles"}) for i in await _all(session)}
    audit(
        session,
        user_id=user.id,
        entity="period_close",
        entity_id=None,
        action="update",
        before=before,
        after=after,
        ip=client_ip(request),
    )
    await session.commit()
    return await _all(session)
