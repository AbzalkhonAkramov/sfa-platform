"""Тонкий клиент Telegram Bot API (httpx). В тестах подменяется транспорт через `TRANSPORT`."""

import json
from typing import Any

import httpx

from app.core.config import get_settings

TRANSPORT: httpx.AsyncBaseTransport | None = None  # тесты подставляют httpx.MockTransport


class TelegramError(Exception):
    def __init__(self, description: str, code: int | None = None, retry_after: int | None = None):
        super().__init__(description)
        self.code = code
        self.retry_after = retry_after

    @property
    def permanent(self) -> bool:
        """Чат удалён/бот заблокирован — повторять бессмысленно."""
        return self.code in (400, 403)


class TelegramApi:
    def __init__(self, token: str | None = None, timeout: float = 40):
        s = get_settings()
        self.token = token if token is not None else s.telegram_bot_token
        self.base = f"{s.telegram_api_base.rstrip('/')}/bot{self.token}/"
        self._client = httpx.AsyncClient(timeout=timeout, transport=TRANSPORT)

    @property
    def configured(self) -> bool:
        return bool(self.token)

    async def close(self) -> None:
        await self._client.aclose()

    async def call(self, method: str, files: dict | None = None, **params: Any) -> Any:
        data = {
            k: (json.dumps(v, ensure_ascii=False) if isinstance(v, dict | list) else v)
            for k, v in params.items()
            if v is not None
        }
        try:
            r = await self._client.post(self.base + method, data=data, files=files)
        except httpx.HTTPError as e:
            raise TelegramError(f"Сеть: {e.__class__.__name__}") from e
        try:
            body = r.json()
        except ValueError as e:
            raise TelegramError(f"HTTP {r.status_code}", r.status_code) from e
        if not body.get("ok"):
            retry = (body.get("parameters") or {}).get("retry_after")
            raise TelegramError(body.get("description", "Ошибка Telegram"), body.get("error_code"), retry)
        return body["result"]

    async def get_me(self) -> dict:
        return await self.call("getMe")

    async def get_updates(self, offset: int | None, wait: int = 25) -> list[dict]:
        return await self.call("getUpdates", offset=offset, timeout=wait, allowed_updates=["message", "callback_query"])

    async def send_message(self, chat_id: int, text: str, reply_markup: dict | None = None) -> dict:
        return await self.call(
            "sendMessage",
            chat_id=chat_id,
            text=text,
            parse_mode="HTML",
            reply_markup=reply_markup,
            disable_web_page_preview="true",
        )

    async def edit_message_text(self, chat_id: int, message_id: int, text: str) -> dict:
        return await self.call("editMessageText", chat_id=chat_id, message_id=message_id, text=text, parse_mode="HTML")

    async def answer_callback(self, callback_id: str, text: str | None = None) -> None:
        await self.call("answerCallbackQuery", callback_query_id=callback_id, text=text)

    async def send_document(self, chat_id: int, filename: str, content: bytes, caption: str | None = None) -> dict:
        mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        return await self.call(
            "sendDocument",
            files={"document": (filename, content, mime)},
            chat_id=chat_id,
            caption=caption,
            parse_mode="HTML",
        )


def inline(rows: list[list[tuple[str, str]]]) -> list[list[dict]]:
    """[[("Текст", "data")]] → формат, который хранится в Message.buttons."""
    return [[{"text": t, "data": d} for t, d in row] for row in rows]


def markup(buttons: list[list[dict]] | None) -> dict | None:
    if not buttons:
        return None
    return {"inline_keyboard": [[{"text": b["text"], "callback_data": b["data"]} for b in row] for row in buttons]}


_me_cache: dict[str, str] = {}


async def bot_username() -> str | None:
    """Имя бота для ссылок t.me/…; кэшируется на процесс."""
    s = get_settings()
    if s.telegram_bot_username:
        return s.telegram_bot_username.lstrip("@")
    if not s.telegram_bot_token:
        return None
    if s.telegram_bot_token not in _me_cache:
        api = TelegramApi()
        try:
            _me_cache[s.telegram_bot_token] = (await api.get_me())["username"]
        except TelegramError:
            return None
        finally:
            await api.close()
    return _me_cache[s.telegram_bot_token]
