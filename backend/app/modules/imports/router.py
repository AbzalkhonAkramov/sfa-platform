"""Импорт из Excel/CSV (перенос данных и регулярные загрузки).

Файл разбирается на сервере (XLSX — первый лист, CSV — разделитель ; или ,). Каждая строка проверяется и
превращается в обычный запрос к API (создание клиента, заказа, прайс-листа …). Пробный прогон (`dry_run`)
только проверяет; при импорте запросы выполняются через тот же API от имени пользователя — с его правами,
проверками, аудитом и проводками. Строки с ошибками пропускаются.
"""

import csv
import io
import re
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx
from fastapi import APIRouter, File, Query, Request, UploadFile
from openpyxl import load_workbook
from pydantic import BaseModel, ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crud import check_perm
from app.core.deps import CurrentUser, Session
from app.core.errors import bad_request
from app.modules.catalog.models import Product
from app.modules.catalog.router import PriceListIn, ProductIn
from app.modules.crm.models import Client
from app.modules.crm.router import ClientIn
from app.modules.finance.models import Cashbox
from app.modules.inventory.docs import DocIn
from app.modules.inventory.models import Supplier, Warehouse
from app.modules.org.models import Employee
from app.modules.ref.models import MODELS
from app.modules.sales.models import SalesOrder
from app.modules.sales.router import OrderIn

router = APIRouter(prefix="/import", tags=["import"])
MAX_ROWS = 10000
MAX_BYTES = 10 * 1024 * 1024


# ---------- разбор файла ----------
def _cell(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, datetime):
        return v.date().isoformat() if v.time() == datetime.min.time() else v.isoformat(timespec="minutes")
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v).strip()


def parse_file(name: str, data: bytes) -> tuple[list[str], list[dict[str, str]]]:
    if len(data) > MAX_BYTES:
        raise bad_request("too_big", "Файл больше 10 МБ — разбейте на части")
    if name.lower().endswith((".xlsx", ".xlsm")):
        try:
            ws = load_workbook(io.BytesIO(data), read_only=True, data_only=True).worksheets[0]
        except Exception as e:  # noqa: BLE001 — любой битый файл
            raise bad_request("bad_file", "Не удалось прочитать Excel-файл") from e
        it = ws.iter_rows(values_only=True)
        headers = [_cell(h) for h in next(it, [])]
        rows = [dict(zip(headers, (_cell(v) for v in r), strict=False)) for r in it]
    elif name.lower().endswith(".csv"):
        for enc in ("utf-8-sig", "cp1251"):
            try:
                text = data.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        else:
            raise bad_request("bad_encoding", "Кодировка файла не распознана — сохраните как CSV UTF-8")
        first = text.split("\n", 1)[0]
        delim = ";" if first.count(";") >= first.count(",") else ","
        rd = csv.reader(io.StringIO(text), delimiter=delim)
        headers = [h.strip() for h in next(rd, [])]
        rows = [dict(zip(headers, (c.strip() for c in r), strict=False)) for r in rd]
    else:
        raise bad_request("bad_format", "Поддерживаются файлы .xlsx и .csv")
    rows = [r for r in rows if any(v for v in r.values())]
    if len(rows) > MAX_ROWS:
        raise bad_request("too_many", f"Не больше {MAX_ROWS} строк за раз")
    return headers, rows


# ---------- значения ----------
class RowError(Exception):
    pass


def num(v: str, label: str, *, required: bool = True, allow_negative: bool = False) -> Decimal | None:
    s = re.sub(r"[\s ]", "", v or "").replace(",", ".")
    if not s:
        if required:
            raise RowError(f"{label}: пусто")
        return None
    try:
        d = Decimal(s)
    except InvalidOperation as e:
        raise RowError(f"{label}: «{v}» — не число") from e
    if d < 0 and not allow_negative:
        raise RowError(f"{label}: не может быть отрицательным")
    return d


def day(v: str, label: str, *, required: bool = True) -> date | None:
    s = (v or "").strip()
    if not s:
        if required:
            raise RowError(f"{label}: пусто")
        return None
    if m := re.match(r"^(\d{4})-(\d{2})-(\d{2})", s):
        y, mo, d = m.groups()
    elif m := re.match(r"^(\d{1,2})[./](\d{1,2})[./](\d{4})", s):
        d, mo, y = m.groups()
    else:
        raise RowError(f"{label}: «{v}» — нужен формат ДД.ММ.ГГГГ или ГГГГ-ММ-ДД")
    try:
        return date(int(y), int(mo), int(d))
    except ValueError as e:
        raise RowError(f"{label}: «{v}» — такой даты нет") from e


WEEKDAYS = {"пн": 1, "вт": 2, "ср": 3, "чт": 4, "пт": 5, "сб": 6, "вс": 7}


def weekdays(v: str) -> list[int]:
    out = []
    for p in re.split(r"[,;\s]+", (v or "").lower()):
        if not p:
            continue
        if p in WEEKDAYS:
            out.append(WEEKDAYS[p])
        elif p.isdigit() and 1 <= int(p) <= 7:
            out.append(int(p))
        else:
            raise RowError(f"Дни посещения: «{p}» — пишите Пн, Вт … или 1..7")
    return sorted(set(out))


def yes(v: str) -> bool:
    return (v or "").strip().lower() in ("да", "1", "true", "yes", "+", "x")


# ---------- справочники для поиска ----------
@dataclass
class Lookups:
    session: AsyncSession
    cache: dict[str, dict[str, Any]] = field(default_factory=dict)

    async def _load(self, key: str, rows: list[tuple[str | None, Any]]) -> dict[str, Any]:
        m = {str(k).strip().lower(): v for k, v in rows if k}
        self.cache[key] = m
        return m

    async def ref(self, table: str, value: str, label: str, *, required: bool = False) -> uuid.UUID | None:
        v = (value or "").strip()
        if not v:
            if required:
                raise RowError(f"{label}: пусто")
            return None
        key = f"ref:{table}"
        if key not in self.cache:
            model = MODELS[table]
            await self._load(key, list((await self.session.execute(select(model.name, model.id))).all()))
        found = self.cache[key].get(v.lower())
        if not found:
            raise RowError(f"{label}: «{v}» нет в справочнике")
        return found

    async def by(self, key: str, q, value: str, label: str, *, required: bool = True):
        v = (value or "").strip()
        if not v:
            if required:
                raise RowError(f"{label}: пусто")
            return None
        if key not in self.cache:
            await self._load(key, list((await self.session.execute(q)).all()))
        found = self.cache[key].get(v.lower())
        if found is None:
            raise RowError(f"{label}: «{v}» не найден")
        return found

    async def find(self, key: str, q, value: str):
        """Мягкий поиск (для «обновить, если уже есть»): None, если не найдено."""
        try:
            return await self.by(key, q, value, "", required=False)
        except RowError:
            return None

    async def client(self, code: str, required: bool = True):
        return await self.by("client", select(Client.code, Client.id), code, "Код клиента", required=required)

    async def product(self, code: str):
        return await self.by("product", select(Product.code, Product.id), code, "Код товара")

    async def employee(self, code: str, label: str, kinds: tuple[str, ...], required: bool = False):
        rows = select(Employee.code, Employee.id).where(Employee.kind.in_(kinds))
        try:
            return await self.by(f"emp:{kinds}", rows, code, label, required=required)
        except RowError:  # код не найден — попробуем по ФИО
            names = select(Employee.full_name, Employee.id).where(Employee.kind.in_(kinds))
            return await self.by(f"empname:{kinds}", names, code, label, required=required)

    async def warehouse(self, name: str, required: bool = True):
        return await self.by("wh", select(Warehouse.name, Warehouse.id), name, "Склад", required=required)

    async def supplier(self, value: str):
        try:
            return await self.by("sup", select(Supplier.name, Supplier.id), value, "Поставщик")
        except RowError:
            return await self.by("supinn", select(Supplier.inn, Supplier.id), value, "Поставщик")

    async def cashbox(self, name: str):
        return await self.by("box", select(Cashbox.name, Cashbox.id), name, "Касса")


# ---------- наборы импорта ----------
@dataclass
class Op:
    rows: list[int]
    method: str
    path: str
    body: dict | None = None
    then: list[tuple[str, str, dict | None]] = field(default_factory=list)


def _check(model: type[BaseModel], body: dict) -> dict:
    """Проверка тела запроса той же схемой, что у API — ошибки видны уже в пробном прогоне.

    Пустые ячейки не передаются: при обновлении существующей записи они не стирают заполненные поля.
    """
    body = {k: v for k, v in body.items() if v not in (None, "", [])}
    try:
        return model.model_validate(body).model_dump(mode="json", exclude_unset=True)
    except ValidationError as e:
        raise RowError("; ".join(f"{'.'.join(str(x) for x in err['loc'])}: {err['msg']}" for err in e.errors())) from e


@dataclass
class Spec:
    title: str
    perm: str
    headers: list[str]
    required: list[str]


SPECS: dict[str, Spec] = {
    "clients": Spec(
        "Клиенты",
        "clients.create",
        [
            "Код",
            "Название",
            "Юр. название",
            "ИНН",
            "Контактное лицо",
            "Телефон",
            "Адрес",
            "Территория",
            "Категория",
            "Тип цены",
            "Лимит долга",
            "Код агента",
            "Дни посещения",
            "Широта",
            "Долгота",
        ],
        ["Название", "Территория", "Категория"],
    ),
    "products": Spec(
        "Товары",
        "settings.products",
        ["Код", "Название", "Категория", "Бренд", "Единица", "Штук в блоке", "Штрихкод", "Направление"],
        ["Название", "Категория"],
    ),
    "prices": Spec(
        "Цены",
        "settings.products",
        ["Код товара", "Тип цены", "Цена", "Дата начала"],
        ["Код товара", "Тип цены", "Цена"],
    ),
    "suppliers": Spec("Поставщики", "finance.suppliers", ["Название", "ИНН", "Телефон", "Адрес", "Банк"], ["Название"]),
    "client_openings": Spec(
        "Начальные балансы клиентов",
        "finance.payments",
        ["Код клиента", "Направление", "На дату", "Сальдо"],
        ["Код клиента", "На дату", "Сальдо"],
    ),
    "supplier_openings": Spec(
        "Начальные балансы поставщиков",
        "finance.suppliers",
        ["Поставщик", "На дату", "Сальдо"],
        ["Поставщик", "На дату", "Сальдо"],
    ),
    "stock": Spec(
        "Остатки (инвентаризация)",
        "warehouse.adjustments",
        ["Склад", "Код товара", "Количество", "Себестоимость", "Годен до"],
        ["Склад", "Код товара", "Количество"],
    ),
    "orders": Spec(
        "Заказы",
        "orders.create",
        ["Дата", "Код клиента", "Код агента", "Код товара", "Количество", "Цена", "Тип цены", "Склад"],
        ["Дата", "Код клиента", "Код товара", "Количество"],
    ),
    "shelf_returns": Spec(
        "Возвраты с полки",
        "orders.create",
        ["Дата", "Код клиента", "Код агента", "Код товара", "Количество", "Причина"],
        ["Дата", "Код клиента", "Код товара", "Количество", "Причина"],
    ),
    "order_statuses": Spec(
        "Статусы заявок",
        "orders.status",
        ["Номер заказа", "Новый статус", "Дата отгрузки", "Экспедитор"],
        ["Номер заказа", "Новый статус"],
    ),
    "payments": Spec(
        "Оплаты клиентов",
        "finance.payments",
        ["Дата", "Код клиента", "Сумма", "Способ оплаты", "Касса", "Номер заказа", "Комментарий"],
        ["Код клиента", "Сумма", "Касса"],
    ),
    "expenses": Spec(
        "Расходы",
        "finance.expenses",
        ["Дата", "Статья", "Касса", "Сумма", "Не в P&L", "Комментарий"],
        ["Статья", "Касса", "Сумма"],
    ),
}
STATUS_ACTION = {
    "Отгружен": "ship",
    "Доставлен": "deliver",
    "Отменён": "cancel",
    "Возврат": "return",
    "Отклонён": "reject",
}


async def build(kind: str, rows: list[dict[str, str]], lk: Lookups) -> tuple[list[Op], dict[int, str]]:
    """Строки файла → запросы к API. Номер строки — как в Excel (заголовок = 1)."""
    ops: list[Op] = []
    errors: dict[int, str] = {}
    groups: dict[tuple, dict] = {}

    for i, r in enumerate(rows, start=2):
        g = r.get
        try:
            if kind == "clients":
                agent = await lk.employee(g("Код агента", ""), "Код агента", ("agent", "vanseller", "merchandiser"))
                body = {
                    "name": g("Название"),
                    "legal_name": g("Юр. название") or None,
                    "inn": g("ИНН") or None,
                    "contact_name": g("Контактное лицо") or None,
                    "phone": g("Телефон") or None,
                    "address": g("Адрес") or None,
                    "territory_id": await lk.ref("territory", g("Территория", ""), "Территория", required=True),
                    "category_id": await lk.ref("client_category", g("Категория", ""), "Категория", required=True),
                    "price_type_id": await lk.ref("price_type", g("Тип цены", ""), "Тип цены"),
                    "credit_limit": num(g("Лимит долга", ""), "Лимит долга", required=False),
                    "lat": num(g("Широта", ""), "Широта", required=False, allow_negative=True),
                    "lng": num(g("Долгота", ""), "Долгота", required=False, allow_negative=True),
                    "assignments": [{"slot": 1, "employee_id": agent, "weekdays": weekdays(g("Дни посещения", ""))}]
                    if agent
                    else [],
                }
                code = g("Код", "")
                existing = await lk.find("client", select(Client.code, Client.id), code)
                if existing:
                    ops.append(Op([i], "PATCH", f"/clients/{existing}", _check(ClientIn, body)))
                else:
                    ops.append(Op([i], "POST", "/clients", _check(ClientIn, {**body, "code": code or None})))
            elif kind == "products":
                body = {
                    "name": g("Название"),
                    "category_id": await lk.ref("product_category", g("Категория", ""), "Категория", required=True),
                    "brand_id": await lk.ref("brand", g("Бренд", ""), "Бренд"),
                    "unit_id": await lk.ref("unit", g("Единица", ""), "Единица"),
                    "trade_direction_id": await lk.ref("trade_direction", g("Направление", ""), "Направление"),
                    "pcs_in_block": int(n)
                    if (n := num(g("Штук в блоке", ""), "Штук в блоке", required=False))
                    else None,
                    "barcodes": [b for b in re.split(r"[,;\s]+", g("Штрихкод", "")) if b],
                }
                code = g("Код", "")
                existing = await lk.find("product", select(Product.code, Product.id), code)
                if existing:
                    ops.append(Op([i], "PATCH", f"/products/{existing}", _check(ProductIn, body)))
                else:
                    ops.append(Op([i], "POST", "/products", _check(ProductIn, {**body, "code": code or None})))
            elif kind == "prices":
                pt = await lk.ref("price_type", g("Тип цены", ""), "Тип цены", required=True)
                start = day(g("Дата начала", ""), "Дата начала", required=False)
                key = (pt, start)
                grp = groups.setdefault(key, {"rows": [], "items": {}})
                pid = await lk.product(g("Код товара", ""))
                if pid in grp["items"]:
                    raise RowError("Товар повторяется в этом типе цены и дате")
                grp["items"][pid] = str(num(g("Цена", ""), "Цена"))
                grp["rows"].append(i)
            elif kind == "suppliers":
                body = {
                    k: g(h)
                    for k, h in (
                        ("name", "Название"),
                        ("inn", "ИНН"),
                        ("phone", "Телефон"),
                        ("address", "Адрес"),
                        ("bank", "Банк"),
                    )
                    if g(h)
                }
                existing = await lk.find("sup", select(Supplier.name, Supplier.id), g("Название", ""))
                ops.append(
                    Op([i], "PATCH", f"/suppliers/{existing}", body)
                    if existing
                    else Op([i], "POST", "/suppliers", body)
                )
            elif kind in ("client_openings", "supplier_openings"):
                client = kind == "client_openings"
                party = await lk.client(g("Код клиента", "")) if client else await lk.supplier(g("Поставщик", ""))
                amount = num(g("Сальдо", ""), "Сальдо", allow_negative=True)
                if not amount:
                    raise RowError("Сальдо: ноль — строку можно не загружать")
                body = {
                    "party_type": "client" if client else "supplier",
                    "party_id": str(party),
                    "trade_direction_id": str(td)
                    if client and (td := await lk.ref("trade_direction", g("Направление", ""), "Направление"))
                    else None,
                    "as_of": day(g("На дату", ""), "На дату").isoformat(),  # type: ignore[union-attr]
                    "amount": str(amount),
                    "comment": "Импорт",
                }
                ops.append(Op([i], "POST", "/opening-balances", body))
            elif kind == "stock":
                wh = await lk.warehouse(g("Склад", ""))
                grp = groups.setdefault((wh,), {"rows": [], "lines": {}})
                pid = await lk.product(g("Код товара", ""))
                if pid in grp["lines"]:
                    raise RowError("Товар на этом складе указан дважды — объедините строки")
                exp = day(g("Годен до", ""), "Годен до", required=False)
                grp["lines"][pid] = {
                    "product_id": str(pid),
                    "qty": str(num(g("Количество", ""), "Количество")),
                    "price": str(num(g("Себестоимость", ""), "Себестоимость", required=False) or 0),
                    "expires_at": exp.isoformat() if exp else None,
                }
                grp["rows"].append(i)
            elif kind in ("orders", "shelf_returns"):
                sale = kind == "orders"
                d = day(g("Дата", ""), "Дата")
                cl = await lk.client(g("Код клиента", ""))
                ag = await lk.employee(g("Код агента", ""), "Код агента", ("agent", "vanseller", "merchandiser"))
                extra = (
                    (
                        await lk.ref("price_type", g("Тип цены", ""), "Тип цены"),
                        await lk.warehouse(g("Склад", ""), required=False),
                    )
                    if sale
                    else (await lk.ref("return_reason", g("Причина", ""), "Причина", required=True), None)
                )
                pid = await lk.product(g("Код товара", ""))
                qty = num(g("Количество", ""), "Количество")
                if not qty:
                    raise RowError("Количество: должно быть больше 0")
                price = num(g("Цена", ""), "Цена", required=False) if sale else None
                grp = groups.setdefault((d, cl, ag, *extra), {"rows": [], "lines": []})
                grp["lines"].append(
                    {"product_id": str(pid), "qty": str(qty), **({"price": str(price)} if price is not None else {})}
                )
                grp["rows"].append(i)
            elif kind == "order_statuses":
                number = g("Номер заказа", "")
                o = await lk.session.scalar(
                    select(SalesOrder).where(func.upper(SalesOrder.number) == number.strip().upper())
                )
                if o is None:
                    raise RowError(f"Заказ «{number}» не найден")
                target = g("Новый статус", "").strip()
                if target == "Новый":
                    action = "approve" if o.status == "pending_approval" else "reopen"
                elif target in STATUS_ACTION:
                    action = STATUS_ACTION[target]
                else:
                    raise RowError(f"Статус: «{target}» — допустимо Новый, {', '.join(STATUS_ACTION)}")
                patch = {}
                if g("Дата отгрузки"):
                    patch["ship_date"] = day(g("Дата отгрузки", ""), "Дата отгрузки").isoformat()  # type: ignore[union-attr]
                if g("Экспедитор"):
                    patch["expeditor_id"] = str(
                        await lk.employee(g("Экспедитор", ""), "Экспедитор", ("expeditor",), required=True)
                    )
                op = Op([i], "POST", f"/orders/{o.id}/actions/{action}", {"comment": "Импорт статусов"})
                if patch:  # сначала быстрые поля, потом смена статуса
                    op = Op(
                        [i],
                        "PATCH",
                        f"/orders/{o.id}",
                        patch,
                        then=[("POST", f"/orders/{o.id}/actions/{action}", {"comment": "Импорт статусов"})],
                    )
                ops.append(op)
            elif kind == "payments":
                cl = await lk.client(g("Код клиента", ""))
                order_id = None
                if g("Номер заказа"):
                    order_id = await lk.session.scalar(
                        select(SalesOrder.id).where(
                            func.upper(SalesOrder.number) == g("Номер заказа", "").strip().upper()
                        )
                    )
                    if order_id is None:
                        raise RowError(f"Заказ «{g('Номер заказа')}» не найден")
                d = day(g("Дата", ""), "Дата", required=False)
                body = {
                    "client_id": str(cl),
                    "amount": str(num(g("Сумма", ""), "Сумма")),
                    "cashbox_id": str(await lk.cashbox(g("Касса", ""))),
                    "payment_method_id": str(pm)
                    if (pm := await lk.ref("payment_method", g("Способ оплаты", ""), "Способ оплаты"))
                    else None,
                    "order_id": str(order_id) if order_id else None,
                    "paid_at": f"{d.isoformat()}T12:00:00+05:00" if d else None,
                    "comment": g("Комментарий") or "Импорт",
                    "source": "import",
                }
                ops.append(Op([i], "POST", "/payments", body))
            elif kind == "expenses":
                d = day(g("Дата", ""), "Дата", required=False)
                body = {
                    "article_id": str(await lk.ref("expense_article", g("Статья", ""), "Статья", required=True)),
                    "cashbox_id": str(await lk.cashbox(g("Касса", ""))),
                    "amount": str(num(g("Сумма", ""), "Сумма")),
                    "exclude_from_pnl": yes(g("Не в P&L", "")),
                    "spent_at": f"{d.isoformat()}T12:00:00+05:00" if d else None,
                    "comment": g("Комментарий") or None,
                }
                ops.append(Op([i], "POST", "/expenses", body))
        except RowError as e:
            errors[i] = str(e)

    # документы, собранные из нескольких строк
    for key, grp in groups.items():
        rows_ = [r for r in grp["rows"] if r not in errors]
        try:
            if kind == "prices":
                pt, start = key
                items = [{"product_id": str(p), "price": v} for p, v in grp["items"].items()]
                body = {
                    "price_type_id": str(pt),
                    "effective_from": f"{start.isoformat()}T00:00:00+05:00" if start else None,
                    "items": items,
                    "comment": "Импорт",
                }
                ops.append(Op(rows_, "POST", "/price-lists", _check(PriceListIn, body)))
            elif kind == "stock":
                (wh,) = key
                body = {
                    "kind": "adjustment",
                    "warehouse_id": str(wh),
                    "reason": "Ввод остатков",
                    "comment": "Импорт остатков",
                    "lines": list(grp["lines"].values()),
                }
                ops.append(Op(rows_, "POST", "/stock-docs?action=draft", _check(DocIn, body)))
            elif kind in ("orders", "shelf_returns"):
                d, cl, ag, a, b = key
                body: dict[str, Any] = {
                    "kind": "sale" if kind == "orders" else "shelf_return",
                    "client_id": str(cl),
                    "agent_id": str(ag) if ag else None,
                    "ordered_at": f"{d.isoformat()}T09:00:00+05:00",
                    "source": "import",
                    "comment": "Импорт",
                    "lines": grp["lines"],
                }
                if kind == "orders":
                    body.update(price_type_id=str(a) if a else None, warehouse_id=str(b) if b else None)
                else:
                    body["return_reason_id"] = str(a)
                ops.append(Op(rows_, "POST", "/orders", _check(OrderIn, body)))
        except RowError as e:
            for r in rows_:
                errors[r] = str(e)
    return [o for o in ops if o.rows], errors


# ---------- эндпоинты ----------
class KindInfo(BaseModel):
    kind: str
    title: str
    headers: list[str]
    required: list[str]


@router.get("/kinds", response_model=list[KindInfo])
async def kinds(_: CurrentUser):
    return [KindInfo(kind=k, title=s.title, headers=s.headers, required=s.required) for k, s in SPECS.items()]


class RowResult(BaseModel):
    row: int
    error: str


class ImportResult(BaseModel):
    total: int
    valid: int
    documents: int
    errors: list[RowResult]
    imported: int = 0
    dry_run: bool


@router.post("/{kind}", response_model=ImportResult)
async def run_import(
    kind: str,
    request: Request,
    session: Session,
    user: CurrentUser,
    file: UploadFile = File(...),
    dry_run: bool = Query(True),
):
    spec = SPECS.get(kind)
    if spec is None:
        raise bad_request("bad_kind", "Неизвестный тип импорта")
    await check_perm(session, user, spec.perm)
    headers, rows = parse_file(file.filename or "", await file.read())
    if missing := [h for h in spec.required if h not in headers]:
        raise bad_request("missing_columns", f"В файле нет колонок: {', '.join(missing)}")
    ops, errors = await build(kind, rows, Lookups(session))
    valid = len(rows) - len(errors)
    if dry_run:
        return ImportResult(total=len(rows), valid=valid, documents=len(ops), errors=_errs(errors), dry_run=True)
    await session.rollback()  # дальше работают отдельные запросы к API; своя транзакция не нужна
    imported = 0
    transport = httpx.ASGITransport(app=request.app)
    auth = {"Authorization": request.headers.get("authorization", "")}
    async with httpx.AsyncClient(
        transport=transport, base_url="http://import.local/api", headers=auth, timeout=60
    ) as api:
        for op in ops:
            steps = [(op.method, op.path, op.body), *op.then]
            for method, path, body in steps:
                resp = await api.request(method, path, json=body)
                if resp.status_code >= 400:
                    msg = _api_error(resp)
                    for r in op.rows:
                        errors[r] = msg
                    break
            else:
                imported += len(op.rows)
    return ImportResult(
        total=len(rows), valid=imported, documents=len(ops), errors=_errs(errors), imported=imported, dry_run=False
    )


def _errs(errors: dict[int, str]) -> list[RowResult]:
    return [RowResult(row=r, error=e) for r, e in sorted(errors.items())]


def _api_error(resp: httpx.Response) -> str:
    try:
        d = resp.json().get("detail")
    except ValueError:
        return f"Ошибка сервера ({resp.status_code})"
    if isinstance(d, dict):
        return d.get("message") or str(d)
    if isinstance(d, list):  # ошибки валидации FastAPI
        return "; ".join(str(x.get("msg")) for x in d)[:300]
    return str(d)[:300]
