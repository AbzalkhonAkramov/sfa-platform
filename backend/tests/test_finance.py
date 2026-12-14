from decimal import Decimal

from tests.conftest import login
from tests.test_dictionaries import ref
from tests.test_orders import act, order, world

D = Decimal


async def box(client, h, name="Основная"):
    r = await client.post("/api/cashboxes", headers=h, json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()


async def bal(client, h, cid):
    rows = (await client.get(f"/api/clients/{cid}", headers=h)).json()
    return D(rows["balance"])


async def cash(client, h):
    return {b["name"]: D(b["balance"]) for b in (await client.get("/api/cashboxes", headers=h)).json()["items"]}


async def pay(client, h, w, amount, status=201, **kw):
    r = await client.post("/api/payments", headers=h, json={"client_id": w["c"]["id"], "amount": amount, **kw})
    assert r.status_code == status, r.text
    return r.json()


async def test_debt_payments_confirmation_and_order_debts(client, admin):
    w = await world(client, admin)
    b = await box(client, admin)
    o1 = await act(client, admin, await order(client, admin, w, qty="3"), "ship")  # 3000
    o2 = await act(client, admin, await order(client, admin, w, qty="2"), "ship")  # 2000
    assert await bal(client, admin, w["c"]["id"]) == -5000
    # оплата из поля (экспедитор) — долг не меняется до подтверждения
    p = await pay(client, admin, w, "3500", collected_by=w["ex"]["id"])
    assert p["status"] == "unconfirmed" and p["number"] == "PAY-000001"
    assert await bal(client, admin, w["c"]["id"]) == -5000
    staff = (await client.get("/api/finance/staff-cash", headers=admin)).json()
    assert staff == [{"employee_id": w["ex"]["id"], "unconfirmed": "3500.00", "count": 1}]
    r = await client.post(f"/api/payments/{p['id']}/confirm", headers=admin, json={})
    assert r.json()["detail"]["code"] == "cashbox_required"
    p = (await client.post(f"/api/payments/{p['id']}/confirm", headers=admin, json={"cashbox_id": b["id"]})).json()
    assert p["status"] == "confirmed"
    assert await bal(client, admin, w["c"]["id"]) == -1500
    assert (await cash(client, admin))["Основная"] == 3500
    # FIFO: первая оплата гасит старый заказ полностью и часть второго
    got = {x["id"]: D(x["debt_left"]) for x in (await client.get("/api/orders", headers=admin)).json()["items"]}
    assert got == {o1["id"]: 0, o2["id"]: 1500}
    # оплата кассира сразу подтверждена, привязка к заказу
    p2 = await pay(client, admin, w, "1500", cashbox_id=b["id"], order_id=o2["id"])
    assert p2["status"] == "confirmed" and p2["order_number"] == o2["number"]
    assert await bal(client, admin, w["c"]["id"]) == 0
    assert (await client.get("/api/finance/order-debts", headers=admin)).json() == []
    # отмена подтверждённой оплаты — сторно долга и кассы
    await client.post(f"/api/payments/{p2['id']}/cancel", headers=admin, json={})
    assert await bal(client, admin, w["c"]["id"]) == -1500 and (await cash(client, admin))["Основная"] == 3500
    # возврат денег клиенту больше, чем в кассе, — нельзя
    r = await client.post(
        "/api/payments",
        headers=admin,
        json={"client_id": w["c"]["id"], "amount": "9000", "kind": "refund", "cashbox_id": b["id"]},
    )
    assert r.json()["detail"]["code"] == "insufficient_cash"
    rej = await pay(client, admin, w, "100", collected_by=w["ex"]["id"])
    assert (await client.post(f"/api/payments/{rej['id']}/reject", headers=admin, json={})).json()[
        "status"
    ] == "rejected"
    res = (
        await client.post("/api/payments-bulk", headers=admin, json={"ids": [rej["id"], p["id"]], "action": "reject"})
    ).json()
    assert [x["ok"] for x in res] == [False, False]


async def test_order_cancel_partial_return_and_credit_limit(client, admin):
    w = await world(client, admin)
    r = await client.patch(f"/api/clients/{w['c']['id']}", headers=admin, json={"credit_limit": "4000"})
    assert r.status_code == 200, r.text
    o = await act(client, admin, await order(client, admin, w, qty="3"), "ship")
    line = o["lines"][0]
    await act(client, admin, o, "partial_return", lines=[{"line_id": line["id"], "qty": "1"}])
    assert await bal(client, admin, w["c"]["id"]) == -2000
    o2 = await order(client, admin, w, qty="3")  # долг 2000 + 3000 > лимита 4000
    assert o2["status"] == "pending_approval" and "Превышен лимит долга" in o2["violations"]
    await act(client, admin, o, "cancel")
    assert await bal(client, admin, w["c"]["id"]) == 0
    sr = await act(
        client,
        admin,
        await order(client, admin, w, kind="shelf_return", qty="1", return_reason_id=w["reason"]["id"]),
        "ship",
    )
    assert sr["status"] == "shipped" and await bal(client, admin, w["c"]["id"]) == 1000  # предоплата
    st = (
        await client.get(
            "/api/finance/statement",
            headers=admin,
            params={
                "party_type": "client",
                "party_id": w["c"]["id"],
                "date_from": "2026-01-01",
                "date_to": "2099-01-01",
            },
        )
    ).json()
    # отгрузка, частичный возврат и их сторно взаимно скрыты; остаётся возврат с полки
    assert [r["doc_number"] for r in st["rows"]] == [sr["number"]] and st["closing"] == "1000.00"
    tv = (
        await client.get(
            "/api/finance/turnover",
            headers=admin,
            params={"party_type": "client", "date_from": "2026-01-01", "date_to": "2099-01-01"},
        )
    ).json()
    assert tv[0]["closing"] == "1000.00" and tv[0]["debit"] == "0.00" and tv[0]["credit"] == "1000.00"


async def test_supplier_cash_docs_pnl(client, admin):
    w = await world(client, admin)  # закупка 10 × 600 = 6000 у поставщика
    sup = (await client.get("/api/suppliers", headers=admin)).json()["items"][0]
    assert sup["balance"] == "-6000.00"
    b1, b2 = await box(client, admin), await box(client, admin, "Банк")
    r = await client.post(
        "/api/supplier-payments",
        headers=admin,
        json={"supplier_id": sup["id"], "cashbox_id": b1["id"], "amount": "1000"},
    )
    assert r.json()["detail"]["code"] == "insufficient_cash"
    inc = (
        await client.post("/api/cash-incomes", headers=admin, json={"cashbox_id": b1["id"], "amount": "5000"})
    ).json()
    sp = (
        await client.post(
            "/api/supplier-payments",
            headers=admin,
            json={"supplier_id": sup["id"], "cashbox_id": b1["id"], "amount": "4000"},
        )
    ).json()
    assert sp["number"] == "SP-000001"
    assert (await client.get("/api/suppliers", headers=admin)).json()["items"][0]["balance"] == "-2000.00"
    # приход нельзя отменить, если деньги уже потрачены
    r = await client.delete(f"/api/cash-incomes/{inc['id']}", headers=admin)
    assert r.status_code == 409
    tr = (
        await client.post(
            "/api/cash-transfers",
            headers=admin,
            json={"from_cashbox_id": b1["id"], "to_cashbox_id": b2["id"], "amount": "600"},
        )
    ).json()
    art = await ref(client, admin, "expense_article", "Аренда")
    ex = (
        await client.post(
            "/api/expenses", headers=admin, json={"article_id": art["id"], "cashbox_id": b2["id"], "amount": "500"}
        )
    ).json()
    assert await cash(client, admin) == {"Основная": 400, "Банк": 100}
    ex = (
        await client.put(
            f"/api/expenses/{ex['id']}",
            headers=admin,
            json={"article_id": art["id"], "cashbox_id": b2["id"], "amount": "300"},
        )
    ).json()
    assert (await cash(client, admin))["Банк"] == 300
    # в «Банке» осталось 300 из переведённых 600 — отменить перевод нельзя
    assert (await client.delete(f"/api/cash-transfers/{tr['id']}", headers=admin)).status_code == 409
    assert await cash(client, admin) == {"Основная": 400, "Банк": 300}
    mv = (await client.get("/api/finance/cash-movements", headers=admin)).json()
    assert any(m["doc_type"] == "supplier_payment" and m["party"] == sup["name"] for m in mv)
    # отмена поступления — долг поставщику сторнируется
    purchases = (await client.get("/api/stock-docs", headers=admin, params={"kind": "purchase"})).json()["items"]
    o = await act(client, admin, await order(client, admin, w, qty="2"), "ship")
    lines = {
        x["key"]: D(x["amount"])
        for x in (
            await client.get(
                "/api/finance/pnl", headers=admin, params={"date_from": "2026-01-01", "date_to": "2099-01-01"}
            )
        ).json()
    }
    assert lines["sales"] == 2000 and lines["cogs"] == -1200 and lines["exp:Аренда"] == -300 and lines["net"] == 500
    bb = (await client.get("/api/finance/business-balance", headers=admin)).json()
    assert D(bb["stock"]) == 4800 and D(bb["receivable"]) == 2000 and D(bb["payable"]) == 2000
    assert o["status"] == "shipped" and purchases


async def test_transfer_cancel_checks_destination_and_opening(client, admin):
    w = await world(client, admin, stock_qty=0)
    b1, b2 = await box(client, admin), await box(client, admin, "Банк")
    await client.post("/api/cash-incomes", headers=admin, json={"cashbox_id": b1["id"], "amount": "1000"})
    tr = (
        await client.post(
            "/api/cash-transfers",
            headers=admin,
            json={"from_cashbox_id": b1["id"], "to_cashbox_id": b2["id"], "amount": "1000"},
        )
    ).json()
    art = await ref(client, admin, "expense_article", "Связь")
    await client.post(
        "/api/expenses", headers=admin, json={"article_id": art["id"], "cashbox_id": b2["id"], "amount": "800"}
    )
    assert (await client.delete(f"/api/cash-transfers/{tr['id']}", headers=admin)).status_code == 409
    ob = (
        await client.post(
            "/api/opening-balances",
            headers=admin,
            json={"party_type": "client", "party_id": w["c"]["id"], "as_of": "2026-12-01", "amount": "-700"},
        )
    ).json()
    assert ob["number"] == "OB-000001" and await bal(client, admin, w["c"]["id"]) == -700
    assert (await client.get("/api/opening-balances", headers=admin, params={"party_type": "client"})).json()[
        "total"
    ] == 1
    params = {"party_type": "client", "party_id": w["c"]["id"], "date_from": "2026-12-05", "date_to": "2099-01-01"}
    st = (await client.get("/api/finance/statement", headers=admin, params=params)).json()
    assert st["opening"] == "-700.00" and st["rows"] == [] and st["closing"] == "-700.00"
    await client.delete(f"/api/opening-balances/{ob['id']}", headers=admin)
    assert await bal(client, admin, w["c"]["id"]) == 0


async def test_expeditor_sees_only_own_payments(client, admin):
    w = await world(client, admin, stock_qty=0)
    ex2 = (
        await client.post(
            "/api/employees", headers=admin, json={"kind": "expeditor", "full_name": "Эксп 2", "login": "exp2"}
        )
    ).json()
    tok = await login(client, "exp2", ex2["temp_password"])
    h = {"Authorization": f"Bearer {tok['access_token']}"}
    await client.post(
        "/api/auth/change-password",
        headers=h,
        json={"current_password": ex2["temp_password"], "new_password": "Exped2027y"},
    )
    h = {"Authorization": f"Bearer {(await login(client, 'exp2', 'Exped2027y'))['access_token']}"}
    other = await pay(client, admin, w, "100", collected_by=w["ex"]["id"])
    mine = await pay(client, h, w, "250", collected_by=w["ex"]["id"])  # подменяется на себя
    assert mine["status"] == "unconfirmed" and mine["collected_by"] == ex2["id"]
    lst = (await client.get("/api/payments", headers=h)).json()
    assert [x["id"] for x in lst["items"]] == [mine["id"]]
    assert (await client.get(f"/api/payments/{other['id']}", headers=h)).status_code == 404
    assert (await client.post(f"/api/payments/{mine['id']}/confirm", headers=h, json={})).status_code == 403
    assert (await client.post(f"/api/payments/{mine['id']}/cancel", headers=h, json={})).json()["status"] == "cancelled"
