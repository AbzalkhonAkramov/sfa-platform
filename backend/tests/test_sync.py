import uuid

from tests.conftest import login
from tests.test_finance import box
from tests.test_orders import world


async def agent_login(client, admin, w):
    """Логин агента из world(): даём ему вход и закрепляем клиента на понедельник и четверг."""
    r = await client.patch(f"/api/employees/{w['ag']['id']}", headers=admin, json={"login": "agent1"})
    temp = r.json()["temp_password"]
    tok = await login(client, "agent1", temp, mobile=True)
    assert tok["refresh_token"]  # мобильный клиент получает refresh в теле ответа
    h = {"Authorization": f"Bearer {tok['access_token']}"}
    await client.post(
        "/api/auth/change-password", headers=h, json={"current_password": temp, "new_password": "Agent2027y"}
    )
    tok = await login(client, "agent1", "Agent2027y", mobile=True)
    asg = [{"slot": 1, "employee_id": w["ag"]["id"], "weekdays": [1, 4]}]
    assert (
        await client.patch(f"/api/clients/{w['c']['id']}", headers=admin, json={"assignments": asg})
    ).status_code == 200
    return {"Authorization": f"Bearer {tok['access_token']}"}


async def test_pull_push_idempotent(client, admin):
    w = await world(client, admin)
    h = await agent_login(client, admin, w)
    data = (await client.get("/api/sync/pull", headers=h)).json()
    assert data["me"]["employee_id"] == w["ag"]["id"] and "orders.create" in data["me"]["permissions"]
    assert [c["id"] for c in data["clients"]] == [w["c"]["id"]] and data["clients"][0]["weekdays"] == [1, 4]
    prod = next(p for p in data["products"] if p["id"] == w["p"]["id"])
    assert prod["prices"] == {w["sale"]["id"]: 1000.0}
    assert {s["product_id"]: s["available"] for s in data["stock"]} == {w["p"]["id"]: 10.0}
    assert [x["id"] for x in data["warehouses"]] == [w["wh"]["id"]]
    assert {r["name"] for r in data["refs"]["return_reason"]} == {"Брак"}
    assert data["config"]["visit"]["geofence_m"] == 250

    oid = str(uuid.uuid4())
    body = {
        "id": oid,
        "client_id": w["c"]["id"],
        "source": "mobile",
        "lines": [{"product_id": w["p"]["id"], "qty": "2"}],
    }
    r1 = await client.post("/api/orders", headers=h, json=body)
    r2 = await client.post("/api/orders", headers=h, json=body)  # повтор после обрыва связи
    assert r1.status_code == 201 and r2.status_code == 201 and r1.json()["id"] == r2.json()["id"] == oid
    assert r1.json()["agent_id"] == w["ag"]["id"] and r1.json()["number"] == r2.json()["number"]
    assert (await client.get("/api/orders", headers=admin)).json()["total"] == 1
    # чужой UUID занять нельзя
    assert (await client.post("/api/orders", headers=admin, json=body)).status_code == 409

    await box(client, admin)
    pid = str(uuid.uuid4())
    pay = {"id": pid, "client_id": w["c"]["id"], "order_id": oid, "amount": "1500", "source": "mobile"}
    p1 = await client.post("/api/payments", headers=h, json=pay)
    p2 = await client.post("/api/payments", headers=h, json=pay)
    assert p1.status_code == 201 and p1.json()["id"] == p2.json()["id"] == pid and p1.json()["status"] == "unconfirmed"

    data = (await client.get("/api/sync/pull", headers=h)).json()
    assert [o["id"] for o in data["orders"]] == [oid] and data["orders"][0]["lines"][0]["qty"] == 2.0
    assert [p["id"] for p in data["payments"]] == [pid]
    assert {s["product_id"]: s["available"] for s in data["stock"]} == {w["p"]["id"]: 8.0}  # резерв заказа
    st = {"device_id": "dev-1", "device": "Pixel", "app_version": "0.2.0", "pending": 0}
    assert (await client.post("/api/sync/status", headers=h, json=st)).status_code == 204
    devs = (await client.get("/api/sync/devices", headers=admin)).json()
    assert devs[0]["employee_id"] == w["ag"]["id"] and devs[0]["app_version"] == "0.2.0"


async def test_config_override_and_non_agent(client, admin):
    w = await world(client, admin, stock_qty=0)
    assert (await client.get("/api/sync/pull", headers=admin)).json()["detail"]["code"] == "not_agent"
    r = await client.put("/api/sync/config", headers=admin, json={"config": {"order": {"min_sum": 50000}}})
    assert (
        r.json()["effective"]["order"]["min_sum"] == 50000
        and r.json()["effective"]["order"]["comment_required"] is False
    )
    await client.put(
        "/api/sync/config",
        headers=admin,
        json={"employee_id": w["ag"]["id"], "config": {"order": {"comment_required": True}}},
    )
    assert (await client.put("/api/sync/config", headers=admin, json={"config": {"x": {}}})).status_code == 400
    h = await agent_login(client, admin, w)
    cfg = (await client.get("/api/sync/pull", headers=h)).json()["config"]["order"]
    assert cfg["min_sum"] == 50000 and cfg["comment_required"] is True
    assert (await client.get("/api/sync/config", headers=h)).status_code == 403


async def test_mobile_new_client(client, admin):
    import uuid as _uuid

    w = await world(client, admin)
    h = await agent_login(client, admin, w)
    first = (await client.get(f"/api/clients/{w['c']['id']}", headers=admin)).json()
    cid = str(_uuid.uuid4())
    body = {
        "id": cid,
        "name": "Новая точка",
        "territory_id": first["territory_id"],
        "category_id": first["category_id"],
        "phone": "+998000000000",
        "lat": 41.3,
        "lng": 69.2,
        "weekdays": [2, 5, 5],
    }
    no_gps = {**body, "id": str(_uuid.uuid4()), "lat": None, "lng": None}
    assert (await client.post("/api/sync/clients", headers=h, json=no_gps)).json()["detail"][
        "code"
    ] == "location_required"
    r1 = await client.post("/api/sync/clients", headers=h, json=body)
    r2 = await client.post("/api/sync/clients", headers=h, json=body)
    assert r1.status_code == 201 and r2.status_code == 201
    c = r1.json()
    assert c["id"] == cid and c["status"] == "pending" and c["weekdays"] == [2, 5] and c["code"].startswith("C-")
    assert r2.json()["code"] == c["code"]  # не дубль
    # закреплён за агентом и приходит в pull
    assert cid in [x["id"] for x in (await client.get("/api/sync/pull", headers=h)).json()["clients"]]
    # заказ на неподтверждённого клиента сразу в работе, с замечанием
    o = await client.post(
        "/api/orders", headers=h, json={"client_id": cid, "lines": [{"product_id": w["p"]["id"], "qty": "1"}]}
    )
    assert o.json()["status"] == "new" and "Клиент не подтверждён" in o.json()["violations"]
    # чужой id
    assert (await client.post("/api/sync/clients", headers=admin, json=body)).status_code in (403, 409)
    # можно отключить в настройках приложения
    await client.put("/api/sync/config", headers=admin, json={"config": {"client": {"can_create": False}}})
    other = {**body, "id": str(_uuid.uuid4())}
    assert (await client.post("/api/sync/clients", headers=h, json=other)).json()["detail"][
        "code"
    ] == "client_create_disabled"
