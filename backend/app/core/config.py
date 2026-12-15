from functools import lru_cache

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Настройки из переменных окружения (см. .env.example)."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    env: str = Field("dev", description="dev | test | prod")
    database_url: str = "postgresql+asyncpg://agentify:agentify@localhost:5433/agentify"
    jwt_secret: str = Field(..., min_length=32)
    jwt_issuer: str = "agentify"
    access_ttl_minutes: int = 15
    refresh_ttl_days: int = 30
    cors_origins: list[str] = ["http://localhost:5180"]
    # защита от подбора пароля
    max_failed_logins: int = 5
    lockout_minutes: int = 15
    # файлы (фото визитов); в Docker — том /app/var/media
    media_dir: str = "var/media"
    max_photo_mb: int = 8
    # Telegram-бот; без токена уведомления не ставятся в очередь, воркер не запускается
    telegram_bot_token: str = ""
    telegram_bot_username: str = ""  # необязательно: иначе берётся из getMe
    telegram_api_base: str = "https://api.telegram.org"

    @field_validator("jwt_secret")
    @classmethod
    def _not_placeholder(cls, v: str) -> str:
        if "change-me" in v:
            raise ValueError("JWT_SECRET не задан: сгенерируйте `openssl rand -hex 32` и пропишите в .env")
        return v

    @property
    def is_prod(self) -> bool:
        return self.env == "prod"


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
