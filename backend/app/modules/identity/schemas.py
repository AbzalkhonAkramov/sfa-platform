import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

LOGIN_PATTERN = r"^[a-zA-Z0-9._-]{3,64}$"


class LoginIn(BaseModel):
    login: str = Field(max_length=64)
    password: str = Field(max_length=256)


class RefreshIn(BaseModel):
    refresh_token: str | None = Field(None, description="Для мобильного приложения; веб использует cookie")


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int
    refresh_token: str | None = Field(None, description="Только для мобильного клиента (X-Client: mobile)")
    must_change_password: bool = False


class ChangePasswordIn(BaseModel):
    current_password: str = Field(max_length=256)
    new_password: str = Field(max_length=256)


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    login: str
    full_name: str
    phone: str | None
    email: str | None
    role_code: str
    lang: str
    is_active: bool
    must_change_password: bool
    last_login_at: datetime | None
    created_at: datetime


class MeOut(UserOut):
    role_name: str
    permissions: list[str]


def _strip(v: str | None) -> str | None:
    if v is None:
        return None
    v = v.strip()
    return v or None


class UserCreate(BaseModel):
    login: str = Field(pattern=LOGIN_PATTERN)
    full_name: str = Field(min_length=1, max_length=128)
    role_code: str
    phone: str | None = Field(None, max_length=32)
    email: EmailStr | None = None
    lang: str = Field("ru", pattern="^(ru|uz)$")
    password: str | None = Field(None, max_length=256, description="Если не задан — будет сгенерирован временный")

    _s = field_validator("phone", "full_name", mode="before")(_strip)

    @field_validator("email", mode="before")
    @classmethod
    def _empty_email(cls, v: str | None) -> str | None:
        return _strip(v)


class UserUpdate(BaseModel):
    full_name: str | None = Field(None, min_length=1, max_length=128)
    role_code: str | None = None
    phone: str | None = Field(None, max_length=32)
    email: EmailStr | None = None
    lang: str | None = Field(None, pattern="^(ru|uz)$")
    is_active: bool | None = None

    _s = field_validator("phone", "full_name", mode="before")(_strip)

    @field_validator("email", mode="before")
    @classmethod
    def _empty_email(cls, v: str | None) -> str | None:
        return _strip(v)


class UserCreated(BaseModel):
    user: UserOut
    temp_password: str | None = Field(None, description="Показывается один раз")


class UserPage(BaseModel):
    items: list[UserOut]
    total: int


class TempPasswordOut(BaseModel):
    temp_password: str


class RoleOut(BaseModel):
    code: str
    name: str
    users: int


class PermissionNode(BaseModel):
    code: str
    name: str
    children: list["PermissionNode"] = []


class PermissionSet(BaseModel):
    permissions: list[str]


class UserOverrides(BaseModel):
    grant: list[str] = []
    deny: list[str] = []
