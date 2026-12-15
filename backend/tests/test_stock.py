from decimal import Decimal

from tests.conftest import login
from tests.test_dictionaries import ref


async def setup(client, h):
    cat = await ref(client, h, "product_category", "Кат")
    p1 = (await client.post("/api/products", headers=h, json={"name": "Товар 1", "category_id": cat["id"]})).json()
    p2 = (await client.post("/api/products", headers=h, json={"name": "Товар 2", "category_id": cat["id"]})).json()
    w1 = (await client.post("/api/warehouses", headers=h, json={"name": "Склад 1"})).json()
    w2 = (await client.post("/api/warehouses", headers=h, json={"name": "Склад 2"})).json()
    sup = (await client.post("/api/suppliers", headers=h, json={"name": "Поставщик"})).json()
    return p1, p2, w1, w2, sup


async def doc(client, h, action="confirm", **body):
    r = await client.post("/api/stock-docs", headers=h, params={"action": action}, json=body)
    assert r.status_code == 201, r.text
    return r.json()


def lines(*items):
    return [
        {"product_id": p, "qty": str(q), "price": str(pr), **({"expires_at": e} if e else {})} for p, q, pr, e in items
    ]


async def stock_of(client, h, w, p):
    rows = (
        await client.get("/api/stock", headers=h, params={"warehouse_id": w, "product_id": p, "include_zero": True})
    ).json()
    return Decimal(rows[0]["on_hand"]) if rows else Decimal(0)


async def test_purchase_flow_and_fifo(client, admin):
    p1, p2, w1, w2, sup = await setup(client, admin)
    base = {"kind": "purchase", "warehouse_id": w1["id"], "supplier_id": sup["id"]}
    d = await doc(
        client,
        admin,
        action="submit",
        doc_date="2026-01-01T09:00:00Z",
        **base,
        lines=lines((p1["id"], 10, 1000, "2027-01-01")),
    )
    assert d["status"] == "pending" and d["number"] == "PU-00001" and d["sum"] == "10000.00"
    assert await stock_of(client, admin, w1["id"], p1["id"]) == 0  # не проведено — остатков нет
    r = await client.post(f"/api/stock-docs/{d['id']}/confirm", headers=admin)
    assert r.json()["status"] == "confirmed"
    await doc(
        client,
        admin,
        doc_date="2026-02-01T09:00:00Z",
        **base,
        extra_cost="1000",
        lines=lines((p1["id"], 10, 2000, None)),
    )
    lots = (await client.get("/api/stock/lots", headers=admin, params={"product_id": p1["id"]})).json()
    assert [Decimal(x["unit_cost"]) for x in lots] == [Decimal(1000), Decimal(2100)]  # доп. расход распределён
    # списание 15 шт: 10 из первой партии + 5 из второй
    wo = await doc(client, admin, kind="writeoff", warehouse_id=w1["id"], lines=lines((p1["id"], 15, 0, None)))
    assert wo["cost_sum"] == "20500.00"
    lots = (await client.get("/api/stock/lots", headers=admin, params={"product_id": p1["id"]})).json()
    assert [(Decimal(x["qty_left"]), x["doc_number"]) for x in lots] == [(Decimal(5), "PU-00002")]
    assert await stock_of(client, admin, w1["id"], p1["id"]) == 5
    stock = (await client.get("/api/stock", headers=admin)).json()
    assert stock[0]["value"] == "10500.00" and stock[0]["available"] == "5.000"
    # нехватка — 409, ничего не меняется
    r = await client.post(
        "/api/stock-docs",
        headers=admin,
        params={"action": "confirm"},
        json={"kind": "writeoff", "warehouse_id": w1["id"], "lines": lines((p1["id"], 6, 0, None))},
    )
    assert (
        r.status_code == 409
        and r.json()["detail"]["code"] == "insufficient_stock"
        and "Товар 1" in r.json()["detail"]["message"]
    )
    assert await stock_of(client, admin, w1["id"], p1["id"]) == 5
    assert (await client.get("/api/stock-docs", headers=admin, params={"kind": "writeoff"})).json()["total"] == 1


async def test_transfer_keeps_lots_and_cancel(client, admin):
    p1, p2, w1, w2, sup = await setup(client, admin)
    await doc(
        client,
        admin,
        kind="purchase",
        warehouse_id=w1["id"],
        supplier_id=sup["id"],
        doc_date="2026-01-01T00:00:00Z",
        lines=lines((p1["id"], 4, 100, "2027-05-05")),
    )
    await doc(
        client,
        admin,
        kind="purchase",
        warehouse_id=w1["id"],
        supplier_id=sup["id"],
        doc_date="2026-02-01T00:00:00Z",
        lines=lines((p1["id"], 4, 200, None)),
    )
    tf = await doc(
        client,
        admin,
        kind="transfer",
        warehouse_id=w1["id"],
        to_warehouse_id=w2["id"],
        transfer_kind="van_load",
        lines=lines((p1["id"], 6, 0, None)),
    )
    assert tf["cost_sum"] == "800.00"
    dest = (await client.get("/api/stock/lots", headers=admin, params={"warehouse_id": w2["id"]})).json()
    assert [(x["unit_cost"], x["qty_left"], x["expires_at"], x["doc_number"]) for x in dest] == [
        ("100.0000", "4.000", "2027-05-05", "PU-00001"),
        ("200.0000", "2.000", None, "PU-00002"),
    ]
    # отмена перемещения возвращает партии на место
    r = await client.post(f"/api/stock-docs/{tf['id']}/cancel", headers=admin)
    assert r.json()["status"] == "cancelled"
    assert (
        await stock_of(client, admin, w1["id"], p1["id"]) == 8
        and await stock_of(client, admin, w2["id"], p1["id"]) == 0
    )
    src = (await client.get("/api/stock/lots", headers=admin, params={"warehouse_id": w1["id"]})).json()
    assert [x["qty_left"] for x in src] == ["4.000", "4.000"]
    # отменённый не отменяется повторно и не удаляется
    assert (await client.post(f"/api/stock-docs/{tf['id']}/cancel", headers=admin)).status_code == 409
    assert (await client.delete(f"/api/stock-docs/{tf['id']}", headers=admin)).status_code == 409
    assert (
        await client.post(
            "/api/stock-docs",
            headers=admin,
            json={
                "kind": "transfer",
                "warehouse_id": w1["id"],
                "to_warehouse_id": w1["id"],
                "lines": lines((p1["id"], 1, 0, None)),
            },
        )
    ).status_code == 422


async def test_cannot_cancel_used_purchase(client, admin):
    p1, p2, w1, w2, sup = await setup(client, admin)
    pu = await doc(
        client,
        admin,
        kind="purchase",
        warehouse_id=w1["id"],
        supplier_id=sup["id"],
        lines=lines((p1["id"], 5, 10, None)),
    )
    wo = await doc(client, admin, kind="writeoff", warehouse_id=w1["id"], lines=lines((p1["id"], 1, 0, None)))
    r = await client.post(f"/api/stock-docs/{pu['id']}/cancel", headers=admin)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "already_used"
    assert (await client.post(f"/api/stock-docs/{wo['id']}/cancel", headers=admin)).status_code == 200
    assert (await client.post(f"/api/stock-docs/{pu['id']}/cancel", headers=admin)).status_code == 200
    assert await stock_of(client, admin, w1["id"], p1["id"]) == 0


async def test_adjustment_and_stock_on_date(client, admin):
    p1, p2, w1, w2, sup = await setup(client, admin)
    await doc(
        client,
        admin,
        kind="purchase",
        warehouse_id=w1["id"],
        supplier_id=sup["id"],
        doc_date="2026-01-10T00:00:00Z",
        lines=lines((p1["id"], 10, 50, None)),
    )
    adj = await doc(
        client,
        admin,
        kind="adjustment",
        warehouse_id=w1["id"],
        doc_date="2026-03-01T00:00:00Z",
        lines=lines((p1["id"], 7, 0, None), (p2["id"], 2, 80, None)),
    )
    assert adj["qty"] == "-1.000"  # -3 по товару 1, +2 по товару 2
    full = (await client.get(f"/api/stock-docs/{adj['id']}", headers=admin)).json()
    assert [(x["qty"], x["qty_book"]) for x in full["lines"]] == [("7.000", "10.000"), ("2.000", "0.000")]
    assert (
        await stock_of(client, admin, w1["id"], p1["id"]) == 7
        and await stock_of(client, admin, w1["id"], p2["id"]) == 2
    )
    old = (await client.get("/api/stock", headers=admin, params={"at": "2026-02-01T00:00:00Z"})).json()
    assert [(x["product_id"], x["on_hand"]) for x in old] == [(p1["id"], "10.000")]
    mv = (
        await client.get(
            "/api/stock/movements",
            headers=admin,
            params={"date_from": "2026-02-01T00:00:00Z", "date_to": "2026-12-31T00:00:00Z"},
        )
    ).json()
    m1 = next(x for x in mv if x["product_id"] == p1["id"])
    assert (m1["start"], m1["end"], m1["by_type"]) == ("10.000", "7.000", {"adjustment": "-3.000"})


async def test_edit_delete_history_and_permissions(client, admin):
    p1, p2, w1, w2, sup = await setup(client, admin)
    d = await doc(
        client,
        admin,
        action="draft",
        kind="purchase",
        warehouse_id=w1["id"],
        supplier_id=sup["id"],
        lines=lines((p1["id"], 1, 10, None)),
    )
    body = {
        "kind": "purchase",
        "warehouse_id": w1["id"],
        "supplier_id": sup["id"],
        "lines": lines((p1["id"], 3, 10, None), (p2["id"], 1, 5, None)),
    }
    r = await client.put(f"/api/stock-docs/{d['id']}", headers=admin, json=body)
    assert r.json()["lines_count"] == 2 and r.json()["sum"] == "35.00"
    hist = (await client.get(f"/api/stock-docs/{d['id']}/history", headers=admin)).json()
    assert [x["action"] for x in hist] == ["create", "update"] and len(hist[1]["snapshot"]["lines"]) == 2
    # складчик: создаёт поступление, но не подтверждает и не видит себестоимость
    await client.post(
        "/api/users",
        headers=admin,
        json={"login": "store1", "full_name": "Склад", "role_code": "storekeeper", "password": "Store2026x"},
    )
    tok = await login(client, "store1", "Store2026x")
    h = {"Authorization": f"Bearer {tok['access_token']}"}
    await client.post(
        "/api/auth/change-password", headers=h, json={"current_password": "Store2026x", "new_password": "Store2027y"}
    )
    perms = (await client.get("/api/auth/me", headers=h)).json()["permissions"]
    if "warehouse.purchases_confirm" not in perms:
        assert (await client.post(f"/api/stock-docs/{d['id']}/confirm", headers=h)).status_code == 403
    await client.post(f"/api/stock-docs/{d['id']}/confirm", headers=admin)
    if "warehouse.cost" not in perms:
        assert all(x["value"] is None for x in (await client.get("/api/stock", headers=h)).json())
    assert (await client.put(f"/api/stock-docs/{d['id']}", headers=admin, json=body)).status_code == 409
    d2 = await doc(
        client, admin, action="draft", kind="writeoff", warehouse_id=w1["id"], lines=lines((p1["id"], 1, 0, None))
    )
    assert (await client.delete(f"/api/stock-docs/{d2['id']}", headers=admin)).status_code == 204
    assert (await client.get(f"/api/stock-docs/{d2['id']}", headers=admin)).status_code == 404


async def test_concurrent_writeoffs_do_not_oversell(client, admin):
    import asyncio

    p1, p2, w1, w2, sup = await setup(client, admin)
    await doc(
        client,
        admin,
        kind="purchase",
        warehouse_id=w1["id"],
        supplier_id=sup["id"],
        lines=lines((p1["id"], 5, 10, None)),
    )
    body = {"kind": "writeoff", "warehouse_id": w1["id"], "lines": lines((p1["id"], 3, 0, None))}
    rs = await asyncio.gather(
        *[client.post("/api/stock-docs", headers=admin, params={"action": "confirm"}, json=body) for _ in range(4)]
    )
    codes = sorted(r.status_code for r in rs)
    assert codes == [201, 409, 409, 409], [r.text for r in rs]
    assert await stock_of(client, admin, w1["id"], p1["id"]) == 2
