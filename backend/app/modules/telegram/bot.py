"""Обработка входящих сообщений и кнопок бота, отправка очереди уведомлений.

Функции принимают сессию и TelegramApi — воркер (worker.py) крутит их в цикле, тесты вызывают напрямую.
"""

import io
import uuid
from datetime import date, datetime, timedelta

from openpyxl import Workbook
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.modules.crm.models import Client
from app.modules.finance import ledger
from app.modules.finance.models import Payment
from app.modules.finance.router import compute_statement
from app.modules.identity.models import User
from app.modules.identity.service import effective_permissions
from app.modules.org.models import Employee
from app.modules.ref.models import MODELS as REF
from app.modules.sales import service as svc
from app.modules.sales.models import SalesOrder
from app.modules.system.audit import audit
from app.modules.telegram import notify
from app.modules.telegram.api import TelegramApi, TelegramError, markup
from app.modules.telegram.models import Binding, LinkCode, Message
from app.modules.telegram.texts import (
    BTN_ACT,
    BTN_BALANCE,
    BTN_PENDING,
    CLIENT_HELP,
    DOC_NAMES,
    EMPLOYEE_HELP,
    TZ,
    debt_line,
    esc,
    money,
)

MAX_ATTEMPTS = 5


def _now() -> datetime:
    return ledger.now()


async def _chat_bindings(session: AsyncSession, chat_id: int) -> list[Binding]:
    return list((await session.scalars(select(Binding).where(Binding.chat_id == chat_id))).all())


async def _employee_user(session: AsyncSession, b: Binding) -> User | None:
    emp = await session.get(Employee, b.party_id)
    if not emp or not emp.is_active or not emp.user_id:
        return None
    u = await session.get(User, emp.user_id)
    return u if u and u.is_active else None


async def _keyboard(session: AsyncSession, bindings: list[Binding]) -> dict | None:
    row = []
    if any(b.party_type == "client" for b in bindings):
        row += [BTN_BALANCE, BTN_ACT]
    for b in bindings:
        if b.party_type == "employee" and (u := await _employee_user(session, b)):
            if "orders.approve" in await effective_permissions(session, u):
                row.append(BTN_PENDING)
                break
    return {"keyboard": [[{"text": t} for t in row]], "resize_keyboard": True} if row else {"remove_keyboard": True}


# ---------- входящие ----------
async def handle_update(session: AsyncSession, api: TelegramApi, upd: dict) -> None:
    if cb := upd.get("callback_query"):
        await _callback(session, api, cb)
    elif (msg := upd.get("message")) and msg.get("chat", {}).get("type") == "private":
        await _message(session, api, msg)


async def _message(session: AsyncSession, api: TelegramApi, msg: dict) -> None:
    chat_id = msg["chat"]["id"]
    text = (msg.get("text") or "").strip()
    if text.startswith("/start"):
        code = text.split(maxsplit=1)[1].strip() if " " in text else ""
        return await _start(session, api, chat_id, code, msg.get("from") or {})
    bindings = await _chat_bindings(session, chat_id)
    if not bindings:
        await api.send_message(
            chat_id, "Этот чат не подключён. Попросите менеджера прислать ссылку для подключения к боту."
        )
        return
    clients = [b for b in bindings if b.party_type == "client"]
    staff = [b for b in bindings if b.party_type == "employee"]
    if text in ("/balance", BTN_BALANCE) and clients:
        for b in clients:
            await _send_balance(session, api, chat_id, b.party_id)
    elif text in ("/act", BTN_ACT) and clients:
        for b in clients:
            await _send_act(session, api, chat_id, b.party_id)
    elif text in ("/pending", BTN_PENDING) and staff:
        await _send_pending(session, api, chat_id, staff)
    elif text == "/stop":
        for b in bindings:
            await session.delete(b)
        await session.commit()
        await api.send_message(
            chat_id, "Уведомления отключены. Чтобы подключиться снова, нужна новая ссылка.", {"remove_keyboard": True}
        )
    else:
        help_ = "\n\n".join(([CLIENT_HELP] if clients else []) + ([EMPLOYEE_HELP] if staff else []))
        await api.send_message(chat_id, help_, await _keyboard(session, bindings))


async def _start(session: AsyncSession, api: TelegramApi, chat_id: int, code: str, who: dict) -> None:
    link = await session.get(LinkCode, code, with_for_update=True) if code else None
    if link is None or link.used_at is not None or link.expires_at < _now():
        bindings = await _chat_bindings(session, chat_id)
        if bindings:
            await api.send_message(chat_id, "Чат уже подключён.", await _keyboard(session, bindings))
        else:
            await api.send_message(
                chat_id, "Ссылка недействительна или устарела. Попросите менеджера прислать новую ссылку."
            )
        return
    link.used_at = _now()
    exists = await session.scalar(
        select(Binding).where(
            Binding.party_type == link.party_type, Binding.party_id == link.party_id, Binding.chat_id == chat_id
        )
    )
    if not exists:
        session.add(
            Binding(
                party_type=link.party_type,
                party_id=link.party_id,
                chat_id=chat_id,
                username=(who.get("username") or None),
                first_name=(who.get("first_name") or None),
            )
        )
    await session.commit()
    if link.party_type == "client":
        c = await session.get(Client, link.party_id)
        hello = f"Готово! Чат подключён к клиенту <b>{esc(c.name if c else '')}</b>.\n\n{CLIENT_HELP}"
    else:
        e = await session.get(Employee, link.party_id)
        hello = f"Готово! Чат подключён к сотруднику <b>{esc(e.full_name if e else '')}</b>.\n\n{EMPLOYEE_HELP}"
    await api.send_message(chat_id, hello, await _keyboard(session, await _chat_bindings(session, chat_id)))


async def _send_balance(session: AsyncSession, api: TelegramApi, chat_id: int, client_id: uuid.UUID) -> None:
    c = await session.get(Client, client_id)
    by_dir = (await ledger.balances(session, "client", [client_id])).get(client_id, {})
    total = sum(by_dir.values(), ledger.ZERO)
    lines = [f"<b>{esc(c.name if c else '')}</b>", debt_line(total)]
    named = {k: v for k, v in by_dir.items() if v != 0}
    if len(named) > 1 or (named and None not in named):
        td = REF["trade_direction"]
        names = {
            d.id: d.name for d in (await session.scalars(select(td).where(td.id.in_([k for k in named if k])))).all()
        }
        lines.append("\nПо направлениям:")
        for k, v in named.items():
            lines.append(
                f"• {esc(names.get(k, 'Без направления'))}: {'долг ' + money(-v) if v < 0 else 'аванс ' + money(v)}"
            )
    await api.send_message(chat_id, "\n".join(lines))


async def _send_act(
    session: AsyncSession,
    api: TelegramApi,
    chat_id: int,
    client_id: uuid.UUID,
    start: date | None = None,
    today: date | None = None,
) -> None:
    """Акт сверки текстом и файлом xlsx; по умолчанию — с 1-го числа по сегодня."""
    c = await session.get(Client, client_id)
    today = today or datetime.now(TZ).date()
    start = start or today.replace(day=1)
    st = await compute_statement(session, "client", client_id, start, today)
    period = f"{start:%d.%m.%Y} — {today:%d.%m.%Y}"
    caption = (
        f"<b>Акт сверки</b> · {esc(c.name if c else '')}\n{period}\n\n"
        f"На начало: {_bal(st.opening)}\nОтгружено: {money(st.debit)}\nОплачено: {money(st.credit)}\n"
        f"На конец: <b>{_bal(st.closing)}</b>"
    )
    await api.send_document(chat_id, f"akt-sverki-{today:%Y-%m-%d}.xlsx", _act_xlsx(c, start, today, st), caption)


def _bal(v) -> str:
    return f"долг {money(-v)}" if v < 0 else (f"аванс {money(v)}" if v > 0 else "0")


def _act_xlsx(c: Client | None, start: date, end: date, st) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Акт сверки"
    ws.append([f"Акт сверки: {c.name if c else ''}"])
    ws.append([f"Период: {start:%d.%m.%Y} — {end:%d.%m.%Y}"])
    ws.append([])
    ws.append(["Дата", "Документ", "Отгружено (дебет)", "Оплачено (кредит)"])
    ws.append(
        [
            "",
            "Сальдо на начало",
            float(-st.opening) if st.opening < 0 else 0,
            float(st.opening) if st.opening > 0 else 0,
        ]
    )
    for r in st.rows:
        doc = f"{DOC_NAMES.get(r.doc_type, r.doc_type)} {r.doc_number or ''}".strip()
        if r.comment:
            doc += f" · {r.comment}"
        ws.append(
            [
                r.at.astimezone(TZ).strftime("%d.%m.%Y"),
                doc,
                float(-r.amount) if r.amount < 0 else 0,
                float(r.amount) if r.amount > 0 else 0,
            ]
        )
    ws.append(["", "Обороты за период", float(st.debit), float(st.credit)])
    ws.append(
        ["", "Сальдо на конец", float(-st.closing) if st.closing < 0 else 0, float(st.closing) if st.closing > 0 else 0]
    )
    for col, w in zip("ABCD", (12, 48, 20, 20), strict=True):
        ws.column_dimensions[col].width = w
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def _approver(session: AsyncSession, staff: list[Binding]) -> User | None:
    for b in staff:
        if (u := await _employee_user(session, b)) and "orders.approve" in await effective_permissions(session, u):
            return u
    return None


async def _send_pending(session: AsyncSession, api: TelegramApi, chat_id: int, staff: list[Binding]) -> None:
    if not await _approver(session, staff):
        await api.send_message(chat_id, "У вас нет права одобрять заказы.")
        return
    orders = (
        await session.scalars(
            select(SalesOrder).where(SalesOrder.status == "pending_approval").order_by(SalesOrder.ordered_at).limit(10)
        )
    ).all()
    if not orders:
        await api.send_message(chat_id, "Заказов на одобрении нет 👍")
        return
    for o in orders:
        client = await session.get(Client, o.client_id)
        agent = await session.get(Employee, o.agent_id) if o.agent_id else None
        await api.send_message(chat_id, notify.order_text(o, client, agent), markup(notify.order_buttons(o.id)))


# ---------- кнопки ----------
async def _callback(session: AsyncSession, api: TelegramApi, cb: dict) -> None:
    data = cb.get("data") or ""
    msg = cb.get("message") or {}
    chat_id = (msg.get("chat") or {}).get("id")
    try:
        kind, verb, raw = data.split(":", 2)
        ref = uuid.UUID(raw)
    except ValueError:
        await api.answer_callback(cb["id"], "Неизвестная кнопка")
        return
    bindings = await _chat_bindings(session, chat_id) if chat_id else []
    if kind == "pay":
        answer, footer = await _pay_answer(session, bindings, ref, verb == "ok")
    elif kind == "ord":
        answer, footer = await _order_answer(session, bindings, ref, verb == "ok")
    else:
        answer, footer = "Неизвестная кнопка", None
    await api.answer_callback(cb["id"], answer)
    if footer and msg.get("message_id"):
        try:
            await api.edit_message_text(chat_id, msg["message_id"], _html_of(msg) + "\n\n" + footer)
        except TelegramError:
            pass  # сообщение могли удалить — ответ уже записан


def _html_of(msg: dict) -> str:
    """Текст исходного сообщения (Telegram отдаёт его без разметки) — экранируем заново."""
    return esc(msg.get("text") or "")


async def _pay_answer(session: AsyncSession, bindings: list[Binding], pid: uuid.UUID, ok: bool):
    p = await session.get(Payment, pid, with_for_update=True)
    if p is None or not any(b.party_type == "client" and b.party_id == p.client_id for b in bindings):
        return "Оплата не найдена", None
    if p.client_confirmed is not None:
        return "Ответ уже записан", (
            "✅ Вы подтвердили оплату" if p.client_confirmed else "❌ Вы не согласились с оплатой"
        )
    p.client_confirmed = ok
    audit(
        session,
        user_id=None,
        entity="payment",
        entity_id=p.id,
        action="client_confirm" if ok else "client_dispute",
        after={"client_confirmed": ok, "via": "telegram"},
    )
    if not ok:
        await notify.payment_disputed(session, p, await session.get(Client, p.client_id))
    await session.commit()
    if ok:
        return "Спасибо! Оплата подтверждена", "✅ Вы подтвердили оплату"
    return "Мы передали сообщение менеджеру", "❌ Вы не согласились с оплатой — менеджер свяжется с вами"


async def _order_answer(session: AsyncSession, bindings: list[Binding], oid: uuid.UUID, ok: bool):
    user = await _approver(session, [b for b in bindings if b.party_type == "employee"])
    if user is None:
        return "Нет права одобрять заказы", None
    order = await session.get(SalesOrder, oid, with_for_update=True)
    if order is None:
        return "Заказ не найден", None
    if order.status != "pending_approval":
        done = svc.STATUS_NAMES.get(order.status, order.status)
        await session.rollback()
        return "Заказ уже обработан", f"ℹ️ Уже обработан: {done}"
    action = "approve" if ok else "reject"
    before = {"status": order.status}
    try:
        await svc.transition(session, order, action, user, "через Telegram")
    except AppError as e:
        await session.rollback()
        return e.message[:190], None
    audit(
        session,
        user_id=user.id,
        entity="order",
        entity_id=order.id,
        action=action,
        before=before,
        after={"status": order.status, "via": "telegram"},
    )
    await session.commit()
    emp = await session.scalar(select(Employee).where(Employee.user_id == user.id))
    name = esc(emp.full_name if emp else user.login)
    return ("Одобрено" if ok else "Отклонено"), (f"✅ Одобрил: {name}" if ok else f"⛔ Отклонил: {name}")


# ---------- очередь ----------
async def flush_outbox(session: AsyncSession, api: TelegramApi, limit: int = 30) -> int:
    """Отправить ждущие сообщения. Возвращает число отправленных."""
    rows = (
        await session.scalars(
            select(Message)
            .where(Message.status == "pending")
            .order_by(Message.created_at)
            .limit(limit)
            .with_for_update(skip_locked=True)
        )
    ).all()
    sent = 0
    for m in rows:
        m.attempts += 1
        try:
            if m.event == "statement" and m.meta:
                await _send_act(
                    session,
                    api,
                    m.chat_id,
                    uuid.UUID(m.meta["client_id"]),
                    date.fromisoformat(m.meta["date_from"]),
                    date.fromisoformat(m.meta["date_to"]),
                )
            else:
                await api.send_message(m.chat_id, m.text, markup(m.buttons))
        except TelegramError as e:
            m.error = str(e)[:500]
            if e.permanent and e.code == 403 and m.binding_id:  # бот заблокирован — привязку снимаем
                b = await session.get(Binding, m.binding_id)
                if b:
                    await session.delete(b)
                m.binding_id = None
            if e.permanent or m.attempts >= MAX_ATTEMPTS:
                m.status = "failed"
            if e.retry_after:
                break
            continue
        m.status, m.sent_at, m.error = "sent", _now(), None
        sent += 1
    await session.commit()
    return sent


async def cleanup(session: AsyncSession) -> None:
    """Старые отправленные сообщения и коды — не копим."""
    await session.execute(
        delete(Message).where(Message.status == "sent", Message.sent_at < _now() - timedelta(days=30))
    )
    await session.execute(delete(LinkCode).where(LinkCode.expires_at < _now() - timedelta(days=7)))
    await session.commit()
