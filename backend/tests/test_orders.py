from decimal import Decimal

from tests.conftest import login
from tests.test_dictionaries import ref


async def world(client, h, stock_qty=10, client_status="active"):
    td = await ref(client, h, "trade_direction", "Направление")
    cat = await ref(client, h, "product_category", "Кат")
    ter = await ref(client, h, "territory", "Тер")
    ccat = await ref(client, h, "client_category", "Магазин")
    sale = await ref(client, h, "price_type", "Продажа", extra={"kind": "sale"})
    reason = await ref(client, h, "return_reason", "Брак")
    p = (await client.post("/api/products", headers=h, json={"name": "Гель", "category_id": cat["id"]})).json()
    await client.post(
        "/api/price-lists",
        headers=h,
        json={
            "price_type_id": sale["id"],
            "effective_from": "2026-01-01T00:00:00Z",
            "items": [{"product_id": p["id"], "price": "1000"}],
        },
    )
    wh = (
        await client.post("/api/warehouses", headers=h, json={"name": "Основной", "trade_direction_id": td["id"]})
    ).json()
    defect = (await client.post("/api/warehouses", headers=h, json={"name": "Брак", "kind": "defect"})).json()
    sup = (await client.post("/api/suppliers", headers=h, json={"name": "Пост"})).json()
    if stock_qty:
        r = await client.post(
            "/api/stock-docs",
            headers=h,
            params={"action": "confirm"},
            json={
                "kind": "purchase",
                "warehouse_id": wh["id"],
                "supplier_id": sup["id"],
                "doc_date": "2026-01-02T00:00:00Z",
                "lines": [{"product_id": p["id"], "qty": str(stock_qty), "price": "600"}],
            },
        )
        assert r.status_code == 201, r.text
    ag = (
        await client.post(
            "/api/employees", headers=h, json={"kind": "agent", "full_name": "Агент", "trade_direction_id": td["id"]}
        )
    ).json()
    ex = (await client.post("/api/employees", headers=h, json={"kind": "expeditor", "full_name": "Экспедитор"})).json()
    c = (
        await client.post(
            "/api/clients",
            headers=h,
            json={"name": "Клиент", "territory_id": ter["id"], "category_id": ccat["id"], "status": client_status},
        )
    ).json()
    return {"p": p, "wh": wh, "defect": defect, "ag": ag, "ex": ex, "c": c, "reason": reason, "sale": sale}


async def order(client, h, w, qty="3", status=201, line=None, **kw):
    body = {
        "client_id": w["c"]["id"],
        "agent_id": w["ag"]["id"],
        "lines": [{"product_id": w["p"]["id"], "qty": qty, **(line or {})}],
        **kw,
    }
    r = await client.post("/api/orders", headers=h, json=body)
    assert r.status_code == status, r.text
    return r.json()


async def act(client, h, o, action, status=200, **body):
    r = await client.post(f"/api/orders/{o['id']}/actions/{action}", headers=h, json=body)
    assert r.status_code == status, r.text
    return r.json()


async def stock(client, h, w, wh=None):
    rows = (
        await client.get("/api/stock", headers=h, params={"warehouse_id": (wh or w["wh"])["id"], "include_zero": True})
    ).json()
    return (Decimal(rows[0]["on_hand"]), Decimal(rows[0]["reserved"])) if rows else (Decimal(0), Decimal(0))


async def test_create_defaults_reserve_ship_deliver(client, admin):
    w = await world(client, admin)
    o = await order(client, admin, w, line={"discount_pct": "10"})
    assert o["number"] == "ORD-000001" and o["status"] == "new" and o["warehouse_id"] == w["wh"]["id"]
    assert o["price_type_id"] == w["sale"]["id"] and o["lines"][0]["price"] == "1000.00"
    assert o["total"] == "2700.00" and o["discount_total"] == "300.00"
    assert await stock(client, admin, w) == (10, 3)
    o = await act(client, admin, o, "ship")
    assert o["status"] == "shipped" and o["cost_total"] == "1800.00"
    assert await stock(client, admin, w) == (7, 0)
    o = await act(client, admin, o, "deliver")
    assert o["status"] == "delivered" and o["delivered_at"]
    assert [x["action"] for x in o["status_log"]] == ["create", "ship", "deliver"]
    await act(client, admin, o, "ship", status=409)


async def test_violations_do_not_stop_order(client, admin):
    w = await world(client, admin, stock_qty=2, client_status="pending")
    body_lines = [{"product_id": w["p"]["id"], "qty": "3", "price": "900"}]
    o = (
        await client.post(
            "/api/orders",
            headers=admin,
            json={"client_id": w["c"]["id"], "agent_id": w["ag"]["id"], "lines": body_lines},
        )
    ).json()
    assert o["status"] == "new"  # одобрения нет, замечания остаются в заказе
    assert o["violations"] == [
        "Клиент не подтверждён",
        "Недостаточно остатка: Гель (доступно 2)",
        "Цена ниже прайса: Гель",
    ]
    await act(client, admin, o, "approve", status=409)
    o2 = await order(client, admin, w, qty="1")
    assert o2["status"] == "new"
    o2 = await act(client, admin, o2, "cancel")
    assert o2["status"] == "cancelled" and o2["cancelled_at"]
    # товара всё ещё 2 — отгрузка не пройдёт
    r = await client.post(f"/api/orders/{o['id']}/actions/ship", headers=admin, json={})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "insufficient_stock"
    assert await stock(client, admin, w) == (2, 3)


async def test_partial_return_cancel_and_reopen(client, admin):
    w = await world(client, admin)
    o = await order(client, admin, w, qty="4")
    o = await act(client, admin, o, "ship")
    line = o["lines"][0]
    o = await act(client, admin, o, "partial_return", lines=[{"line_id": line["id"], "qty": "1"}])
    assert o["status"] == "shipped" and o["total"] == "3000.00" and o["returned_qty"] == "1.000" and o["qty"] == "3.000"
    assert await stock(client, admin, w) == (7, 0)
    await act(client, admin, o, "partial_return", status=422, lines=[{"line_id": line["id"], "qty": "4"}])
    # возврат в «Новый» — товар возвращается, снова резерв
    o = await act(client, admin, o, "reopen")
    assert o["status"] == "new" and o["total"] == "4000.00" and o["cost_total"] is None
    assert await stock(client, admin, w) == (10, 4)
    o = await act(client, admin, o, "ship")
    assert await stock(client, admin, w) == (6, 0)
    o = await act(client, admin, o, "cancel")
    assert o["status"] == "cancelled"
    assert await stock(client, admin, w) == (10, 0)
    lots = (await client.get("/api/stock/lots", headers=admin, params={"warehouse_id": w["wh"]["id"]})).json()
    assert [x["qty_left"] for x in lots] == ["10.000"]


async def test_shelf_return_and_exchange(client, admin):
    w = await world(client, admin)
    await order(client, admin, w, kind="shelf_return", status=422)  # без причины
    r = await order(client, admin, w, kind="shelf_return", qty="2", return_reason_id=w["reason"]["id"])
    assert r["status"] == "new" and r["total"] == "2000.00"
    assert await stock(client, admin, w) == (10, 0)  # возврат не резервирует
    await act(client, admin, r, "ship")
    assert await stock(client, admin, w) == (12, 0)
    ex = await order(client, admin, w, kind="exchange", qty="1")
    assert ex["total"] == "0.00"
    await act(client, admin, ex, "ship")
    assert await stock(client, admin, w) == (11, 0)
    assert await stock(client, admin, w, w["defect"]) == (1, 0)


async def test_edit_quick_patch_bulk_and_trip(client, admin):
    w = await world(client, admin, stock_qty=5)
    o = await order(client, admin, w, qty="2")
    body = {"client_id": w["c"]["id"], "agent_id": w["ag"]["id"], "lines": [{"product_id": w["p"]["id"], "qty": "4"}]}
    o = (await client.put(f"/api/orders/{o['id']}", headers=admin, json=body)).json()
    assert o["qty"] == "4.000" and await stock(client, admin, w) == (5, 4)
    o2 = await order(client, admin, w, qty="1")
    assert o2["status"] == "new"
    o3 = await order(client, admin, w, qty="1")
    assert o3["status"] == "new" and o3["violations"]  # 4 + 1 уже в резерве из 5
    res = (
        await client.post(
            "/api/orders/bulk", headers=admin, json={"ids": [o["id"], o2["id"], o3["id"]], "action": "ship"}
        )
    ).json()
    assert [x["ok"] for x in res] == [True, True, False] and "Недостаточно товара" in res[2]["error"]
    res = (
        await client.post(
            "/api/orders/bulk",
            headers=admin,
            json={"ids": [o["id"], o2["id"]], "patch": {"expeditor_id": w["ex"]["id"], "sub_status": "Собран"}},
        )
    ).json()
    assert all(x["ok"] for x in res)
    got = (await client.get(f"/api/orders/{o['id']}", headers=admin)).json()
    assert got["expeditor_id"] == w["ex"]["id"] and got["sub_status"] == "Собран"
    assert (await client.put(f"/api/orders/{o['id']}", headers=admin, json=body)).status_code == 409
    t = (
        await client.post(
            "/api/trips",
            headers=admin,
            json={"trip_date": "2026-12-14", "expeditor_id": w["ex"]["id"], "vehicle": "01 A 001 AA"},
        )
    ).json()
    assert t["number"] == "TR-00001"
    r = await client.put(f"/api/trips/{t['id']}/orders", headers=admin, json={"order_ids": [o3["id"]]})
    assert r.json()["detail"]["code"] == "not_shipped"
    t = (
        await client.put(f"/api/trips/{t['id']}/orders", headers=admin, json={"order_ids": [o2["id"], o["id"]]})
    ).json()
    assert t["orders"] == 2 and t["total"] == "5000.00"
    lst = (await client.get("/api/orders", headers=admin, params={"trip_id": t["id"], "with_lines": True})).json()
    assert lst["total"] == 2 and all(x["lines"] for x in lst["items"])


async def test_agent_sees_only_own_orders(client, admin):
    w = await world(client, admin, stock_qty=0)
    o = await order(client, admin, w, qty="1")
    other = (
        await client.post(
            "/api/employees", headers=admin, json={"kind": "agent", "full_name": "Другой", "login": "agent2"}
        )
    ).json()
    tok = await login(client, "agent2", other["temp_password"])
    h = {"Authorization": f"Bearer {tok['access_token']}"}
    await client.post(
        "/api/auth/change-password",
        headers=h,
        json={"current_password": other["temp_password"], "new_password": "Agent2027y"},
    )
    tok = await login(client, "agent2", "Agent2027y")
    h = {"Authorization": f"Bearer {tok['access_token']}"}
    assert (await client.post(f"/api/orders/{o['id']}/actions/approve", headers=h, json={})).status_code == 403
    assert (await client.get(f"/api/orders/{o['id']}", headers=h)).status_code == 404
    assert (await client.get("/api/orders", headers=h)).json()["total"] == 0
    mine = (
        await client.post(
            "/api/orders",
            headers=h,
            json={
                "client_id": w["c"]["id"],
                "agent_id": other["id"],
                "warehouse_id": w["wh"]["id"],
                "lines": [{"product_id": w["p"]["id"], "qty": "1"}],
            },
        )
    ).json()
    assert mine["agent_id"] == other["id"]  # чужой agent_id подменён на свой
    lst = (await client.get("/api/orders", headers=h)).json()
    assert [x["number"] for x in lst["items"]] == [mine["number"]] and lst["items"][0]["cost_total"] is None


async def test_invoices_xlsx(client, admin):
    import io

    from openpyxl import load_workbook

    w = await world(client, admin)
    o1 = await order(client, admin, w, qty="2")
    o2 = await order(client, admin, w, qty="1")
    r = await client.post("/api/orders/invoices.xlsx", headers=admin, json={"ids": [o1["id"], o2["id"]]})
    assert r.status_code == 200, r.text
    ws = load_workbook(io.BytesIO(r.content)).active
    assert ws["A1"].value == ws["G1"].value
    assert ws["A1"].value.startswith(f"ЗАКАЗ №{o1['number']} от ")
    assert ws["A2"].value.startswith("Клиент: ")
    assert [ws.cell(7, c).value for c in range(1, 6)] == ["№", "Наименование", "Кол-во", "Цена", "Сумма"]
    assert ws["B8"].value == "Гель" and ws["C8"].value == 2 and ws["I8"].value == 2
    assert ws["B9"].value == "Итог" and ws["E9"].value.endswith(" сум")
    assert ws["B10"].value.startswith("Отпустил") and ws["D10"].value.startswith("Принял")
    assert ws["A11"].value.startswith(f"ЗАКАЗ №{o2['number']}")
    assert len(ws.row_breaks.brk) == 2


async def test_invoices_uz_and_load_sheet(client, admin):
    import io

    from openpyxl import load_workbook

    w = await world(client, admin, stock_qty=50)
    c2 = (
        await client.post(
            "/api/clients",
            headers=admin,
            json={"name": "Магазин 2", "territory_id": w["c"]["territory_id"], "category_id": w["c"]["category_id"]},
        )
    ).json()
    o1 = await order(client, admin, w, qty="2")
    o2 = await order(client, admin, w, qty="3", client_id=c2["id"])
    o3 = await order(client, admin, w, qty="1", line={"is_bonus": True})
    ids = [o1["id"], o2["id"], o3["id"]]

    r = await client.post("/api/orders/invoices.xlsx", headers=admin, json={"ids": ids[:1], "lang": "uz"})
    ws = load_workbook(io.BytesIO(r.content)).active
    assert ws["A1"].value.startswith(f"BUYURTMA №{o1['number']}")
    assert ws["A2"].value.startswith("Mijoz: ") and ws["B7"].value == "Nomi"

    r = await client.post("/api/orders/load-sheets.xlsx", headers=admin, json={"ids": ids})
    assert r.status_code == 200, r.text
    wb = load_workbook(io.BytesIO(r.content))
    assert wb.sheetnames == ["Агент"]
    ws = wb.active
    assert ws["A1"].value == "Загрузочный лист" and ws["C3"].value == "Агент"
    assert ws["F1"].value == "Клиент" and ws["G1"].value == "Магазин 2"
    assert ws["B8"].value == "Кат" and ws["E8"].value == 5  # категория: 2 + 3
    assert (ws["B9"].value, ws["E9"].value, ws["F9"].value, ws["G9"].value) == ("Гель", 5, 2, 3)
    assert ws["B10"].value == "Бонусы" and (ws["B11"].value, ws["E11"].value, ws["F11"].value) == ("Гель", 1, 1)
    assert ws["B12"].value == "Общее" and (ws["E12"].value, ws["F12"].value, ws["G12"].value) == (6, 3, 3)
    assert ws["B13"].value == "Общая сумма" and (ws["F13"].value, ws["G13"].value) == (2000, 3000)

    r = await client.post("/api/orders/load-sheets.xlsx", headers=admin, json={"ids": ids, "lang": "uz"})
    assert load_workbook(io.BytesIO(r.content)).active["A1"].value == "Yuklash varaqasi"


async def test_agent_orders_report(client, admin):
    w = await world(client, admin, stock_qty=50)
    o1 = await order(client, admin, w, qty="2")
    o2 = await order(client, admin, w, qty="3")
    await order(client, admin, w, qty="1")  # «Новый» — в отчёт по отгруженным не попадает
    await act(client, admin, o1, "ship")
    await act(client, admin, o2, "ship")
    await act(client, admin, o2, "deliver")
    r = await client.get("/api/reports/agent-orders", headers=admin)
    assert r.status_code == 200, r.text
    d = r.json()
    assert Decimal(str(d["total"]["sum"])) == 5000 and d["total"]["orders"] == 2 and d["total"]["akb"] == 1
    assert Decimal(str(d["shipped"]["sum"])) == 2000 and Decimal(str(d["delivered"]["qty"])) == 3
    (a,) = d["agents"]
    assert a["agent_id"] == w["ag"]["id"] and Decimal(str(a["delivered"]["sum"])) == 3000
    (c,) = d["categories"]
    assert c["category_id"] == w["p"]["category_id"] and Decimal(str(c["m"]["sum"])) == 5000
    r = await client.get("/api/reports/agent-orders", headers=admin, params={"status": ["new"], "basis": "ordered"})
    assert Decimal(str(r.json()["total"]["sum"])) == 1000
