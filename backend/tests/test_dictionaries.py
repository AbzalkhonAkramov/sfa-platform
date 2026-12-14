import uuid

from tests.conftest import login


async def ref(client, h, kind, name, **kw):
    r = await client.post(f"/api/ref/{kind}", headers=h, json={"name": name, **kw})
    assert r.status_code == 201, r.text
    return r.json()


async def test_flat_dictionary_crud(client, admin):
    a = await ref(client, admin, "unit", "шт", code="1")
    assert (await client.post("/api/ref/unit", headers=admin, json={"name": "ШТ"})).json()["detail"][
        "code"
    ] == "duplicate_name"
    assert (await client.post("/api/ref/unit", headers=admin, json={"name": "кг", "code": "1"})).json()["detail"][
        "code"
    ] == "duplicate_code"
    r = await client.patch(f"/api/ref/unit/{a['id']}", headers=admin, json={"name": "штука", "is_active": False})
    assert r.json()["name"] == "штука" and r.json()["is_active"] is False
    assert [x["name"] for x in (await client.get("/api/ref/unit", headers=admin, params={"active": False})).json()] == [
        "штука"
    ]
    assert (await client.delete(f"/api/ref/unit/{a['id']}", headers=admin)).status_code == 204
    assert (await client.get("/api/ref/nope", headers=admin)).status_code == 404


async def test_extra_validated(client, admin):
    pt = await ref(client, admin, "price_type", "Продажа", extra={"kind": "sale"})
    assert pt["extra"] == {"kind": "sale", "manual": False, "description": None}
    r = await client.post("/api/ref/price_type", headers=admin, json={"name": "X", "extra": {"kind": "rent"}})
    assert r.status_code == 422
    r = await client.post("/api/ref/unit", headers=admin, json={"name": "X", "extra": {"foo": 1}})
    assert r.json()["detail"]["code"] == "invalid_extra"
    tag = await ref(client, admin, "tag", "VIP", extra={"scope": "client", "color": "#112233"})
    r = await client.patch(f"/api/ref/tag/{tag['id']}", headers=admin, json={"extra": {"color": "#445566"}})
    assert r.json()["extra"] == {"scope": "client", "color": "#445566"}


async def test_tree_and_cycles(client, admin):
    root = await ref(client, admin, "territory", "Область")
    child = await ref(client, admin, "territory", "Город", parent_id=root["id"])
    await ref(client, admin, "territory", "Город")  # то же имя на другом уровне — можно
    r = await client.patch(f"/api/ref/territory/{root['id']}", headers=admin, json={"parent_id": child["id"]})
    assert r.json()["detail"]["code"] == "cycle"
    assert (await client.delete(f"/api/ref/territory/{root['id']}", headers=admin)).json()["detail"]["code"] == "in_use"
    r = await client.post("/api/ref/unit", headers=admin, json={"name": "x", "parent_id": root["id"]})
    assert r.json()["detail"]["code"] == "no_tree"


async def test_dictionary_permissions(client, admin):
    await client.post(
        "/api/users",
        headers=admin,
        json={"login": "agent1", "full_name": "А", "role_code": "agent", "password": "Agent2026x"},
    )
    tok = await login(client, "agent1", "Agent2026x")
    h = {"Authorization": f"Bearer {tok['access_token']}"}
    await client.post(
        "/api/auth/change-password", headers=h, json={"current_password": "Agent2026x", "new_password": "Agent2027y"}
    )
    assert (await client.get("/api/ref/unit", headers=h)).status_code == 200
    assert (await client.post("/api/ref/unit", headers=h, json={"name": "x"})).status_code == 403


async def setup_catalog(client, h):
    cat = await ref(client, h, "product_category", "Стирка")
    sale = await ref(client, h, "price_type", "Продажа", extra={"kind": "sale"})
    cost = await ref(client, h, "price_type", "Закуп", extra={"kind": "purchase"})
    return cat, sale, cost


async def test_products_barcodes_and_auto_code(client, admin):
    cat, *_ = await setup_catalog(client, admin)
    r = await client.post(
        "/api/products",
        headers=admin,
        json={
            "name": "Гель 1 л",
            "category_id": cat["id"],
            "pcs_in_block": 6,
            "barcodes": ["4780000000017", " 4780000000017 "],
        },
    )
    assert r.status_code == 201, r.text
    p = r.json()
    assert p["code"] == "00001" and p["barcodes"] == ["4780000000017"] and p["prices"] == {}
    r = await client.post(
        "/api/products",
        headers=admin,
        json={"name": "Гель 2 л", "category_id": cat["id"], "barcodes": ["4780000000017"]},
    )
    assert r.json()["detail"]["code"] == "barcode_taken"
    r = await client.post("/api/products", headers=admin, json={"name": "X", "category_id": str(uuid.uuid4())})
    assert r.json()["detail"]["code"] == "bad_reference"
    found = (await client.get("/api/products", headers=admin, params={"barcode": "4780000000017"})).json()
    assert found["total"] == 1
    r = await client.patch(f"/api/products/{p['id']}", headers=admin, json={"code": "", "barcodes": []})
    assert r.json()["code"] == "00001" and r.json()["barcodes"] == []


async def test_price_lists_effective_dates(client, admin):
    cat, sale, _ = await setup_catalog(client, admin)
    p = (await client.post("/api/products", headers=admin, json={"name": "Гель", "category_id": cat["id"]})).json()
    r = await client.post(
        "/api/price-lists",
        headers=admin,
        json={
            "price_type_id": sale["id"],
            "effective_from": "2026-01-01T00:00:00Z",
            "items": [{"product_id": p["id"], "price": "10000"}],
        },
    )
    assert r.status_code == 201 and r.json()["items_count"] == 1
    await client.post(
        "/api/price-lists",
        headers=admin,
        json={
            "price_type_id": sale["id"],
            "effective_from": "2026-06-01T00:00:00Z",
            "items": [{"product_id": p["id"], "price": "12000"}],
        },
    )
    await client.post(
        "/api/price-lists",
        headers=admin,
        json={
            "price_type_id": sale["id"],
            "effective_from": "2099-01-01T00:00:00Z",
            "items": [{"product_id": p["id"], "price": "99000"}],
        },
    )
    cur = (await client.get("/api/prices/current", headers=admin, params={"price_type_id": sale["id"]})).json()
    assert cur == [{"product_id": p["id"], "price": "12000.00"}]
    old = (
        await client.get(
            "/api/prices/current", headers=admin, params={"price_type_id": sale["id"], "at": "2026-03-01T00:00:00Z"}
        )
    ).json()
    assert old[0]["price"] == "10000.00"
    assert (await client.get(f"/api/products/{p['id']}", headers=admin)).json()["prices"] == {sale["id"]: "12000.00"}
    hist = (await client.get("/api/price-lists", headers=admin, params={"price_type_id": sale["id"]})).json()
    assert len(hist) == 3 and hist[0]["created_by_name"]
    bad = await client.post(
        "/api/price-lists",
        headers=admin,
        json={"price_type_id": sale["id"], "items": [{"product_id": p["id"], "price": "-1"}]},
    )
    assert bad.status_code == 422


async def test_employees_with_login_and_deactivation(client, admin):
    sv = (
        await client.post("/api/employees", headers=admin, json={"kind": "supervisor", "full_name": "Супервайзер"})
    ).json()
    r = await client.post(
        "/api/employees",
        headers=admin,
        json={
            "kind": "agent",
            "full_name": "Агент Один",
            "code": "A-1",
            "supervisor_id": sv["id"],
            "login": "agent.one",
        },
    )
    assert r.status_code == 201, r.text
    ag = r.json()
    assert ag["login"] == "agent.one" and ag["temp_password"]
    tok = await login(client, "agent.one", ag["temp_password"])
    assert tok["must_change_password"]
    me = (await client.get("/api/auth/me", headers={"Authorization": f"Bearer {tok['access_token']}"})).json()
    assert me["role_code"] == "agent"
    assert (await client.get(f"/api/employees/{ag['id']}", headers=admin)).json()["temp_password"] is None
    r = await client.post(
        "/api/employees", headers=admin, json={"kind": "agent", "full_name": "X", "supervisor_id": ag["id"]}
    )
    assert r.json()["detail"]["code"] == "bad_supervisor"
    r = await client.post("/api/employees", headers=admin, json={"kind": "agent", "full_name": "Y", "code": "A-1"})
    assert r.status_code == 409
    await client.patch(f"/api/employees/{ag['id']}", headers=admin, json={"is_active": False})
    assert (
        await client.post("/api/auth/login", json={"login": "agent.one", "password": ag["temp_password"]})
    ).status_code == 401
    lst = (await client.get("/api/employees", headers=admin, params={"kind": "agent"})).json()
    assert lst["total"] == 1


async def test_clients_assignments_filters(client, admin):
    ter = await ref(client, admin, "territory", "Чуст")
    cat = await ref(client, admin, "client_category", "Магазин")
    ag = (await client.post("/api/employees", headers=admin, json={"kind": "agent", "full_name": "Агент"})).json()
    ex = (
        await client.post("/api/employees", headers=admin, json={"kind": "expeditor", "full_name": "Экспедитор"})
    ).json()
    body = {
        "name": "Магазин №1",
        "territory_id": ter["id"],
        "category_id": cat["id"],
        "expeditor_id": ex["id"],
        "credit_limit": "5000000",
        "assignments": [{"slot": 1, "employee_id": ag["id"], "weekdays": [3, 1, 1]}],
    }
    r = await client.post("/api/clients", headers=admin, json=body)
    assert r.status_code == 201, r.text
    c = r.json()
    assert c["code"] == "C-00001" and c["assignments"][0]["weekdays"] == [1, 3] and c["balance"] == "0"
    await client.post("/api/clients", headers=admin, json={**body, "name": "Магазин №2", "assignments": []})
    assert (await client.get("/api/clients", headers=admin, params={"employee_id": ag["id"]})).json()["total"] == 1
    assert (await client.get("/api/clients", headers=admin, params={"weekday": 3})).json()["total"] == 1
    assert (await client.get("/api/clients", headers=admin, params={"q": "№2"})).json()["total"] == 1
    r = await client.post(
        "/api/clients", headers=admin, json={**body, "assignments": [{"slot": 1, "employee_id": ex["id"]}]}
    )
    assert r.json()["detail"]["code"] == "bad_agent"
    r = await client.post("/api/clients", headers=admin, json={**body, "expeditor_id": ag["id"]})
    assert r.json()["detail"]["code"] == "bad_expeditor"
    r = await client.post("/api/clients", headers=admin, json={**body, "inn": "12ab"})
    assert r.status_code == 422
    r = await client.patch(f"/api/clients/{c['id']}", headers=admin, json={"assignments": [], "status": "pending"})
    assert r.json()["assignments"] == [] and r.json()["status"] == "pending"


async def test_warehouses_suppliers_company(client, admin):
    td = await ref(client, admin, "trade_direction", "Направление 1")
    w = (
        await client.post("/api/warehouses", headers=admin, json={"name": "Основной", "trade_direction_id": td["id"]})
    ).json()
    assert w["kind"] == "main"
    assert (await client.post("/api/warehouses", headers=admin, json={"name": "основной"})).status_code == 409
    assert (await client.delete(f"/api/ref/trade_direction/{td['id']}", headers=admin)).json()["detail"][
        "code"
    ] == "in_use"
    s = await client.post("/api/suppliers", headers=admin, json={"name": "Поставщик", "inn": "123456789"})
    assert s.status_code == 201
    assert (await client.post("/api/suppliers", headers=admin, json={"name": "П2", "inn": "12"})).status_code == 422
    assert (await client.get("/api/company", headers=admin)).json() is None
    r = await client.put(
        "/api/company",
        headers=admin,
        json={"name": "Компания", "vat_rate": "12", "settings": {"app_url": "https://example.com"}},
    )
    assert r.status_code == 200 and r.json()["settings"]["app_url"] == "https://example.com"
    assert (await client.get("/api/company", headers=admin)).json()["name"] == "Компания"
