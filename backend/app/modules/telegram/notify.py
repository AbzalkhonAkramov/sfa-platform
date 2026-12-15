"""Постановка уведомлений в очередь. Вызывается из модулей продаж и финансов в их транзакции.

Импортирует только модели — чтобы не было циклов (sales/finance → notify).
"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.modules.crm.models import Client
from app.modules.identity.models import User
from app.modules.identity.service import effective_permissions
from app.modules.org.models import Employee
from app.modules.telegram.api import inline
from app.modules.telegram.models import Binding, Message
from app.modules.telegram.texts import dt, esc, money


def _enabled() -> bool:
    return bool(get_settings().telegram_bot_token)


async def _bindings(session: AsyncSession, party_type: str, ids: list[uuid.UUID]) -> list[Binding]:
    if not ids:
        return []
    return list(
        (
            await session.scalars(select(Binding).where(Binding.party_type == party_type, Binding.party_id.in_(ids)))
        ).all()
    )


async def staff_with(session: AsyncSession, perm: str) -> list[Binding]:
    """Привязанные чаты активных сотрудников, у пользователя которых есть право."""
    rows = (
        await session.execute(
            select(Binding, User)
            .join(Employee, Employee.id == Binding.party_id)
            .join(User, User.id == Employee.user_id)
            .where(Binding.party_type == "employee", Employee.is_active.is_(True), User.is_active.is_(True))
        )
    ).all()
    out, cache = [], {}
    for b, u in rows:
        if u.id not in cache:
            cache[u.id] = perm in await effective_permissions(session, u)
        if cache[u.id]:
            out.append(b)
    return out


def _queue(session: AsyncSession, bindings: list[Binding], event: str, ref_id: uuid.UUID, text: str, buttons=None):
    for b in bindings:
        session.add(Message(chat_id=b.chat_id, binding_id=b.id, event=event, ref_id=ref_id, text=text, buttons=buttons))


async def payment_created(session: AsyncSession, p) -> None:
    """Клиенту: «у вас приняли оплату» с кнопками подтверждения."""
    if not _enabled():
        return
    targets = await _bindings(session, "client", [p.client_id])
    if not targets:
        return
    who = await session.get(Employee, p.collected_by) if p.collected_by else None
    kind = "Возврат денег" if p.kind == "refund" else "Оплата"
    text = (
        f"<b>{kind} № {esc(p.number)}</b>\n"
        f"{dt(p.paid_at)}\n"
        f"Сумма: <b>{money(p.amount)}</b>\n"
        + (f"Принял: {esc(who.full_name)}\n" if who else "")
        + "\nПодтвердите, пожалуйста, что сумма верна."
    )
    buttons = inline([[("✅ Подтверждаю", f"pay:ok:{p.id}"), ("❌ Не согласен", f"pay:no:{p.id}")]])
    _queue(session, targets, "payment_created", p.id, text, buttons)


async def payment_disputed(session: AsyncSession, p, client: Client) -> None:
    """Кассирам: клиент не подтвердил оплату."""
    targets = await staff_with(session, "finance.payments_confirm")
    who = await session.get(Employee, p.collected_by) if p.collected_by else None
    text = (
        f"⚠️ Клиент <b>{esc(client.name)}</b> не подтвердил оплату № {esc(p.number)} "
        f"на {money(p.amount)}" + (f" (принял {esc(who.full_name)})" if who else "") + "."
    )
    _queue(session, targets, "payment_disputed", p.id, text)


def order_text(order, client: Client | None, agent: Employee | None) -> str:
    lines = [
        f"<b>Заказ № {esc(order.number)}</b> — на одобрении",
        f"Клиент: {esc(client.name if client else '—')}",
        f"Сумма: <b>{money(order.total)}</b>",
    ]
    if agent:
        lines.append(f"Агент: {esc(agent.full_name)}")
    if order.violations:
        lines.append("Нарушения:\n" + "\n".join(f"• {esc(v)}" for v in order.violations))
    return "\n".join(lines)


def order_buttons(order_id: uuid.UUID):
    return inline([[("✅ Одобрить", f"ord:ok:{order_id}"), ("⛔ Отклонить", f"ord:no:{order_id}")]])


async def order_pending(session: AsyncSession, order) -> None:
    """Тем, кто может одобрять: заказ ушёл на одобрение."""
    if not _enabled() or order.status != "pending_approval":
        return
    targets = await staff_with(session, "orders.approve")
    if not targets:
        return
    client = await session.get(Client, order.client_id)
    agent = await session.get(Employee, order.agent_id) if order.agent_id else None
    _queue(session, targets, "order_pending", order.id, order_text(order, client, agent), order_buttons(order.id))
