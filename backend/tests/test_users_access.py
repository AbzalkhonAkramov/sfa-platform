from tests.conftest import login


async def make_user(client, admin, **kw) -> dict:
    body = {"login": "cashier1", "full_name": "Кассир Тестовый", "role_code": "cashier", **kw}
    r = await client.post("/api/users", headers=admin, json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def test_create_user_with_temp_password_must_change(client, admin):
    created = await make_user(client, admin)
    temp = created["temp_password"]
    assert temp and created["user"]["must_change_password"]
    tok = await login(client, "cashier1", temp)
    h = {"Authorization": f"Bearer {tok['access_token']}"}
    assert tok["must_change_password"] is True
    # до смены пароля защищённые разделы закрыты, /me доступен
    r = await client.get("/api/users", headers=h)
    assert r.status_code == 403 and r.json()["detail"]["code"] == "password_change_required"
    assert (await client.get("/api/auth/me", headers=h)).status_code == 200
    assert (
        await client.post(
            "/api/auth/change-password", headers=h, json={"current_password": temp, "new_password": "Kassa2026x"}
        )
    ).status_code == 204


async def test_duplicate_login_case_insensitive(client, admin):
    await make_user(client, admin)
    r = await client.post(
        "/api/users", headers=admin, json={"login": "Cashier1", "full_name": "X", "role_code": "cashier"}
    )
    assert r.status_code == 409


async def test_validation(client, admin):
    r = await client.post("/api/users", headers=admin, json={"login": "a b", "full_name": "X", "role_code": "cashier"})
    assert r.status_code == 422
    r = await client.post("/api/users", headers=admin, json={"login": "abc", "full_name": "X", "role_code": "nobody"})
    assert r.json()["detail"]["code"] == "unknown_role"


async def test_list_search_filter(client, admin):
    await make_user(client, admin)
    await make_user(client, admin, login="agent1", full_name="Агент Первый", role_code="agent")
    r = (await client.get("/api/users", headers=admin, params={"role": "agent"})).json()
    assert r["total"] == 1 and r["items"][0]["login"] == "agent1"
    r = (await client.get("/api/users", headers=admin, params={"search": "касс"})).json()
    assert [u["login"] for u in r["items"]] == ["cashier1"]


async def test_cashier_cannot_manage_users(client, admin):
    await make_user(client, admin, password="Kassa2026x")
    # must_change_password снимаем через смену пароля
    tok = await login(client, "cashier1", "Kassa2026x")
    h = {"Authorization": f"Bearer {tok['access_token']}"}
    await client.post(
        "/api/auth/change-password", headers=h, json={"current_password": "Kassa2026x", "new_password": "Kassa2027y"}
    )
    assert (await client.get("/api/users", headers=h)).status_code == 403
    me = (await client.get("/api/auth/me", headers=h)).json()
    assert "finance.payments_confirm" in me["permissions"] and "settings.users" not in me["permissions"]


async def test_deactivate_revokes_sessions(client, admin):
    u = (await make_user(client, admin, password="Kassa2026x"))["user"]
    tok = await login(client, "cashier1", "Kassa2026x", mobile=True)
    r = await client.patch(f"/api/users/{u['id']}", headers=admin, json={"is_active": False})
    assert r.status_code == 200 and r.json()["is_active"] is False
    assert (await client.post("/api/auth/refresh", json={"refresh_token": tok["refresh_token"]})).status_code == 401
    assert (
        await client.post("/api/auth/login", json={"login": "cashier1", "password": "Kassa2026x"})
    ).status_code == 401


async def test_cannot_remove_last_admin(client, admin):
    me = (await client.get("/api/auth/me", headers=admin)).json()
    r = await client.patch(f"/api/users/{me['id']}", headers=admin, json={"role_code": "manager"})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "last_admin"


async def test_reset_password(client, admin):
    u = (await make_user(client, admin, password="Kassa2026x"))["user"]
    temp = (await client.post(f"/api/users/{u['id']}/reset-password", headers=admin)).json()["temp_password"]
    assert (
        await client.post("/api/auth/login", json={"login": "cashier1", "password": "Kassa2026x"})
    ).status_code == 401
    await login(client, "cashier1", temp)


async def test_role_permissions_and_overrides(client, admin):
    perms = (await client.get("/api/access/permissions", headers=admin)).json()
    assert {g["code"] for g in perms} >= {"orders", "finance", "settings"}
    r = await client.put(
        "/api/access/roles/cashier/permissions", headers=admin, json={"permissions": ["finance.payments"]}
    )
    assert r.json()["permissions"] == ["finance.payments"]
    assert (
        await client.put("/api/access/roles/cashier/permissions", headers=admin, json={"permissions": ["bogus.x"]})
    ).status_code == 422
    assert (
        await client.put("/api/access/roles/admin/permissions", headers=admin, json={"permissions": []})
    ).status_code == 422

    u = (await make_user(client, admin, password="Kassa2026x"))["user"]
    r = await client.put(
        f"/api/access/users/{u['id']}/overrides",
        headers=admin,
        json={"grant": ["reports.export"], "deny": ["finance.payments"]},
    )
    assert r.status_code == 200
    tok = await login(client, "cashier1", "Kassa2026x")
    me = (await client.get("/api/auth/me", headers={"Authorization": f"Bearer {tok['access_token']}"})).json()
    assert me["permissions"] == ["reports.export"]
    roles = {r["code"]: r["users"] for r in (await client.get("/api/access/roles", headers=admin)).json()}
    assert roles["cashier"] == 1 and roles["admin"] == 1


async def test_audit_written_without_secrets(client, admin):
    await make_user(client, admin, password="Kassa2026x")
    from sqlalchemy import select

    from app.core.db import SessionLocal
    from app.modules.system.models import AuditLog

    async with SessionLocal() as s:
        rows = (await s.scalars(select(AuditLog).where(AuditLog.action == "create"))).all()
    assert len(rows) == 1 and rows[0].after["login"] == "cashier1"
    assert "password" not in rows[0].after and "password_hash" not in rows[0].after
