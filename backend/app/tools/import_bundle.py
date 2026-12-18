"""Перенос данных из другой системы через собственное API (те же проверки, права и аудит, что у интерфейса).

    python -m app.tools.import_bundle bundle.json [--as LOGIN] [--only refs,employees,...]

bundle.json — нейтральный формат (ключи источника, ссылки вида "kind:key"):
  refs{kind: [{key,name,sort,is_active,extra}]}, employees, warehouses, products,
  prices[{price_type,effective_from,items[{product,price}]}], clients, stock[{warehouse,lines}], openings.

Соответствие «ключ источника → id у нас» пишется в bundle.json.map после каждой записи,
поэтому повторный запуск продолжает с места остановки и ничего не задваивает.
Справочники с тем же названием, что уже есть, не создаются — используются существующие.
"""

import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Any

import httpx
from sqlalchemy import select

from app.core.db import SessionLocal
from app.core.security import create_access_token
from app.main import app
from app.modules.identity.models import User

STAGES = ["refs", "employees", "warehouses", "products", "prices", "clients", "stock", "openings"]


class Importer:
    def __init__(self, api: httpx.AsyncClient, bundle: dict, map_path: Path, token=None):
        self.api, self.b, self.map_path, self.token = api, bundle, map_path, token
        self.map: dict[str, str] = json.loads(map_path.read_text()) if map_path.exists() else {}
        self.errors: list[str] = []

    def save(self) -> None:
        self.map_path.write_text(json.dumps(self.map, ensure_ascii=False))

    def id(self, ref: str | None) -> str | None:
        if not ref:
            return None
        if ref not in self.map:
            raise KeyError(f"нет соответствия для {ref}")
        return self.map[ref]

    async def call(self, method: str, path: str, body: Any = None) -> Any:
        r = await self.api.request(method, path, json=body)
        if r.status_code == 401 and self.token:  # перенос длиннее срока жизни токена — выпускаем новый
            self.api.headers["Authorization"] = f"Bearer {self.token()}"
            r = await self.api.request(method, path, json=body)
        if r.status_code >= 400:
            raise RuntimeError(f"{method} {path}: {r.status_code} {r.text[:300]}")
        return r.json() if r.content else None

    async def create(self, ref: str, path: str, body: Any) -> None:
        """body — словарь или функция, которая его строит (ошибка ссылки → ошибка записи, не всего запуска)."""
        if ref in self.map:
            return
        try:
            data = body() if callable(body) else body
            self.map[ref] = (await self.call("POST", path, data))["id"]
            self.save()
        except (RuntimeError, KeyError) as e:
            self.errors.append(f"{ref}: {e}")

    async def refs(self) -> None:
        for kind, items in self.b["refs"].items():
            existing = {r["name"].strip().lower(): r["id"] for r in await self.call("GET", f"/ref/{kind}")}
            for it in items:
                ref = f"{kind}:{it['key']}"
                if ref not in self.map and (found := existing.get(it["name"].strip().lower())):
                    self.map[ref] = found
                    continue
                body = {"name": it["name"], "sort": it["sort"], "is_active": it["is_active"], "extra": it["extra"]}
                await self.create(ref, f"/ref/{kind}", body)
        self.save()

    async def employees(self) -> None:
        for e in self.b["employees"]:
            body = {k: e[k] for k in ("kind", "full_name", "phone", "is_active")}
            body["trade_direction_id"] = self.id(e["trade_direction"])
            await self.create(f"employee:{e['key']}", "/employees", body)

    async def warehouses(self) -> None:
        for w in self.b["warehouses"]:
            body = {"name": w["name"], "kind": w["kind"], "is_active": w["is_active"]}
            body["trade_direction_id"] = self.id(w["trade_direction"])
            await self.create(f"warehouse:{w['key']}", "/warehouses", body)

    async def products(self) -> None:
        for p in self.b["products"]:
            body = {k: v for k, v in p.items() if k not in ("key", "category", "trade_direction", "unit", "group")}
            body |= {
                "category_id": self.id(p["category"]),
                "trade_direction_id": self.id(p["trade_direction"]),
                "unit_id": self.id(p["unit"]),
                "group_id": self.id(p["group"]),
            }
            await self.create(f"product:{p['key']}", "/products", {k: v for k, v in body.items() if v is not None})

    async def prices(self) -> None:
        for pl in self.b["prices"]:
            ref = f"pricelist:{pl['price_type']}"
            items = [
                {"product_id": self.map[i["product"]], "price": i["price"]}
                for i in pl["items"]
                if i["product"] in self.map
            ]
            body = {
                "price_type_id": self.id(pl["price_type"]),
                "effective_from": pl["effective_from"],
                "comment": "Перенос данных",
                "items": items,
            }
            await self.create(ref, "/price-lists", body)

    async def clients(self) -> None:
        for c in self.b["clients"]:
            body = {
                k: v for k, v in c.items() if k not in ("key", "territory", "category", "assignments") and v is not None
            }

            def build(c=c, body=body) -> dict:
                return body | {
                    "territory_id": self.id(c["territory"]),
                    "category_id": self.id(c["category"]),
                    "assignments": [
                        {"slot": a["slot"], "employee_id": self.id(a["employee"]), "weekdays": a["weekdays"]}
                        for a in c["assignments"]
                        if a["employee"] in self.map
                    ],
                }

            await self.create(f"client:{c['key']}", "/clients", build)

    async def stock(self) -> None:
        for s in self.b["stock"]:
            ref = f"stockdoc:{s['warehouse']}"
            lines = [
                {"product_id": self.map[ln["product"]], "qty": ln["qty"], "price": ln["price"]}
                for ln in s["lines"]
                if ln["product"] in self.map
            ]
            body = {
                "kind": "adjustment",
                "warehouse_id": self.id(s["warehouse"]),
                "reason": "Ввод остатков",
                "comment": "Перенос данных",
                "lines": lines,
            }
            await self.create(ref, "/stock-docs?action=confirm", body)

    async def openings(self) -> None:
        for o in self.b["openings"]:
            if o["client"] not in self.map:
                self.errors.append(f"opening {o['client']}: клиент не перенесён")
                continue
            body = {
                "party_type": "client",
                "party_id": self.map[o["client"]],
                "as_of": o["as_of"],
                "amount": o["amount"],
                "comment": "Перенос данных",
            }
            await self.create(f"opening:{o['client']}", "/opening-balances", body)


async def run(path: Path, login: str, only: list[str]) -> None:
    async with SessionLocal() as s:
        user = await s.scalar(select(User).where(User.login == login, User.is_active.is_(True)))
        if user is None:
            sys.exit(f"Нет активного пользователя «{login}»")
        uid, role = user.id, user.role_code

    def token() -> str:
        return create_access_token(uid, role)[0]

    bundle = json.loads(path.read_text())
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://import.local/api",
        headers={"Authorization": f"Bearer {token()}"},
        timeout=300,
    ) as api:
        imp = Importer(api, bundle, path.with_suffix(path.suffix + ".map"), token)
        for stage in STAGES:
            if only and stage not in only:
                continue
            before = len(imp.map)
            await getattr(imp, stage)()
            print(f"{stage}: +{len(imp.map) - before}, ошибок всего {len(imp.errors)}", flush=True)
        for e in imp.errors[:50]:
            print("  ✗", e)
        if len(imp.errors) > 50:
            print(f"  … и ещё {len(imp.errors) - 50}")


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("bundle", type=Path)
    p.add_argument("--as", dest="login", default="admin")
    p.add_argument("--only", default="")
    a = p.parse_args()
    asyncio.run(run(a.bundle, a.login, [x for x in a.only.split(",") if x]))


if __name__ == "__main__":
    main()
