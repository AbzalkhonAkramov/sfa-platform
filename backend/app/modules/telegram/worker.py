"""Воркер бота: long polling входящих + отправка очереди уведомлений.

Запуск: `uv run python -m app.modules.telegram.worker` (в Docker — сервис `bot`).
Webhook не нужен: VPS без публичного HTTPS тоже подходит. Запускать ровно один экземпляр.
"""

import asyncio
import logging

from app.core.config import get_settings
from app.core.db import SessionLocal
from app.modules.telegram import bot
from app.modules.telegram.api import TelegramApi, TelegramError

log = logging.getLogger("agentify.telegram")


async def poll_updates(api: TelegramApi, stop: asyncio.Event) -> None:
    offset: int | None = None
    while not stop.is_set():
        try:
            updates = await api.get_updates(offset)
        except TelegramError as e:
            log.warning("getUpdates: %s", e)
            await asyncio.sleep(e.retry_after or 5)
            continue
        for upd in updates:
            offset = upd["update_id"] + 1
            async with SessionLocal() as session:
                try:
                    await bot.handle_update(session, api, upd)
                except Exception:  # одно сломанное сообщение не должно останавливать бота
                    log.exception("update %s", upd.get("update_id"))
                    await session.rollback()


async def send_loop(api: TelegramApi, stop: asyncio.Event, every: float = 3) -> None:
    ticks = 0
    while not stop.is_set():
        try:
            async with SessionLocal() as session:
                await bot.flush_outbox(session, api)
                ticks += 1
                if ticks % 1200 == 0:  # ~раз в час
                    await bot.cleanup(session)
        except Exception:
            log.exception("outbox")
        try:
            await asyncio.wait_for(stop.wait(), timeout=every)
        except TimeoutError:
            pass


async def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # httpx пишет в INFO полный URL запроса, а в нём токен бота — в логи он попадать не должен
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
    if not get_settings().telegram_bot_token:
        # не выходим: иначе Docker будет перезапускать контейнер по кругу
        log.warning("TELEGRAM_BOT_TOKEN не задан — бот выключен (задайте токен и перезапустите сервис)")
        await asyncio.Event().wait()
    api = TelegramApi()
    me = await api.get_me()
    log.info("бот @%s запущен", me.get("username"))
    stop = asyncio.Event()
    try:
        await asyncio.gather(poll_updates(api, stop), send_loop(api, stop))
    finally:
        stop.set()
        await api.close()


if __name__ == "__main__":
    asyncio.run(main())
