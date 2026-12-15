# Agentify — сервер

FastAPI + PostgreSQL 16 (PostGIS), модульный монолит. Модули: `app/modules/<модуль>` со своей схемой БД.

## Запуск для разработки

```bash
cp backend/.env.example backend/.env       # пропишите JWT_SECRET: openssl rand -hex 32
docker compose up -d db                    # база на 127.0.0.1:5433
cd backend
uv sync
uv run alembic upgrade head
uv run python -m app.cli sync-access       # роли и права из каталога
uv run python -m app.cli create-admin      # первый администратор (пароль вводится скрыто)
uv run uvicorn app.main:app --reload --port 8000
```

Веб (`web/`, `npm run dev`) проксирует `/api` на `:8000`. Если сервер не запущен, веб открывается в демо-режиме на вымышленных данных.
Документация API: http://localhost:8000/api/docs

## Тесты

```bash
uv run pytest        # нужна запущенная база (docker compose up -d db), используется agentify_test
uv run ruff check .
```

## Что уже есть

- Вход по логину и паролю: короткий access-токен (15 мин) + refresh-токен с ротацией.
  Веб получает refresh в httpOnly-cookie, мобильное приложение (`X-Client: mobile`) — в ответе.
  Повторное использование старого refresh-токена завершает все сессии пользователя.
- Блокировка на 15 минут после 5 неверных паролей, одинаковый ответ для неверного логина и пароля.
- Пользователи: создание с временным паролем (обязательная смена при первом входе), поиск, фильтры,
  деактивация (сеансы завершаются), сброс пароля, защита последнего администратора.
- Роли и дерево прав (`app/modules/identity/catalog.py`), права ролей и персональные исключения.
- Журнал действий `system.audit_log` (без паролей и хэшей).

Не сделано: вход с кодом из Telegram (2FA) — вместе с Telegram-ботом.
