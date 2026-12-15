"""Визиты и фотоотчёты: приём с телефона агента и просмотр в офисе."""

import hashlib
import hmac
import math
import time
import uuid
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi import APIRouter, File, Form, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.crud import check_perm
from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import AppError, bad_request, not_found
from app.core.schemas import Str
from app.modules.crm.models import Client, ClientAssignment
from app.modules.field.models import Photo, Visit
from app.modules.identity.models import User
from app.modules.org.models import Employee
from app.modules.ref.models import MODELS
from app.modules.sales.models import SalesOrder
from app.modules.sync.router import effective_config
from app.modules.system.audit import audit

router = APIRouter(prefix="/field", tags=["field"])
TZ = ZoneInfo("Asia/Tashkent")
FIELD_ROLES = ("agent", "vanseller", "merchandiser")
IMAGE_TYPES = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic"}
URL_TTL = 3600


# ---------- общее ----------
async def _me(session: AsyncSession, user: User) -> Employee:
    """Сотрудник-агент текущего пользователя (визиты и фото создаёт только он)."""
    emp = await session.scalar(select(Employee).where(Employee.user_id == user.id))
    if emp is None or emp.kind not in FIELD_ROLES or not emp.is_active:
        raise AppError(403, "not_agent", "Визиты и фото отправляет только агент из приложения")
    return emp


async def _scope(session: AsyncSession, user: User) -> uuid.UUID | None:
    """Агент видит только свои визиты и фото; остальные роли — все (по правам)."""
    if user.role_code != "agent":
        return None
    emp = await session.scalar(select(Employee.id).where(Employee.user_id == user.id))
    return emp or uuid.UUID(int=0)


def distance_m(lat1: float, lng1: float, lat2: float, lng2: float) -> int:
    r = 6_371_000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.asin(math.sqrt(a)))


def _num(v: Decimal | None) -> float | None:
    return None if v is None else float(v)


def _sign(pid: uuid.UUID, exp: int) -> str:
    key = get_settings().jwt_secret.encode()
    return hmac.new(key, f"photo:{pid}:{exp}".encode(), hashlib.sha256).hexdigest()[:32]


def photo_url(pid: uuid.UUID) -> str:
    """Ссылка на файл для <img>: подписана и живёт час (браузер не передаёт токен в src)."""
    exp = int(time.time()) + URL_TTL
    return f"/api/field/photos/{pid}/file?exp={exp}&sig={_sign(pid, exp)}"


async def _check_ref(session: AsyncSession, kind: str, rid: uuid.UUID | None, label: str) -> None:
    if rid is not None and await session.get(MODELS[kind], rid) is None:
        raise bad_request("bad_ref", f"{label}: не найдено в справочнике")


# ---------- визиты ----------
class VisitIn(BaseModel):
    id: uuid.UUID
    client_id: uuid.UUID
    started_at: datetime
    ended_at: datetime
    start_lat: float | None = Field(None, ge=-90, le=90)
    start_lng: float | None = Field(None, ge=-180, le=180)
    end_lat: float | None = Field(None, ge=-90, le=90)
    end_lng: float | None = Field(None, ge=-180, le=180)
    accuracy_m: int | None = Field(None, ge=0, le=100_000)
    reject_reason_id: uuid.UUID | None = None
    comment: Str = Field(None, max_length=1000)

    @model_validator(mode="after")
    def _times(self):
        if self.ended_at < self.started_at:
            raise ValueError("Конец визита раньше начала")
        if self.ended_at - self.started_at > timedelta(hours=12):
            raise ValueError("Визит длиннее 12 часов")
        return self


class VisitOut(BaseModel):
    id: uuid.UUID
    agent_id: uuid.UUID
    client_id: uuid.UUID
    started_at: datetime
    ended_at: datetime
    duration_min: int
    start_lat: float | None
    start_lng: float | None
    distance_m: int | None
    geofence_m: int | None
    in_zone: bool | None
    reject_reason_id: uuid.UUID | None
    comment: str | None
    result: str  # order | refusal | visit
    orders: int = 0
    order_sum: Decimal = Decimal(0)
    photos: int = 0


async def visits_out(session: AsyncSession, rows: list[Visit]) -> list[VisitOut]:
    ids = [v.id for v in rows]
    orders: dict[uuid.UUID, tuple[int, Decimal]] = {}
    photos: dict[uuid.UUID, int] = {}
    if ids:
        for vid, n, s in (
            await session.execute(
                select(SalesOrder.visit_id, func.count(), func.coalesce(func.sum(SalesOrder.total), 0))
                .where(SalesOrder.visit_id.in_(ids), SalesOrder.status.notin_(("cancelled", "rejected")))
                .group_by(SalesOrder.visit_id)
            )
        ).all():
            orders[vid] = (n, s)
        photos = dict(
            (
                await session.execute(
                    select(Photo.visit_id, func.count()).where(Photo.visit_id.in_(ids)).group_by(Photo.visit_id)
                )
            ).all()
        )
    out = []
    for v in rows:
        n, s = orders.get(v.id, (0, Decimal(0)))
        result = "order" if n else ("refusal" if v.reject_reason_id else "visit")
        out.append(
            VisitOut(
                id=v.id,
                agent_id=v.agent_id,
                client_id=v.client_id,
                started_at=v.started_at,
                ended_at=v.ended_at,
                duration_min=round((v.ended_at - v.started_at).total_seconds() / 60),
                start_lat=_num(v.start_lat),
                start_lng=_num(v.start_lng),
                distance_m=v.distance_m,
                geofence_m=v.geofence_m,
                in_zone=None if v.distance_m is None or v.geofence_m is None else v.distance_m <= v.geofence_m,
                reject_reason_id=v.reject_reason_id,
                comment=v.comment,
                result=result,
                orders=n,
                order_sum=s,
                photos=photos.get(v.id, 0),
            )
        )
    return out


@router.post("/visits", response_model=VisitOut, status_code=201)
async def create_visit(body: VisitIn, request: Request, session: Session, user: CurrentUser):
    await check_perm(session, user, "field.visits")
    me = await _me(session, user)
    if (dup := await session.get(Visit, body.id)) is not None:  # повторная отправка с устройства
        if dup.created_by != user.id:
            raise AppError(409, "id_taken", "Визит с таким идентификатором уже существует")
        return (await visits_out(session, [dup]))[0]
    client = await session.get(Client, body.client_id)
    if client is None:
        raise bad_request("bad_client", "Клиент не найден")
    await _check_ref(session, "reject_reason", body.reject_reason_id, "Причина отказа")
    v = Visit(
        id=body.id,
        agent_id=me.id,
        client_id=client.id,
        started_at=body.started_at,
        ended_at=body.ended_at,
        start_lat=body.start_lat,
        start_lng=body.start_lng,
        end_lat=body.end_lat,
        end_lng=body.end_lng,
        accuracy_m=body.accuracy_m,
        reject_reason_id=body.reject_reason_id,
        comment=body.comment,
        created_by=user.id,
    )
    if body.start_lat is not None and body.start_lng is not None and client.lat is not None and client.lng is not None:
        v.distance_m = distance_m(body.start_lat, body.start_lng, float(client.lat), float(client.lng))
        v.geofence_m = int((await effective_config(session, me.id))["visit"]["geofence_m"])
    session.add(v)
    await session.flush()
    audit(session, user_id=user.id, entity="visit", entity_id=v.id, action="create", ip=client_ip(request))
    await session.commit()
    return (await visits_out(session, [v]))[0]


def _period(q, col, date_from: date | None, date_to: date | None):
    if date_from:
        q = q.where(col >= datetime.combine(date_from, datetime.min.time(), TZ))
    if date_to:
        q = q.where(col < datetime.combine(date_to + timedelta(days=1), datetime.min.time(), TZ))
    return q


@router.get("/visits")
async def list_visits(
    session: Session,
    user: CurrentUser,
    date_from: date | None = None,
    date_to: date | None = None,
    agent_id: uuid.UUID | None = None,
    client_id: uuid.UUID | None = None,
    limit: int = Query(5000, ge=1, le=20000),
):
    await check_perm(session, user, "field.visits")
    q = _period(select(Visit), Visit.started_at, date_from, date_to)
    if (own := await _scope(session, user)) is not None:
        q = q.where(Visit.agent_id == own)
    if agent_id:
        q = q.where(Visit.agent_id == agent_id)
    if client_id:
        q = q.where(Visit.client_id == client_id)
    rows = list((await session.scalars(q.order_by(Visit.started_at.desc()).limit(limit))).all())
    return [r.model_dump(mode="json") for r in await visits_out(session, rows)]


@router.get("/visits/{vid}")
async def get_visit(vid: uuid.UUID, session: Session, user: CurrentUser):
    await check_perm(session, user, "field.visits")
    v = await session.get(Visit, vid)
    own = await _scope(session, user)
    if v is None or (own is not None and v.agent_id != own):
        raise not_found("Визит не найден")
    out = (await visits_out(session, [v]))[0].model_dump(mode="json")
    photos = (await session.scalars(select(Photo).where(Photo.visit_id == v.id).order_by(Photo.taken_at))).all()
    orders = (await session.scalars(select(SalesOrder).where(SalesOrder.visit_id == v.id))).all()
    out["photo_list"] = [_photo_json(p) for p in photos]
    out["order_list"] = [
        {"id": str(o.id), "number": o.number, "kind": o.kind, "status": o.status, "total": str(o.total)} for o in orders
    ]
    return out


# ---------- фото ----------
def _photo_json(p: Photo) -> dict:
    return {
        "id": str(p.id),
        "agent_id": str(p.agent_id),
        "client_id": str(p.client_id),
        "visit_id": str(p.visit_id) if p.visit_id else None,
        "category_id": str(p.category_id) if p.category_id else None,
        "taken_at": p.taken_at.isoformat(),
        "lat": _num(p.lat),
        "lng": _num(p.lng),
        "size": p.size,
        "comment": p.comment,
        "rating": p.rating,
        "url": photo_url(p.id),
    }


@router.post("/photos", status_code=201)
async def upload_photo(
    request: Request,
    session: Session,
    user: CurrentUser,
    file: UploadFile = File(...),
    id: uuid.UUID = Form(...),  # noqa: A002 — имя поля формы
    client_id: uuid.UUID = Form(...),
    taken_at: datetime = Form(...),
    visit_id: uuid.UUID | None = Form(None),
    category_id: uuid.UUID | None = Form(None),
    lat: float | None = Form(None, ge=-90, le=90),
    lng: float | None = Form(None, ge=-180, le=180),
    comment: str | None = Form(None, max_length=1000),
):
    await check_perm(session, user, "field.photos")
    me = await _me(session, user)
    if (dup := await session.get(Photo, id)) is not None:
        if dup.created_by != user.id:
            raise AppError(409, "id_taken", "Фото с таким идентификатором уже существует")
        return _photo_json(dup)
    ext = IMAGE_TYPES.get((file.content_type or "").lower())
    if ext is None:
        raise bad_request("bad_type", "Нужна фотография JPEG, PNG, WEBP или HEIC")
    data = await file.read(get_settings().max_photo_mb * 1024 * 1024 + 1)
    if len(data) > get_settings().max_photo_mb * 1024 * 1024:
        raise bad_request("too_big", f"Фото больше {get_settings().max_photo_mb} МБ")
    if not data:
        raise bad_request("empty", "Пустой файл")
    if await session.get(Client, client_id) is None:
        raise bad_request("bad_client", "Клиент не найден")
    await _check_ref(session, "photo_category", category_id, "Категория фото")
    rel = Path("photos") / f"{taken_at:%Y}" / f"{taken_at:%m}" / f"{id}.{ext}"
    dest = Path(get_settings().media_dir) / rel
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".part")
    tmp.write_bytes(data)
    tmp.replace(dest)
    p = Photo(
        id=id,
        agent_id=me.id,
        client_id=client_id,
        visit_id=visit_id,
        category_id=category_id,
        taken_at=taken_at,
        lat=lat,
        lng=lng,
        path=str(rel),
        content_type=file.content_type,
        size=len(data),
        comment=(comment or "").strip() or None,
        created_by=user.id,
    )
    session.add(p)
    await session.flush()
    audit(session, user_id=user.id, entity="photo", entity_id=p.id, action="create", ip=client_ip(request))
    await session.commit()
    return _photo_json(p)


@router.get("/photos")
async def list_photos(
    session: Session,
    user: CurrentUser,
    date_from: date | None = None,
    date_to: date | None = None,
    agent_id: uuid.UUID | None = None,
    client_id: uuid.UUID | None = None,
    category_id: uuid.UUID | None = None,
    visit_id: uuid.UUID | None = None,
    limit: int = Query(2000, ge=1, le=10000),
):
    await check_perm(session, user, "field.photos")
    q = _period(select(Photo), Photo.taken_at, date_from, date_to)
    if (own := await _scope(session, user)) is not None:
        q = q.where(Photo.agent_id == own)
    for col, val in (
        (Photo.agent_id, agent_id),
        (Photo.client_id, client_id),
        (Photo.category_id, category_id),
        (Photo.visit_id, visit_id),
    ):
        if val:
            q = q.where(col == val)
    rows = (await session.scalars(q.order_by(Photo.taken_at.desc()).limit(limit))).all()
    return [_photo_json(p) for p in rows]


@router.get("/photos/{pid}/file", include_in_schema=False)
async def photo_file(pid: uuid.UUID, session: Session, exp: int = Query(...), sig: str = Query(...)):
    if exp < time.time() or not hmac.compare_digest(sig, _sign(pid, exp)):
        raise AppError(403, "bad_link", "Ссылка на фото устарела — обновите страницу")
    p = await session.get(Photo, pid)
    if p is None:
        raise not_found("Фото не найдено")
    path = Path(get_settings().media_dir) / p.path
    if not path.is_file():
        raise not_found("Файл фото не найден на сервере")
    return FileResponse(path, media_type=p.content_type, headers={"Cache-Control": "private, max-age=3600"})


class RatingIn(BaseModel):
    rating: int | None = Field(None, ge=1, le=5)


@router.patch("/photos/{pid}")
async def rate_photo(pid: uuid.UUID, body: RatingIn, request: Request, session: Session, user: CurrentUser):
    await check_perm(session, user, "field.photo_rating")
    p = await session.get(Photo, pid)
    if p is None:
        raise not_found("Фото не найдено")
    before = p.rating
    p.rating, p.rated_by = body.rating, user.id
    audit(
        session,
        user_id=user.id,
        entity="photo",
        entity_id=p.id,
        action="rate",
        before={"rating": before},
        after={"rating": body.rating},
        ip=client_ip(request),
    )
    await session.commit()
    return _photo_json(p)


# ---------- сводка: план/факт визитов ----------
@router.get("/summary")
async def summary(
    session: Session,
    user: CurrentUser,
    date_from: date = Query(...),
    date_to: date = Query(...),
    agent_id: uuid.UUID | None = None,
):
    """По агентам: план (клиенты по дням посещения за период), факт, с заказом, отказы, геозона, время в точках."""
    await check_perm(session, user, "field.visits")
    if date_to < date_from or (date_to - date_from).days > 92:
        raise bad_request("bad_period", "Период до 3 месяцев")
    own = await _scope(session, user)
    agent = own or agent_id
    days = defaultdict(int)  # день недели → сколько раз встречается в периоде
    d = date_from
    while d <= date_to:
        days[d.isoweekday()] += 1
        d += timedelta(days=1)
    plan: dict[uuid.UUID, int] = defaultdict(int)
    aq = select(ClientAssignment.employee_id, ClientAssignment.weekdays).join(
        Client, Client.id == ClientAssignment.client_id
    )
    aq = aq.where(Client.is_active)
    if agent:
        aq = aq.where(ClientAssignment.employee_id == agent)
    for emp, wd in (await session.execute(aq)).all():
        plan[emp] += sum(days[x] for x in (wd or []))
    vq = _period(select(Visit), Visit.started_at, date_from, date_to)
    if agent:
        vq = vq.where(Visit.agent_id == agent)
    visits = await visits_out(session, list((await session.scalars(vq)).all()))
    pq = _period(select(Photo.agent_id, func.count()), Photo.taken_at, date_from, date_to).group_by(Photo.agent_id)
    if agent:
        pq = pq.where(Photo.agent_id == agent)
    photos = dict((await session.execute(pq)).all())
    agg: dict[uuid.UUID, dict] = {}
    for v in visits:
        a = agg.setdefault(
            v.agent_id,
            {
                "visits": 0,
                "clients": set(),
                "orders": 0,
                "refusals": 0,
                "in_zone": 0,
                "out_zone": 0,
                "minutes": 0,
                "first": None,
                "last": None,
                "order_sum": Decimal(0),
            },
        )
        a["visits"] += 1
        a["clients"].add((v.client_id, v.started_at.astimezone(TZ).date()))
        a["orders"] += v.result == "order"
        a["refusals"] += v.result == "refusal"
        a["in_zone"] += v.in_zone is True
        a["out_zone"] += v.in_zone is False
        a["minutes"] += v.duration_min
        a["order_sum"] += v.order_sum
        a["first"] = min(filter(None, [a["first"], v.started_at]))
        a["last"] = max(filter(None, [a["last"], v.ended_at]))
    out = []
    for emp in set(plan) | set(agg) | set(photos):
        a = agg.get(emp, {})
        out.append(
            {
                "agent_id": str(emp),
                "plan": plan.get(emp, 0),
                "visits": a.get("visits", 0),
                "visited": len(a.get("clients", ())),
                "orders": a.get("orders", 0),
                "refusals": a.get("refusals", 0),
                "in_zone": a.get("in_zone", 0),
                "out_zone": a.get("out_zone", 0),
                "minutes": a.get("minutes", 0),
                "order_sum": str(a.get("order_sum", 0)),
                "photos": photos.get(emp, 0),
                "first_at": a["first"].isoformat() if a.get("first") else None,
                "last_at": a["last"].isoformat() if a.get("last") else None,
            }
        )
    return sorted(out, key=lambda r: r["agent_id"])
