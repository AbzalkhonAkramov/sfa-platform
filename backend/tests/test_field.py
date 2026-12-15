import uuid
from datetime import UTC, datetime, timedelta

from tests.test_dictionaries import ref
from tests.test_orders import world
from tests.test_sync import agent_login

JPEG = b"\xff\xd8\xff\xe0" + b"0" * 200  # содержимое не разбирается сервером


async def setup(client, admin):
    w = await world(client, admin)
    # координаты точки (вымышленные)
    await client.patch(f"/api/clients/{w['c']['id']}", headers=admin, json={"lat": "41.311100", "lng": "69.279700"})
    h = await agent_login(client, admin, w)
    return w, h


def visit_body(w, minutes=10, lat=41.3112, lng=69.2798, **kw):
    start = datetime.now(UTC) - timedelta(minutes=minutes)
    return {
        "id": str(uuid.uuid4()),
        "client_id": w["c"]["id"],
        "started_at": start.isoformat(),
        "ended_at": datetime.now(UTC).isoformat(),
        "start_lat": lat,
        "start_lng": lng,
        **kw,
    }


async def test_visit_geofence_orders_and_idempotency(client, admin):
    w, h = await setup(client, admin)
    v = visit_body(w)
    order = {
        "id": str(uuid.uuid4()),
        "client_id": w["c"]["id"],
        "visit_id": v["id"],
        "source": "mobile",
        "lines": [{"product_id": w["p"]["id"], "qty": "2"}],
    }
    assert (await client.post("/api/orders", headers=h, json=order)).status_code == 201  # заказ пришёл раньше визита
    r1 = await client.post("/api/field/visits", headers=h, json=v)
    r2 = await client.post("/api/field/visits", headers=h, json=v)
    assert r1.status_code == 201 and r2.status_code == 201 and r1.json()["id"] == r2.json()["id"]
    out = r1.json()
    assert out["in_zone"] is True and out["distance_m"] < 50 and out["geofence_m"] == 250
    assert out["result"] == "order" and out["orders"] == 1 and out["duration_min"] == 10

    reason = await ref(client, admin, "reject_reason", "Закрыто")
    far = visit_body(w, lat=41.35, lng=69.30, reject_reason_id=reason["id"])
    out = (await client.post("/api/field/visits", headers=h, json=far)).json()
    assert out["in_zone"] is False and out["distance_m"] > 4000 and out["result"] == "refusal"

    bad = visit_body(w)
    bad["ended_at"] = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    assert (await client.post("/api/field/visits", headers=h, json=bad)).status_code == 422
    assert (await client.post("/api/field/visits", headers=admin, json=visit_body(w))).json()["detail"][
        "code"
    ] == "not_agent"

    lst = (await client.get("/api/field/visits", headers=admin)).json()
    assert len(lst) == 2
    one = (await client.get(f"/api/field/visits/{v['id']}", headers=admin)).json()
    assert [o["id"] for o in one["order_list"]] == [order["id"]]
    pulled = (await client.get("/api/sync/pull", headers=h)).json()
    assert {x["id"] for x in pulled["visits"]} == {v["id"], far["id"]}
    assert pulled["orders"][0]["visit_id"] == v["id"]

    today = datetime.now().date().isoformat()
    s = (await client.get("/api/field/summary", headers=admin, params={"date_from": today, "date_to": today})).json()
    row = next(x for x in s if x["agent_id"] == w["ag"]["id"])
    assert (
        row["visits"] == 2
        and row["orders"] == 1
        and row["refusals"] == 1
        and row["in_zone"] == 1
        and row["out_zone"] == 1
    )
    # план: клиент закреплён на Пн и Чт
    assert row["plan"] == (1 if datetime.now().isoweekday() in (1, 4) else 0)


async def test_photo_upload_file_link_rating(client, admin):
    w, h = await setup(client, admin)
    cat = await ref(client, admin, "photo_category", "Выкладка")
    vid = str(uuid.uuid4())
    form = {
        "id": str(uuid.uuid4()),
        "client_id": w["c"]["id"],
        "visit_id": vid,
        "category_id": cat["id"],
        "taken_at": datetime.now(UTC).isoformat(),
        "lat": "41.3112",
        "lng": "69.2798",
    }
    files = {"file": ("a.jpg", JPEG, "image/jpeg")}
    r1 = await client.post("/api/field/photos", headers=h, data=form, files=files)
    r2 = await client.post("/api/field/photos", headers=h, data=form, files=files)
    assert r1.status_code == 201 and r2.status_code == 201 and r1.json()["id"] == r2.json()["id"] == form["id"]
    bad = {**form, "id": str(uuid.uuid4())}
    assert (
        await client.post("/api/field/photos", headers=h, data=bad, files={"file": ("a.txt", b"x", "text/plain")})
    ).json()["detail"]["code"] == "bad_type"

    lst = (await client.get("/api/field/photos", headers=admin, params={"visit_id": vid})).json()
    assert len(lst) == 1 and lst[0]["category_id"] == cat["id"]
    f = await client.get(lst[0]["url"])  # без токена — по подписанной ссылке
    assert f.status_code == 200 and f.content == JPEG and f.headers["content-type"] == "image/jpeg"
    forged = lst[0]["url"].replace("sig=", "sig=0")
    assert (await client.get(forged)).status_code == 403

    assert (await client.patch(f"/api/field/photos/{form['id']}", headers=h, json={"rating": 5})).status_code == 403
    r = await client.patch(f"/api/field/photos/{form['id']}", headers=admin, json={"rating": 4})
    assert r.json()["rating"] == 4
    # агент видит только свои
    assert len((await client.get("/api/field/photos", headers=h)).json()) == 1
