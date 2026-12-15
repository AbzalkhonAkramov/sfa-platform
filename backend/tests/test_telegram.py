"""Telegram-бот: Bot API подменён httpx.MockTransport, реальных запросов наружу нет."""

import json
import uuid
from datetime import UTC, datetime
from urllib.parse import parse_qs

import httpx
import pytest

from app.core.config import get_settings
from app.core.db import SessionLocal
from app.modules.telegram import api as tg_api
from app.modules.telegram import bot
from app.modules.telegram.api import TelegramApi
from tests.test_orders import world

CLIENT_CHAT, BOSS_CHAT, STRANGER = 111, 222, 999


class FakeTelegram:
    def __init__(self):
        self.calls: list[tuple[str, dict]] = []
        self.fail_403: set[int] = set()

    def __call__(self, request: httpx.Request) -> httpx.Response:
        method = request.url.path.rsplit("/", 1)[-1]
        ctype = request.headers.get("content-type", "")
        if ctype.startswith("multipart/"):
            body = {"_multipart": request.content}
        else:
            body = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
        self.calls.append((method, body))
        if method == "getMe":
            return httpx.Response(200, json={"ok": True, "result": {"username": "test_bot"}})
        if "chat_id" in body and int(body["chat_id"]) in self.fail_403:
            return httpx.Response(
                403, json={"ok": False, "error_code": 403, "description": "Forbidden: bot was blocked"}
            )
        return httpx.Response(200, json={"ok": True, "result": {"message_id": len(self.calls)}})

    def sent(self, method="sendMessage", chat=None) -> list[dict]:
        return [b for m, b in self.calls if m == method and (chat is None or int(b.get("chat_id", 0)) == chat)]


@pytest.fixture
def tg(monkeypatch):
    fake = FakeTelegram()
    s = get_settings()
    monkeypatch.setattr(s, "telegram_bot_token", "123:TEST")
    monkeypatch.setattr(s, "telegram_bot_username", "test_bot")
    monkeypatch.setattr(tg_api, "TRANSPORT", httpx.MockTransport(fake))
    return fake


def msg(chat, text, update_id=1):
    return {
        "update_id": update_id,
        "message": {"chat": {"id": chat, "type": "private"}, "from": {"first_name": "Т"}, "text": text},
    }


def press(chat, data, message_id=7):
    return {
        "update_id": 2,
        "callback_query": {
            "id": "cb",
            "data": data,
            "message": {"message_id": message_id, "chat": {"id": chat, "type": "private"}, "text": "Оплата"},
        },
    }


async def feed(upd):
    api = TelegramApi()
    async with SessionLocal() as s:
        await bot.handle_update(s, api, upd)
    await api.close()


async def flush():
    api = TelegramApi()
    async with SessionLocal() as s:
        n = await bot.flush_outbox(s, api)
    await api.close()
    return n


async def link(client, h, party_type, party_id):
    r = await client.post("/api/telegram/links", headers=h, json={"party_type": party_type, "party_id": party_id})
    assert r.status_code == 201, r.text
    return r.json()


async def test_not_configured(client, admin):
    w = await world(client, admin, stock_qty=0)
    st = (await client.get("/api/telegram/status", headers=admin)).json()
    assert st["configured"] is False
    r = await client.post("/api/telegram/links", headers=admin, json={"party_type": "client", "party_id": w["c"]["id"]})
    assert r.json()["detail"]["code"] == "bot_not_configured"
    # без бота оплаты и заказы не ставят уведомлений
    await client.post(
        "/api/payments",
        headers=admin,
        json={
            "client_id": w["c"]["id"],
            "amount": "100",
            "paid_at": datetime.now(UTC).isoformat(),
            "collected_by": w["ag"]["id"],
        },
    )
    assert (await client.get("/api/telegram/messages", headers=admin)).json() == []


async def test_client_link_payment_confirm_balance_act(client, admin, tg):
    w = await world(client, admin, stock_qty=0)
    lk = await link(client, admin, "client", w["c"]["id"])
    assert lk["url"] == f"https://t.me/test_bot?start={lk['code']}"

    await feed(msg(STRANGER, "привет"))
    assert "не подключён" in tg.sent(chat=STRANGER)[-1]["text"]
    await feed(msg(CLIENT_CHAT, f"/start {lk['code']}"))
    assert "Клиент" in tg.sent(chat=CLIENT_CHAT)[-1]["text"]
    assert "Баланс" in tg.sent(chat=CLIENT_CHAT)[-1]["reply_markup"]
    await feed(msg(STRANGER, f"/start {lk['code']}"))  # код одноразовый
    assert "недействительна" in tg.sent(chat=STRANGER)[-1]["text"]
    b = (await client.get("/api/telegram/bindings", headers=admin, params={"party_type": "client"})).json()
    assert len(b) == 1 and b[0]["party_id"] == w["c"]["id"]

    pay = (
        await client.post(
            "/api/payments",
            headers=admin,
            json={
                "client_id": w["c"]["id"],
                "amount": "250000",
                "paid_at": datetime.now(UTC).isoformat(),
                "collected_by": w["ag"]["id"],
            },
        )
    ).json()
    assert await flush() == 1
    m = tg.sent(chat=CLIENT_CHAT)[-1]
    assert "250 000 сум" in m["text"] and "Принял: Агент" in m["text"] and f"pay:ok:{pay['id']}" in m["reply_markup"]
    assert await flush() == 0  # отправлено один раз

    await feed(press(STRANGER, f"pay:ok:{pay['id']}"))  # чужой чат
    assert tg.sent("answerCallbackQuery")[-1]["text"] == "Оплата не найдена"
    await feed(press(CLIENT_CHAT, f"pay:no:{pay['id']}"))
    assert (await client.get(f"/api/payments/{pay['id']}", headers=admin)).json()["client_confirmed"] is False
    assert "не согласились" in tg.sent("editMessageText")[-1]["text"]
    await feed(press(CLIENT_CHAT, f"pay:ok:{pay['id']}"))  # передумать нельзя
    assert tg.sent("answerCallbackQuery")[-1]["text"] == "Ответ уже записан"

    await feed(msg(CLIENT_CHAT, "/balance"))
    assert "Долга нет" in tg.sent(chat=CLIENT_CHAT)[-1]["text"]  # оплата из поля ещё не подтверждена кассиром
    await feed(msg(CLIENT_CHAT, "📄 Акт сверки"))
    doc = tg.sent("sendDocument")[-1]["_multipart"]
    assert b"akt-sverki-" in doc and b"PK" in doc  # xlsx = zip

    await feed(msg(CLIENT_CHAT, "/stop"))
    assert (await client.get("/api/telegram/bindings", headers=admin, params={"party_type": "client"})).json() == []


async def test_order_approval_from_telegram(client, admin, tg):
    w = await world(client, admin, stock_qty=10, client_status="pending")  # неподтверждённый клиент → на одобрение
    boss = (await client.post("/api/employees", headers=admin, json={"kind": "supervisor", "full_name": "Шеф"})).json()
    await client.patch(f"/api/employees/{boss['id']}", headers=admin, json={"login": "boss1"})
    perms = (await client.get("/api/access/roles/supervisor/permissions", headers=admin)).json()["permissions"]
    r = await client.put(
        "/api/access/roles/supervisor/permissions", headers=admin, json={"permissions": [*perms, "orders.approve"]}
    )
    assert r.status_code == 200, r.text
    lk = await link(client, admin, "employee", boss["id"])
    await feed(msg(BOSS_CHAT, f"/start {lk['code']}"))
    assert "Шеф" in tg.sent(chat=BOSS_CHAT)[-1]["text"]

    body = {"client_id": w["c"]["id"], "agent_id": w["ag"]["id"], "lines": [{"product_id": w["p"]["id"], "qty": "1"}]}
    o1 = (await client.post("/api/orders", headers=admin, json=body)).json()
    o2 = (await client.post("/api/orders", headers=admin, json=body)).json()
    assert o1["status"] == "pending_approval"
    assert await flush() == 2
    m = tg.sent(chat=BOSS_CHAT)[-1]
    assert "Клиент не подтверждён" in m["text"] and f"ord:ok:{o2['id']}" in m["reply_markup"]

    await feed(press(BOSS_CHAT, f"ord:ok:{o1['id']}"))
    assert tg.sent("answerCallbackQuery")[-1]["text"] == "Одобрено"
    assert (await client.get(f"/api/orders/{o1['id']}", headers=admin)).json()["status"] == "new"
    await feed(press(BOSS_CHAT, f"ord:ok:{o1['id']}"))
    assert tg.sent("answerCallbackQuery")[-1]["text"] == "Заказ уже обработан"
    await feed(press(STRANGER, f"ord:no:{o2['id']}"))
    assert tg.sent("answerCallbackQuery")[-1]["text"] == "Нет права одобрять заказы"
    await feed(press(BOSS_CHAT, f"ord:no:{o2['id']}"))
    assert (await client.get(f"/api/orders/{o2['id']}", headers=admin)).json()["status"] == "rejected"

    await feed(msg(BOSS_CHAT, "/pending"))
    assert "нет" in tg.sent(chat=BOSS_CHAT)[-1]["text"]


async def test_blocked_chat_unbinds_and_failed_retry(client, admin, tg):
    w = await world(client, admin, stock_qty=0)
    lk = await link(client, admin, "client", w["c"]["id"])
    await feed(msg(CLIENT_CHAT, f"/start {lk['code']}"))
    tg.fail_403.add(CLIENT_CHAT)
    await client.post(
        "/api/payments",
        headers=admin,
        json={
            "client_id": w["c"]["id"],
            "amount": "1",
            "paid_at": datetime.now(UTC).isoformat(),
            "collected_by": w["ag"]["id"],
        },
    )
    assert await flush() == 0
    log = (await client.get("/api/telegram/messages", headers=admin)).json()
    assert log[0]["status"] == "failed" and "blocked" in log[0]["error"]
    assert (await client.get("/api/telegram/bindings", headers=admin, params={"party_type": "client"})).json() == []
    r = await client.post(f"/api/telegram/messages/{log[0]['id']}/retry", headers=admin)
    assert r.json()["status"] == "pending"
    st = (await client.get("/api/telegram/status", headers=admin)).json()
    assert st["configured"] and st["username"] == "test_bot" and st["pending"] == 1


async def test_link_permissions(client, admin, tg):
    w = await world(client, admin, stock_qty=0)
    r = await client.post(
        "/api/telegram/links", headers=admin, json={"party_type": "client", "party_id": str(uuid.uuid4())}
    )
    assert r.status_code == 404
    from tests.test_sync import agent_login

    h = await agent_login(client, admin, w)  # у агента нет clients.edit
    r = await client.post("/api/telegram/links", headers=h, json={"party_type": "client", "party_id": w["c"]["id"]})
    assert r.status_code == 403
    assert json.loads(json.dumps(tg.calls)) == []  # никаких обращений к Telegram


async def test_send_act_from_web(client, admin, tg):
    w = await world(client, admin, stock_qty=0)
    body = {"client_id": w["c"]["id"], "date_from": "2026-12-01", "date_to": "2026-12-15"}
    r = await client.post("/api/telegram/send-act", headers=admin, json=body)
    assert r.json()["detail"]["code"] == "not_linked"
    lk = await link(client, admin, "client", w["c"]["id"])
    await feed(msg(CLIENT_CHAT, f"/start {lk['code']}"))
    r = await client.post("/api/telegram/send-act", headers=admin, json=body)
    assert r.status_code == 202 and r.json() == {"queued": 1}
    assert await flush() == 1
    doc = tg.sent("sendDocument")[-1]["_multipart"]
    assert "01.12.2026 — 15.12.2026".encode() in doc and b"akt-sverki-2026-12-15.xlsx" in doc
    bad = {**body, "date_from": "2026-12-20"}
    assert (await client.post("/api/telegram/send-act", headers=admin, json=bad)).status_code == 422
