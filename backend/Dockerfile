FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.5.11 /uv /bin/uv
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy PYTHONUNBUFFERED=1 PATH="/app/.venv/bin:$PATH"
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
COPY . .
# каталог для тома с фото — владелец app, иначе том создастся от root
RUN useradd -r -u 1000 app && mkdir -p var/media && chown -R app /app
USER app
EXPOSE 8000
# программы из .venv напрямую: `uv run` в рантайме хочет писать кэш, а у пользователя app нет домашней папки
CMD ["sh", "-c", "alembic upgrade head && python -m app.cli sync-access && uvicorn app.main:app --host 0.0.0.0 --port 8000 --proxy-headers"]
