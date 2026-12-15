from fastapi import APIRouter, Header, Request, Response

from app.core.config import get_settings
from app.core.deps import CurrentUser, Session, client_ip
from app.core.errors import bad_request, unauthorized
from app.core.security import hash_password, hash_refresh_token, password_problem, verify_password
from app.modules.identity import service
from app.modules.identity.catalog import ROLES
from app.modules.identity.schemas import ChangePasswordIn, LoginIn, MeOut, RefreshIn, TokenOut, UserOut
from app.modules.system.audit import audit

router = APIRouter(prefix="/auth", tags=["auth"])
COOKIE = "agentify_rt"
COOKIE_PATH = "/api/auth"


def _is_mobile(x_client: str | None) -> bool:
    return (x_client or "").lower() == "mobile"


def _set_cookie(resp: Response, raw: str) -> None:
    s = get_settings()
    resp.set_cookie(
        COOKIE,
        raw,
        max_age=s.refresh_ttl_days * 86400,
        httponly=True,
        secure=s.is_prod,
        samesite="strict",
        path=COOKIE_PATH,
    )


def _out(resp: Response, access: str, ttl: int, raw: str, mobile: bool, must_change: bool) -> TokenOut:
    if mobile:
        return TokenOut(access_token=access, expires_in=ttl, refresh_token=raw, must_change_password=must_change)
    _set_cookie(resp, raw)
    return TokenOut(access_token=access, expires_in=ttl, must_change_password=must_change)


@router.post("/login", response_model=TokenOut)
async def login(
    body: LoginIn, request: Request, response: Response, session: Session, x_client: str | None = Header(None)
):
    user = await service.authenticate(session, body.login, body.password)
    ip = client_ip(request)
    access, ttl, raw = await service.issue_tokens(session, user, user_agent=request.headers.get("user-agent"), ip=ip)
    audit(session, user_id=user.id, entity="user", entity_id=user.id, action="login", ip=ip)
    await session.commit()
    return _out(response, access, ttl, raw, _is_mobile(x_client), user.must_change_password)


@router.post("/refresh", response_model=TokenOut)
async def refresh(
    request: Request,
    response: Response,
    session: Session,
    body: RefreshIn | None = None,
    x_client: str | None = Header(None),
):
    raw = (body.refresh_token if body else None) or request.cookies.get(COOKIE)
    if not raw:
        raise unauthorized("Сессия истекла, войдите снова")
    user, access, ttl, new_raw = await service.rotate_refresh(
        session, raw, user_agent=request.headers.get("user-agent"), ip=client_ip(request)
    )
    await session.commit()
    return _out(response, access, ttl, new_raw, _is_mobile(x_client), user.must_change_password)


@router.post("/logout", status_code=204)
async def logout(request: Request, response: Response, session: Session, body: RefreshIn | None = None):
    raw = (body.refresh_token if body else None) or request.cookies.get(COOKIE)
    if raw:
        await service.revoke_refresh(session, raw)
        await session.commit()
    response.delete_cookie(COOKIE, path=COOKIE_PATH)


@router.get("/me", response_model=MeOut)
async def me(user: CurrentUser, session: Session):
    perms = sorted(await service.effective_permissions(session, user))
    return MeOut(
        **UserOut.model_validate(user).model_dump(),
        role_name=ROLES.get(user.role_code, user.role_code),
        permissions=perms,
    )


@router.post("/change-password", status_code=204)
async def change_password(body: ChangePasswordIn, request: Request, session: Session, user: CurrentUser):
    if not verify_password(body.current_password, user.password_hash):
        raise bad_request("wrong_password", "Текущий пароль указан неверно")
    if problem := password_problem(body.new_password):
        raise bad_request("weak_password", problem)
    if body.new_password == body.current_password:
        raise bad_request("same_password", "Новый пароль совпадает с текущим")
    user.password_hash = hash_password(body.new_password)
    user.must_change_password = False
    raw = request.cookies.get(COOKIE)
    await service.revoke_all(session, user.id, except_hash=hash_refresh_token(raw) if raw else None)
    audit(session, user_id=user.id, entity="user", entity_id=user.id, action="change_password", ip=client_ip(request))
    await session.commit()
