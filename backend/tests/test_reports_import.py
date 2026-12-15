import io
from decimal import Decimal

from openpyxl import Workbook

from tests.test_dictionaries import ref
from tests.test_finance import box
from tests.test_orders import act, order, world

D = Decimal


def csv(*rows: list[str]) -> bytes:
    return "\n".join(";".join(r) for r in rows).encode("utf-8-sig")


def xlsx(*rows: list) -> bytes:
    wb = Workbook()
    for r in rows:
        wb.active.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def imp(client, h, kind, data: bytes, name="f.csv", dry=True):
    r = await client.post(f"/api/import/{kind}", headers=h, params={"dry_run": dry}, files={"file": (name, data)})
    assert r.status_code == 200, r.text
    return r.json()


async def test_sales_report_and_templates(client, admin):
    w = await world(client, admin)
    await act(client, admin, await order(client, admin, w, qty="3"), "ship")
    o2 = await act(client, admin, await order(client, admin, w, qty="2", line={"discount_pct": "10"}), "ship")
    await act(
        client,
        admin,
        await order(client, admin, w, kind="shelf_return", qty="1", return_reason_id=w["reason"]["id"]),
        "ship",
    )
    await order(client, admin, w, qty="1")  # не отгружен — в отчёт не попадает
    rows = (await client.get("/api/reports/sales", headers=admin, params={"dims": "agent"})).json()
    assert len(rows) == 1
    r = rows[0]
    assert r["keys"] == {"agent": w["ag"]["id"]} and r["orders"] == 3 and r["clients"] == 1
    # 3000 + 1800 − 1000 (возврат); скидка 200; себестоимость 3·600 + 2·600 − 600
    assert (
        D(r["sum"]) == 3800
        and D(r["discount"]) == 200
        and D(r["qty"]) == 4
        and D(r["cost"]) == 2400
        and D(r["margin"]) == 1400
    )
    rows = (
        await client.get("/api/reports/sales", headers=admin, params=[("dims", "kind"), ("dims", "product")])
    ).json()
    assert {x["keys"]["kind"]: D(x["sum"]) for x in rows} == {"sale": 4800, "shelf_return": -1000}
    by_day = (
        await client.get("/api/reports/sales", headers=admin, params={"dims": "day", "date_from": "2000-01-01"})
    ).json()
    assert len(by_day) == 1 and len(by_day[0]["keys"]["day"]) == 10
    lines = (await client.get("/api/reports/order-lines", headers=admin)).json()
    assert len(lines) == 4 and {x["number"] for x in lines} >= {o2["number"]}
    t = (
        await client.post(
            "/api/reports/templates", headers=admin, json={"name": "По агентам", "config": {"dims": ["agent"]}}
        )
    ).json()
    await client.post(
        "/api/reports/templates", headers=admin, json={"name": "По агентам", "config": {"dims": ["agent", "month"]}}
    )
    lst = (await client.get("/api/reports/templates", headers=admin)).json()
    assert [x["config"] for x in lst] == [{"dims": ["agent", "month"]}]
    assert (await client.delete(f"/api/reports/templates/{t['id']}", headers=admin)).status_code == 204


async def test_import_clients_products_prices(client, admin):
    ter = await ref(client, admin, "territory", "Центр")
    cat = await ref(client, admin, "client_category", "Магазин")
    await ref(client, admin, "product_category", "Напитки")
    await ref(client, admin, "price_type", "Розница", extra={"kind": "sale"})
    ag = (
        await client.post(
            "/api/employees", headers=admin, json={"kind": "agent", "full_name": "Агент Один", "code": "A1"}
        )
    ).json()
    head = ["Код", "Название", "Телефон", "Адрес", "Территория", "Категория", "Код агента", "Дни посещения", "ИНН"]
    data = csv(
        head,
        ["K1", "Магазин 1", "+998901112233", "ул. 1", "Центр", "Магазин", "A1", "Пн, Чт", ""],
        ["", "Магазин 2", "", "", "Нет такой", "Магазин", "", "", ""],
        ["", "Магазин 3", "", "", "Центр", "Магазин", "", "Пн", "12"],
    )
    res = await imp(client, admin, "clients", data)
    assert res["total"] == 3 and res["valid"] == 1 and res["dry_run"]
    assert (
        [e["row"] for e in res["errors"]] == [3, 4]
        and "нет в справочнике" in res["errors"][0]["error"]
        and "inn" in res["errors"][1]["error"]
    )
    assert (await client.get("/api/clients", headers=admin)).json()["total"] == 0  # пробный прогон ничего не пишет
    res = await imp(client, admin, "clients", data, dry=False)
    assert res["imported"] == 1
    c = (await client.get("/api/clients", headers=admin)).json()["items"][0]
    assert c["code"] == "K1" and c["territory_id"] == ter["id"] and c["category_id"] == cat["id"]
    assert c["assignments"] == [{"slot": 1, "employee_id": ag["id"], "weekdays": [1, 4], "week_period": 1}]
    # повторный импорт по коду обновляет, пустые ячейки не стирают данные
    res = await imp(
        client,
        admin,
        "clients",
        csv(head, ["K1", "Магазин 1 (новый)", "", "", "Центр", "Магазин", "", "", ""]),
        dry=False,
    )
    c = (await client.get("/api/clients", headers=admin)).json()["items"]
    assert len(c) == 1 and c[0]["name"] == "Магазин 1 (новый)" and c[0]["address"] == "ул. 1" and c[0]["assignments"]
    # товары из Excel и цены
    res = await imp(
        client,
        admin,
        "products",
        xlsx(
            ["Код", "Название", "Категория", "Штук в блоке"],
            ["P1", "Сок", "Напитки", 12],
            ["P2", "Вода", "Напитки", None],
        ),
        name="t.xlsx",
        dry=False,
    )
    assert res["imported"] == 2
    res = await imp(
        client,
        admin,
        "prices",
        csv(
            ["Код товара", "Тип цены", "Цена", "Дата начала"],
            ["P1", "Розница", "12 500", "01.12.2026"],
            ["P2", "Розница", "4000,50", "2026-12-01"],
            ["P9", "Розница", "1", ""],
        ),
        dry=False,
    )
    assert res["imported"] == 2 and res["documents"] == 1 and res["errors"][0]["row"] == 4
    prods = {p["code"]: p for p in (await client.get("/api/products", headers=admin)).json()["items"]}
    assert prods["P1"]["pcs_in_block"] == 12


async def test_import_stock_orders_statuses_money(client, admin):
    w = await world(client, admin, stock_qty=0)
    code = w["c"]["code"]
    pcode = w["p"]["code"]
    res = await imp(
        client,
        admin,
        "stock",
        csv(
            ["Склад", "Код товара", "Количество", "Себестоимость", "Годен до"],
            ["Основной", pcode, "50", "600", "31.12.2027"],
        ),
        dry=False,
    )
    assert res["imported"] == 1
    adj = (await client.get("/api/stock-docs", headers=admin, params={"kind": "adjustment"})).json()["items"]
    assert len(adj) == 1 and adj[0]["status"] == "draft"  # черновик — проверить и провести вручную
    await client.post(f"/api/stock-docs/{adj[0]['id']}/confirm", headers=admin)
    # агент в файле не указан — берётся закреплённый за клиентом
    asg = [{"slot": 1, "employee_id": w["ag"]["id"], "weekdays": [1]}]
    assert (
        await client.patch(f"/api/clients/{w['c']['id']}", headers=admin, json={"assignments": asg})
    ).status_code == 200
    data = csv(
        ["Дата", "Код клиента", "Код агента", "Код товара", "Количество", "Цена"],
        ["10.12.2026", code, "", pcode, "2", ""],
        ["10.12.2026", code, "", pcode, "1", "1000"],
        ["11.12.2026", code, "", pcode, "3", ""],
        ["11.12.2026", "НЕТ", "", pcode, "3", ""],
    )
    res = await imp(client, admin, "orders", data, dry=False)
    assert (
        res["imported"] == 3
        and res["documents"] == 2
        and res["errors"] == [{"row": 5, "error": "Код клиента: «НЕТ» не найден"}]
    )
    orders = (await client.get("/api/orders", headers=admin)).json()["items"]
    numbers = sorted(o["number"] for o in orders)
    assert {o["source"] for o in orders} == {"import"}
    ex = (
        await client.post("/api/employees", headers=admin, json={"kind": "expeditor", "full_name": "Экспедитор Два"})
    ).json()
    res = await imp(
        client,
        admin,
        "order_statuses",
        csv(
            ["Номер заказа", "Новый статус", "Дата отгрузки", "Экспедитор"],
            [numbers[0], "Отгружен", "12.12.2026", "Экспедитор Два"],
            [numbers[1], "Летит", "", ""],
        ),
        dry=False,
    )
    assert res["imported"] == 1 and "Статус" in res["errors"][0]["error"]
    o = (await client.get("/api/orders", headers=admin, params={"q": numbers[0]})).json()["items"][0]
    assert o["status"] == "shipped" and o["expeditor_id"] == ex["id"] and o["ship_date"] == "2026-12-12"
    b = await box(client, admin)
    res = await imp(
        client,
        admin,
        "payments",
        csv(
            ["Дата", "Код клиента", "Сумма", "Касса", "Номер заказа"],
            ["13.12.2026", code, "1500", b["name"], numbers[0]],
        ),
        dry=False,
    )
    assert res["imported"] == 1
    c = (await client.get(f"/api/clients/{w['c']['id']}", headers=admin)).json()
    assert D(c["balance"]) == -1500
    art = await ref(client, admin, "expense_article", "Топливо")
    res = await imp(
        client,
        admin,
        "expenses",
        csv(["Дата", "Статья", "Касса", "Сумма"], ["", "Топливо", b["name"], "2000"]),
        dry=False,
    )
    assert res["errors"][0]["error"].startswith("В кассе") and art
    res = await imp(
        client,
        admin,
        "client_openings",
        csv(["Код клиента", "На дату", "Сальдо"], [code, "01.12.2026", "-700"]),
        dry=False,
    )
    assert res["imported"] == 1
    assert D((await client.get(f"/api/clients/{w['c']['id']}", headers=admin)).json()["balance"]) == -2200


async def test_import_rejects_bad_files(client, admin):
    r = await client.post("/api/import/clients", headers=admin, files={"file": ("a.txt", b"x")})
    assert r.json()["detail"]["code"] == "bad_format"
    r = await client.post("/api/import/clients", headers=admin, files={"file": ("a.csv", csv(["Имя"], ["x"]))})
    assert r.json()["detail"]["code"] == "missing_columns"
    r = await client.post("/api/import/nope", headers=admin, files={"file": ("a.csv", b"x")})
    assert r.json()["detail"]["code"] == "bad_kind"
    kinds = (await client.get("/api/import/kinds", headers=admin)).json()
    assert {k["kind"] for k in kinds} >= {"clients", "orders", "stock", "payments"}
