from datetime import datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from app.modules.plans.router import _work_days
from tests.test_orders import act, order, world


def D(x):
    return Decimal(str(x))


def _now():
    t = datetime.now(ZoneInfo("Asia/Tashkent"))
    return {"year": t.year, "month": t.month}


async def test_targets_results_daily_outlet(client, admin):
    w = await world(client, admin)
    ym = _now()
    cat = w["p"]["category_id"]
    await act(client, admin, await order(client, admin, w, qty="3"), "ship")
    await act(client, admin, await order(client, admin, w, qty="2"), "ship")
    await act(
        client,
        admin,
        await order(client, admin, w, kind="shelf_return", qty="1", return_reason_id=w["reason"]["id"]),
        "ship",
    )
    await order(client, admin, w, qty="4")  # не отгружен: в факт по дате отгрузки не идёт

    # план: агент + категория (по компании); пустая строка не сохраняется
    body = {
        "rows": [
            {"agent_id": w["ag"]["id"], "sum": "10000", "akb": 2, "orders": 4},
            {"category_id": cat, "sum": "8000"},
            {"agent_id": w["ex"]["id"]},
        ]
    }
    r = await client.put("/api/plans/targets", headers=admin, params=ym, json=body)
    assert r.status_code == 200, r.text
    assert len(r.json()["rows"]) == 2
    dup = {"rows": [{"category_id": cat, "sum": "1"}, {"category_id": cat, "sum": "2"}]}
    assert (await client.put("/api/plans/targets", headers=admin, params=ym, json=dup)).status_code == 422

    res = (await client.get("/api/plans/results", headers=admin, params=ym)).json()
    total, worked = _work_days(ym["year"], ym["month"])
    assert res["work_days"] == total and res["worked"] == worked
    a = next(x for x in res["agents"] if x["agent_id"] == w["ag"]["id"])
    # возврат с полки по умолчанию не учитывается: 3000 + 2000
    assert (
        D(a["fact"]["sum"]) == 5000 and D(a["fact"]["qty"]) == 5 and a["fact"]["akb"] == 1 and a["fact"]["orders"] == 2
    )
    assert a["pct"] == 50.0 and D(a["plan"]["sum"]) == 10000
    assert D(a["forecast"]) == (D(5000) / worked * total).quantize(D("0.01")), (a["forecast"], worked, total)
    assert a["categories"][0]["category_id"] == cat
    c = next(x for x in res["categories"] if x["category_id"] == cat)
    assert D(c["plan"]["sum"]) == 8000 and D(c["fact"]["sum"]) == 5000
    with_ret = (await client.get("/api/plans/results", headers=admin, params={**ym, "shelf_returns": True})).json()
    assert D(with_ret["total"]["fact"]["sum"]) == 4000
    by_order = (await client.get("/api/plans/results", headers=admin, params={**ym, "basis": "ordered"})).json()
    assert D(by_order["total"]["fact"]["sum"]) == 9000

    d = (await client.get("/api/plans/daily", headers=admin, params=ym)).json()
    day = datetime.now(ZoneInfo("Asia/Tashkent")).day
    assert D(d["agents"][0]["days"][str(day)]["sum"]) == 5000

    # маршрут клиента: агент, все дни недели — ОКБ 1 в каждый день, АКБ 1 сегодня
    await client.patch(
        f"/api/clients/{w['c']['id']}",
        headers=admin,
        json={"assignments": [{"slot": 1, "employee_id": w["ag"]["id"], "weekdays": [1, 2, 3, 4, 5, 6, 7]}]},
    )
    o = (await client.get("/api/plans/outlet", headers=admin, params=ym)).json()
    oa = next(x for x in o["agents"] if x["agent_id"] == w["ag"]["id"])
    dow = str(datetime.now(ZoneInfo("Asia/Tashkent")).isoweekday())
    assert oa["okb"] == 1 and oa["akb"] == 1
    assert oa["week"][dow]["okb"] == 1 and oa["week"][dow]["akb"] == 1 and D(oa["week"][dow]["fact"]["sum"]) == 5000

    rec = (await client.get("/api/plans/recommend", headers=admin, params=ym)).json()
    assert rec["rows"] == []  # прошлый месяц без продаж


async def test_product_plans(client, admin):
    w = await world(client, admin)
    ym = _now()
    await act(client, admin, await order(client, admin, w, qty="3"), "ship")
    body = {"rows": [{"agent_id": w["ag"]["id"], "product_id": w["p"]["id"], "qty": "10"}]}
    r = await client.put("/api/plans/products", headers=admin, params=ym, json=body)
    assert r.status_code == 200, r.text
    row = r.json()["rows"][0]
    assert D(row["plan_qty"]) == 10 and D(row["fact_qty"]) == 3 and D(row["fact_sum"]) == 3000
    bad = {"rows": [{"agent_id": w["ag"]["id"], "product_id": w["ag"]["id"], "qty": "1"}]}
    assert (await client.put("/api/plans/products", headers=admin, params=ym, json=bad)).status_code == 422
    assert (
        await client.get("/api/plans/products", headers=admin, params={"year": 2026, "month": 13})
    ).status_code == 422
