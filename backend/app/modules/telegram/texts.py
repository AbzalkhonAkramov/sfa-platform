"""Форматирование сообщений бота."""

import html
from datetime import datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Asia/Tashkent")


def esc(s: object) -> str:
    return html.escape(str(s or ""), quote=False)


def money(v: Decimal | int | float) -> str:
    q = Decimal(v).quantize(Decimal(1))
    return f"{q:,}".replace(",", " ") + " сум"


def dt(v: datetime) -> str:
    return v.astimezone(TZ).strftime("%d.%m.%Y %H:%M")


def debt_line(total: Decimal) -> str:
    """Знак журнала: минус — клиент должен."""
    if total < 0:
        return f"Ваш долг: <b>{money(-total)}</b>"
    if total > 0:
        return f"Ваша переплата (аванс): <b>{money(total)}</b>"
    return "Долга нет."


DOC_NAMES = {
    "order": "Отгрузка",
    "payment": "Оплата",
    "opening": "Начальное сальдо",
}

CLIENT_HELP = (
    "Здесь можно узнать баланс и получить акт сверки, а также подтверждать оплаты, "
    "которые у вас приняли агенты.\n\n"
    "/balance — баланс\n/act — акт сверки за текущий месяц\n/stop — отключить уведомления"
)
EMPLOYEE_HELP = (
    "Сюда приходят заказы на одобрение — их можно одобрить или отклонить кнопками.\n\n"
    "/pending — заказы на одобрении\n/stop — отключить уведомления"
)
BTN_BALANCE = "💰 Баланс"
BTN_ACT = "📄 Акт сверки"
BTN_PENDING = "🕒 На одобрении"
