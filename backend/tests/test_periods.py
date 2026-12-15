"""Закрытие периодов: запрет создания, изменения и смены статуса документов в закрытом периоде."""

from tests.test_orders import world
from tests.test_sync import agent_login


async def close(client, h, area, through, exempt=None, status=200):
    r = await client.put(
        "/api/period-closing",
        headers=h,
        json={"items": [{"area": area, "closed_through": through, "exempt_roles": exempt or []}]},
    )
    assert r.status_code == status, r.text
    return r.json()


def order_body(w, at):
    return {
        "client_id": w["c"]["id"],
        "agent_id": w["ag"]["id"],
        "ordered_at": at,
        "lines": [{"product_id": w["p"]["id"], "qty": "1"}],
    }


async def test_sales_closing(client, admin):
    w = await world(client, admin)
    old = (await client.post("/api/orders", headers=admin, json=order_body(w, "2026-11-20T10:00:00Z"))).json()
    rows = await close(client, admin, "sales", "2026-11-30")
    assert next(r for r in rows if r["area"] == "sales")["closed_through"] == "2026-11-30"
    assert len(rows) == 7  # все разделы, даже не настроенные

    r = await client.post("/api/orders", headers=admin, json=order_body(w, "2026-11-25T10:00:00Z"))
    assert r.status_code == 409 and r.json()["detail"]["code"] == "period_closed"
    assert "30.11.2026" in r.json()["detail"]["message"]
    # 30.11 20:00 UTC = 01.12 по Ташкенту — уже открытый период
    assert (
        await client.post("/api/orders", headers=admin, json=order_body(w, "2026-11-30T20:00:00Z"))
    ).status_code == 201
    # старый заказ: ни правки, ни статуса, ни переноса даты в открытый период
    assert (
        await client.put(f"/api/orders/{old['id']}", headers=admin, json=order_body(w, "2026-12-05T10:00:00Z"))
    ).status_code == 409
    assert (await client.post(f"/api/orders/{old['id']}/actions/ship", headers=admin, json={})).status_code == 409
    assert (await client.patch(f"/api/orders/{old['id']}", headers=admin, json={"comment": "x"})).status_code == 409

    await close(client, admin, "sales", "2026-11-30", exempt=["admin"])  # администратор освобождён
    assert (await client.post(f"/api/orders/{old['id']}/actions/ship", headers=admin, json={})).status_code == 200

    await close(client, admin, "sales", None)  # открыть период
    assert (
        await client.post("/api/orders", headers=admin, json=order_body(w, "2026-11-25T10:00:00Z"))
    ).status_code == 201


async def test_cash_and_stock_closing(client, admin):
    w = await world(client, admin, stock_qty=0)
    await close(client, admin, "cash", "2026-11-30")
    pay = {"client_id": w["c"]["id"], "amount": "100", "collected_by": w["ag"]["id"]}
    r = await client.post("/api/payments", headers=admin, json={**pay, "paid_at": "2026-11-10T10:00:00Z"})
    assert r.json()["detail"]["code"] == "period_closed"
    ok = await client.post("/api/payments", headers=admin, json={**pay, "paid_at": "2026-12-02T10:00:00Z"})
    assert ok.status_code == 201
    pid = ok.json()["id"]
    moved = await client.put(f"/api/payments/{pid}", headers=admin, json={**pay, "paid_at": "2026-11-10T10:00:00Z"})
    assert moved.status_code == 409  # перенести в закрытый период тоже нельзя

    sup = (await client.post("/api/suppliers", headers=admin, json={"name": "Пост2"})).json()
    doc = {
        "kind": "purchase",
        "supplier_id": sup["id"],
        "warehouse_id": w["wh"]["id"],
        "doc_date": "2026-11-05T00:00:00Z",
        "lines": [{"product_id": w["p"]["id"], "qty": "1", "price": "500"}],
    }
    assert (await client.post("/api/stock-docs", headers=admin, json=doc)).status_code == 201  # склад не закрыт
    await close(client, admin, "stock_purchase", "2026-11-30")
    assert (await client.post("/api/stock-docs", headers=admin, json=doc)).json()["detail"]["code"] == "period_closed"


async def test_closing_validation_and_access(client, admin):
    w = await world(client, admin, stock_qty=0)
    await close(client, admin, "nope", "2026-11-30", status=422)
    await close(client, admin, "sales", "2026-11-30", exempt=["no_such_role"], status=422)
    h = await agent_login(client, admin, w)
    assert (await client.get("/api/period-closing", headers=h)).status_code == 200  # читать может любой
    await close(client, h, "sales", "2026-11-30", status=403)
    # агент из приложения не может провести заказ задним числом
    await close(client, admin, "sales", "2026-11-30")
    r = await client.post("/api/orders", headers=h, json=order_body(w, "2026-11-29T10:00:00Z"))
    assert r.json()["detail"]["code"] == "period_closed"
    log = (await client.get("/api/audit", headers=admin, params={"entity": "period_close"})).json()
    assert log
