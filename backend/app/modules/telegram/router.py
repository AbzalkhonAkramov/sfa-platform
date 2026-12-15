"""Веб-API бота: статус, ссылки подключения, привязки, журнал отправок."""

import secrets
import uuid
from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, model_validator
from sqlalchemy import func, select

from app.core.config import get_settings
from app.core.crud import check_perm
from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import AppError, not_found
from app.modules.crm.models import Client
from app.modules.finance import ledger
from app.modules.org.models import Employee
from app.modules.system.audit import audit
from app.modules.telegram.api import bot_username
from app.modules.telegram.models import Binding, LinkCode, Message

router = APIRouter(prefix="/telegram", tags=["telegram"])
PartyType = Literal["client", "employee"]
LINK_TTL = timedelta(hours=24)
PERM = {"client": "clients.edit", "employee": "settings.users"}


class Status(BaseModel):
    configured: bool
    username: str | None
    bindings: dict[str, int]
    pending: int
    failed: int
    sent_24h: int


@router.get("/status", response_model=Status)
async def status(session: Session, user: CurrentUser):
    await check_perm(session, user, "settings.integrations")
    by_type = dict((await session.execute(select(Binding.party_type, func.count()).group_by(Binding.party_type))).all())
    counts = dict((await session.execute(select(Message.status, func.count()).group_by(Message.status))).all())
    sent = await session.scalar(
        select(func.count()).where(Message.status == "sent", Message.sent_at > ledger.now() - timedelta(days=1))
    )
    return Status(
        configured=bool(get_settings().telegram_bot_token),
        username=await bot_username(),
        bindings={"client": by_type.get("client", 0), "employee": by_type.get("employee", 0)},
        pending=counts.get("pending", 0),
        failed=counts.get("failed", 0),
        sent_24h=sent or 0,
    )


class LinkIn(BaseModel):
    party_type: PartyType
    party_id: uuid.UUID


class LinkOut(BaseModel):
    code: str
    url: str | None
    expires_at: datetime


async def _party_exists(session, party_type: str, party_id: uuid.UUID) -> None:
    model = Client if party_type == "client" else Employee
    if await session.get(model, party_id) is None:
        raise not_found("Клиент" if party_type == "client" else "Сотрудник")


@router.post("/links", response_model=LinkOut, status_code=201)
async def create_link(body: LinkIn, request: Request, session: Session, user: CurrentUser):
    """Одноразовая ссылка t.me/<бот>?start=<код>: клиент/сотрудник открывает её — чат привязывается."""
    await check_perm(session, user, PERM[body.party_type])
    if not get_settings().telegram_bot_token:
        raise AppError(409, "bot_not_configured", "Telegram-бот не настроен: задайте TELEGRAM_BOT_TOKEN")
    await _party_exists(session, body.party_type, body.party_id)
    code = secrets.token_urlsafe(12)
    link = LinkCode(
        code=code,
        party_type=body.party_type,
        party_id=body.party_id,
        expires_at=ledger.now() + LINK_TTL,
        created_by=user.id,
    )
    session.add(link)
    audit(
        session,
        user_id=user.id,
        entity=f"telegram_{body.party_type}",
        entity_id=body.party_id,
        action="link",
        ip=client_ip(request),
    )
    await session.commit()
    name = await bot_username()
    return LinkOut(code=code, url=f"https://t.me/{name}?start={code}" if name else None, expires_at=link.expires_at)


class ActIn(BaseModel):
    client_id: uuid.UUID
    date_from: date
    date_to: date

    @model_validator(mode="after")
    def _period(self):
        if self.date_from > self.date_to:
            raise ValueError("Начало периода позже конца")
        return self


@router.post("/send-act", response_model=dict, status_code=202)
async def send_act(body: ActIn, request: Request, session: Session, user: CurrentUser):
    """Поставить акт сверки клиенту в очередь (во все его подключённые чаты)."""
    await check_perm(session, user, "finance.payments")
    c = await session.get(Client, body.client_id)
    if c is None:
        raise not_found("Клиент")
    chats = (
        await session.scalars(select(Binding).where(Binding.party_type == "client", Binding.party_id == c.id))
    ).all()
    if not chats:
        raise AppError(409, "not_linked", "Клиент не подключил Telegram-бота")
    meta = {"client_id": str(c.id), "date_from": body.date_from.isoformat(), "date_to": body.date_to.isoformat()}
    for b in chats:
        session.add(
            Message(chat_id=b.chat_id, binding_id=b.id, event="statement", ref_id=c.id, text="Акт сверки", meta=meta)
        )
    audit(
        session,
        user_id=user.id,
        entity="client",
        entity_id=c.id,
        action="telegram_act",
        after=meta,
        ip=client_ip(request),
    )
    await session.commit()
    return {"queued": len(chats)}


class BindingOut(BaseModel):
    id: uuid.UUID
    party_type: str
    party_id: uuid.UUID
    username: str | None
    first_name: str | None
    created_at: datetime


@router.get("/bindings", response_model=list[BindingOut])
async def list_bindings(
    session: Session,
    user: CurrentUser,
    party_type: PartyType,
    party_id: uuid.UUID | None = None,
):
    await check_perm(session, user, PERM[party_type])
    q = select(Binding).where(Binding.party_type == party_type).order_by(Binding.created_at)
    if party_id:
        q = q.where(Binding.party_id == party_id)
    return [BindingOut.model_validate(b, from_attributes=True) for b in (await session.scalars(q)).all()]


@router.delete("/bindings/{bid}", status_code=204)
async def delete_binding(bid: uuid.UUID, request: Request, session: Session, user: CurrentUser):
    b = await session.get(Binding, bid)
    if b is None:
        raise not_found("Привязка")
    await check_perm(session, user, PERM[b.party_type])
    audit(
        session,
        user_id=user.id,
        entity=f"telegram_{b.party_type}",
        entity_id=b.party_id,
        action="unlink",
        before={"chat": b.username or b.first_name},
        ip=client_ip(request),
    )
    await session.delete(b)
    await session.commit()


class MessageOut(BaseModel):
    id: uuid.UUID
    event: str
    status: str
    attempts: int
    error: str | None
    created_at: datetime
    sent_at: datetime | None
    party_type: str | None
    party_id: uuid.UUID | None


@router.get("/messages", response_model=list[MessageOut])
async def list_messages(
    session: Session,
    user: CurrentUser,
    status: Literal["pending", "sent", "failed"] | None = None,
    limit: int = Query(200, ge=1, le=1000),
):
    """Журнал уведомлений (без текста — в нём суммы клиентов)."""
    await check_perm(session, user, "settings.integrations")
    q = (
        select(Message, Binding.party_type, Binding.party_id)
        .outerjoin(Binding, Binding.id == Message.binding_id)
        .order_by(Message.created_at.desc())
        .limit(limit)
    )
    if status:
        q = q.where(Message.status == status)
    return [
        MessageOut(
            **{f: getattr(m, f) for f in ("id", "event", "status", "attempts", "error", "created_at", "sent_at")},
            party_type=pt,
            party_id=pid,
        )
        for m, pt, pid in (await session.execute(q)).all()
    ]


@router.post("/messages/{mid}/retry", response_model=MessageOut)
async def retry_message(mid: uuid.UUID, session: Session, user: CurrentUser):
    await check_perm(session, user, "settings.integrations")
    m = await session.get(Message, mid)
    if m is None:
        raise not_found("Сообщение")
    if m.status != "failed":
        raise AppError(409, "bad_status", "Повторить можно только неотправленное сообщение")
    m.status, m.attempts, m.error = "pending", 0, None
    await session.commit()
    b = await session.get(Binding, m.binding_id) if m.binding_id else None
    return MessageOut(
        **{f: getattr(m, f) for f in ("id", "event", "status", "attempts", "error", "created_at", "sent_at")},
        party_type=b.party_type if b else None,
        party_id=b.party_id if b else None,
    )
