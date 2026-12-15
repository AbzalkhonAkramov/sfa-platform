from sqlalchemy import text

from app.core.db import engine
from tests.conftest import ADMIN_PASSWORD, login


async def test_health(client):
    assert (await client.get("/api/health")).json() == {"status": "ok"}


async def test_login_sets_httponly_cookie_and_me(client):
    r = await client.post("/api/auth/login", json={"login": "ADMIN", "password": ADMIN_PASSWORD})
    assert r.status_code == 200
    assert r.json()["refresh_token"] is None
    cookie = r.headers["set-cookie"]
    assert "agentify_rt=" in cookie and "HttpOnly" in cookie and "SameSite=strict" in cookie
    me = await client.get("/api/auth/me", headers={"Authorization": f"Bearer {r.json()['access_token']}"})
    assert me.status_code == 200
    assert me.json()["role_code"] == "admin"
    assert "settings.users" in me.json()["permissions"]


async def test_wrong_password_and_unknown_login_same_message(client):
    a = await client.post("/api/auth/login", json={"login": "admin", "password": "nope"})
    b = await client.post("/api/auth/login", json={"login": "ghost", "password": "nope"})
    assert a.status_code == b.status_code == 401
    assert a.json() == b.json()


async def test_lockout_after_failed_attempts(client):
    for _ in range(5):
        await client.post("/api/auth/login", json={"login": "admin", "password": "wrong"})
    r = await client.post("/api/auth/login", json={"login": "admin", "password": ADMIN_PASSWORD})
    assert r.status_code == 423


async def test_refresh_rotation_and_reuse_detection(client):
    tok = await login(client, "admin", ADMIN_PASSWORD, mobile=True)
    first = tok["refresh_token"]
    r = await client.post("/api/auth/refresh", json={"refresh_token": first}, headers={"X-Client": "mobile"})
    assert r.status_code == 200
    second = r.json()["refresh_token"]
    assert second and second != first
    # сразу после обновления (две вкладки одновременно) — мягкий отказ, сессии живы
    r = await client.post("/api/auth/refresh", json={"refresh_token": first})
    assert r.status_code == 401 and r.json()["detail"]["code"] == "refresh_race"
    # позже повторное использование старого токена — вероятная кража: завершаются все сессии
    async with engine.begin() as c:
        await c.execute(text("UPDATE identity.refresh_token SET rotated_at = rotated_at - interval '1 minute'"))
    r = await client.post("/api/auth/refresh", json={"refresh_token": first})
    assert r.status_code == 401 and r.json()["detail"]["code"] == "unauthorized"
    assert (await client.post("/api/auth/refresh", json={"refresh_token": second})).status_code == 401


async def test_refresh_via_cookie(client):
    await login(client, "admin", ADMIN_PASSWORD)
    r = await client.post("/api/auth/refresh")
    assert r.status_code == 200 and r.json()["access_token"]


async def test_logout_revokes(client):
    tok = await login(client, "admin", ADMIN_PASSWORD, mobile=True)
    assert (await client.post("/api/auth/logout", json={"refresh_token": tok["refresh_token"]})).status_code == 204
    assert (await client.post("/api/auth/refresh", json={"refresh_token": tok["refresh_token"]})).status_code == 401


async def test_protected_requires_token(client):
    assert (await client.get("/api/users")).status_code == 401
    assert (await client.get("/api/users", headers={"Authorization": "Bearer garbage"})).status_code == 401


async def test_change_password(client, admin):
    r = await client.post(
        "/api/auth/change-password", headers=admin, json={"current_password": "bad", "new_password": "Newpass123"}
    )
    assert r.status_code == 422 and r.json()["detail"]["code"] == "wrong_password"
    r = await client.post(
        "/api/auth/change-password", headers=admin, json={"current_password": ADMIN_PASSWORD, "new_password": "short"}
    )
    assert r.json()["detail"]["code"] == "weak_password"
    r = await client.post(
        "/api/auth/change-password",
        headers=admin,
        json={"current_password": ADMIN_PASSWORD, "new_password": "Newpass123"},
    )
    assert r.status_code == 204
    await login(client, "admin", "Newpass123")
