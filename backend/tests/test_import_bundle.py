import json

from app.tools.import_bundle import run

BUNDLE = {
    "refs": {
        "trade_direction": [{"key": "1", "name": "Направление А", "sort": 0, "is_active": True, "extra": {}}],
        "territory": [{"key": "t1", "name": "Район 1", "sort": 0, "is_active": True, "extra": {}}],
        "client_category": [{"key": "c1", "name": "Магазин", "sort": 0, "is_active": True, "extra": {}}],
        "unit": [{"key": "u1", "name": "Штук", "sort": 0, "is_active": True, "extra": {}}],
        "product_category": [{"key": "pc1", "name": "Напитки", "sort": 1, "is_active": True, "extra": {}}],
        "price_type": [
            {"key": "p1", "name": "Закуп", "sort": 0, "is_active": True, "extra": {"kind": "purchase"}},
            {"key": "p2", "name": "Розница", "sort": 0, "is_active": True, "extra": {"kind": "sale"}},
        ],
    },
    "employees": [
        {
            "key": "a1",
            "kind": "agent",
            "full_name": "Агент Тест",
            "phone": "998900000000",
            "is_active": True,
            "trade_direction": "trade_direction:1",
        }
    ],
    "warehouses": [
        {"key": "w1", "name": "Склад Тест", "kind": "main", "trade_direction": "trade_direction:1", "is_active": True}
    ],
    "products": [
        {
            "key": "x1",
            "name": "Сок тест",
            "code": "T-1",
            "sku": None,
            "category": "product_category:pc1",
            "trade_direction": "trade_direction:1",
            "unit": "unit:u1",
            "group": None,
            "volume": "1",
            "weight_kg": None,
            "pcs_in_block": 12,
            "blocks_in_box": 1,
            "sell_by_block": False,
            "is_mml": False,
            "sort": 1,
            "is_active": True,
            "barcodes": ["4780000000017"],
        },
        {
            "key": "x2",
            "name": "Вода тест",
            "code": None,
            "sku": "(1) 2",
            "category": "product_category:pc1",
            "trade_direction": None,
            "unit": None,
            "group": None,
            "volume": None,
            "weight_kg": None,
            "pcs_in_block": 1,
            "blocks_in_box": 1,
            "sell_by_block": False,
            "is_mml": False,
            "sort": 2,
            "is_active": False,
            "barcodes": [],
        },
    ],
    "prices": [
        {
            "price_type": "price_type:p2",
            "effective_from": "2026-01-01T00:00:00+05:00",
            "items": [{"product": "product:x1", "price": "12000"}, {"product": "product:x2", "price": "3000"}],
        }
    ],
    "clients": [
        {
            "key": "k1",
            "name": "Клиент тест",
            "legal_name": "ООО Тест",
            "phone": "+998901112233",
            "address": "ул. 1",
            "landmark": "рядом",
            "contact_name": None,
            "lat": "41.1",
            "lng": "71.6",
            "inn": None,
            "note": None,
            "territory": "territory:t1",
            "category": "client_category:c1",
            "is_active": True,
            "assignments": [{"slot": 1, "employee": "employee:a1", "weekdays": [1, 4]}],
        }
    ],
    "stock": [{"warehouse": "warehouse:w1", "lines": [{"product": "product:x1", "qty": "40", "price": "9000"}]}],
    "openings": [{"client": "client:k1", "amount": "-250000", "as_of": "2026-01-01"}],
}


async def test_import_bundle_is_idempotent(client, admin, tmp_path):
    path = tmp_path / "bundle.json"
    path.write_text(json.dumps(BUNDLE, ensure_ascii=False))
    await run(path, "admin", [])
    mapping = json.loads((tmp_path / "bundle.json.map").read_text())
    assert len(mapping) == 15  # 7 справочников + агент + склад + 2 товара + прайс + клиент + остатки + сальдо

    await run(path, "admin", [])  # повторный запуск ничего не добавляет
    assert json.loads((tmp_path / "bundle.json.map").read_text()) == mapping

    cl = (await client.get(f"/api/clients/{mapping['client:k1']}", headers=admin)).json()
    assert cl["landmark"] == "рядом"
    assert cl["assignments"][0]["weekdays"] == [1, 4]
    products = (await client.get("/api/products", headers=admin)).json()["items"]
    assert {p["name"]: p["is_active"] for p in products} == {"Сок тест": True, "Вода тест": False}
    prices = (
        await client.get("/api/prices/current", params={"price_type_id": mapping["price_type:p2"]}, headers=admin)
    ).json()
    assert len(prices) == 2
    bal = (await client.get("/api/finance/balances", headers=admin)).json()
    assert [float(b["total"]) for b in bal if b.get("party_id") == mapping["client:k1"]] == [-250000.0]
