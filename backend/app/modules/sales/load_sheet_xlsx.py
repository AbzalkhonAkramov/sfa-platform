"""Загрузочный лист по агенту (для водителя/экспедитора): товары строками, магазины колонками.

Один лист Excel на агента. Колонки: №, Продукты, Цена, Общее, по колонке на каждого клиента
(несколько заказов одного клиента складываются), Итог в коробках и в штуках.
Товары сгруппированы по категориям, бонусные строки — отдельным разделом «Бонусы».
"""

import io
from dataclasses import dataclass, field
from decimal import Decimal

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

THIN = Side(style="thin")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
F = Font(name="Calibri", size=11)
FB = Font(name="Calibri", size=11, bold=True)
GREEN = PatternFill("solid", fgColor="FF00FF00")
CAT = PatternFill("solid", fgColor="FFCCCCFF")
BONUS = PatternFill("solid", fgColor="FFBBCCCC")
UP = Alignment(horizontal="left", vertical="bottom", text_rotation=90, wrap_text=True)
UPC = Alignment(horizontal="center", vertical="center", text_rotation=90, wrap_text=True)
CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)
LEFT = Alignment(horizontal="left", vertical="center")
RIGHT_UP = Alignment(horizontal="right", vertical="center", text_rotation=90)

T = {
    "ru": {
        "title": "Загрузочный лист",
        "date": "Дата:",
        "agents": "Агенты:",
        "territory": "Территория:",
        "phone": "Телефон агента:",
        "expeditor": "Экспедитор",
        "products": "Продукты",
        "price": "Цена",
        "all": "Общее",
        "result": "Итог",
        "boxes": "в коробках",
        "pcs": "в штуках",
        "bonus": "Бонусы",
        "sum": "Общая сумма",
    },
    "uz": {
        "title": "Yuklash varaqasi",
        "date": "Sana:",
        "agents": "Agentlar:",
        "territory": "Hudud:",
        "phone": "Agent telefoni:",
        "expeditor": "Ekspeditor",
        "products": "Mahsulotlar",
        "price": "Narxi",
        "all": "Umumiy",
        "result": "Jami",
        "boxes": "qutida",
        "pcs": "donada",
        "bonus": "Bonuslar",
        "sum": "Umumiy summa",
    },
}


@dataclass
class Item:
    product_id: object
    name: str
    category: str
    price: Decimal
    per_box: int  # штук в коробке
    bonus: bool
    qty: dict[int, Decimal] = field(default_factory=dict)  # индекс клиента → кол-во


@dataclass
class Sheet:
    agent: str
    agent_phone: str
    date: str
    territory: str
    expeditor: str
    price_type: str
    clients: list[str] = field(default_factory=list)
    sums: list[Decimal] = field(default_factory=list)  # сумма заказов клиента (без бонусов)
    items: list[Item] = field(default_factory=list)


def _n(v: Decimal) -> int | float:
    return int(v) if v == v.to_integral_value() else float(v)


def _put(ws, row, col, value, font=F, align=None, fill=None, fmt=None):
    c = ws.cell(row=row, column=col, value=value)
    c.font, c.border = font, BOX
    if align:
        c.alignment = align
    if fill:
        c.fill = fill
    if fmt:
        c.number_format = fmt
    return c


def build(sheets: list[Sheet], lang: str = "ru") -> bytes:
    t = T[lang]
    wb = Workbook()
    wb.remove(wb.active)
    used: set[str] = set()
    for sh in sheets:
        title = "".join(ch for ch in sh.agent if ch not in r"[]:*?/\\")[:28] or "Agent"
        base, k = title, 2
        while title in used:
            title, k = f"{base[:25]} {k}", k + 1
        used.add(title)
        _sheet(wb.create_sheet(title), sh, t)
    if not wb.worksheets:
        wb.create_sheet("—")
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _sheet(ws, sh: Sheet, t: dict) -> None:
    nc = len(sh.clients)
    c0 = 6  # первая колонка клиента (F)
    cb, cp = c0 + nc, c0 + nc + 1  # «в коробках», «в штуках»
    last = cp
    # --- шапка: строки 1–6 ---
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=4)
    _put(ws, 1, 1, t["title"], Font(name="Calibri", size=14, bold=True), CENTER)
    head = [
        (t["date"], sh.date, FB),
        (t["agents"], sh.agent, FB),
        (t["territory"], sh.territory, F),
        (t["phone"], sh.agent_phone, F),
        (t["expeditor"], sh.expeditor, F),
    ]
    for i, (k, v, font) in enumerate(head, 2):
        ws.merge_cells(start_row=i, start_column=1, end_row=i, end_column=2)
        ws.merge_cells(start_row=i, start_column=3, end_row=i, end_column=4)
        _put(ws, i, 1, k, F, LEFT)
        _put(ws, i, 3, v, font, LEFT)
        for col in (2, 4):
            ws.cell(row=i, column=col).border = BOX
    ws.merge_cells(start_row=1, start_column=5, end_row=6, end_column=5)
    _put(ws, 1, 5, None)
    for j, name in enumerate(sh.clients):
        col = c0 + j
        ws.merge_cells(start_row=1, start_column=col, end_row=6, end_column=col)
        _put(ws, 1, col, name, Font(name="Arial", size=11), UP)
    ws.merge_cells(start_row=1, start_column=cb, end_row=1, end_column=cp)
    _put(ws, 1, cb, t["result"], F, CENTER)
    ws.cell(row=1, column=cp).border = BOX
    for col, label in ((cb, t["boxes"]), (cp, t["pcs"])):
        ws.merge_cells(start_row=2, start_column=col, end_row=7, end_column=col)
        _put(ws, 2, col, label, F, UPC)
    # --- заголовок таблицы: строка 7 ---
    _put(ws, 7, 1, "№", F, CENTER)
    ws.merge_cells(start_row=7, start_column=2, end_row=7, end_column=3)
    _put(ws, 7, 2, t["products"], Font(name="Calibri", size=14, bold=True), CENTER)
    ws.cell(row=7, column=3).border = BOX
    _put(ws, 7, 4, t["price"], F, CENTER)
    _put(ws, 7, 5, t["all"], F, CENTER, GREEN)
    for j in range(nc):
        _put(ws, 7, c0 + j, j + 1, F, CENTER, GREEN)
    # --- строки товаров ---
    r, num = 8, 0
    paid = [i for i in sh.items if not i.bonus]
    bonus = [i for i in sh.items if i.bonus]
    col_tot = [Decimal(0)] * nc

    def item_row(it: Item, with_price: bool) -> None:
        nonlocal r, num
        num += 1
        total = sum(it.qty.values(), Decimal(0))
        _put(ws, r, 1, num)
        ws.merge_cells(start_row=r, start_column=2, end_row=r, end_column=3)
        _put(ws, r, 2, it.name)
        ws.cell(row=r, column=3).border = BOX
        _put(ws, r, 4, _n(it.price) if with_price else None, fmt="#,##0")
        _put(ws, r, 5, _n(total))
        for j in range(nc):
            q = it.qty.get(j)
            _put(ws, r, c0 + j, _n(q) if q else None)
            if q:
                col_tot[j] += q
        per = max(it.per_box, 1)
        boxes, pcs = divmod(total, per) if per > 1 else (Decimal(0), total)
        _put(ws, r, cb, _n(boxes) if boxes else None)
        _put(ws, r, cp, _n(pcs) if pcs else None)
        r += 1

    def band(text: str, fill, qty: Decimal | None, size: int = 9) -> None:
        nonlocal r
        for col in range(1, last + 1):
            ws.cell(row=r, column=col).border = BOX
            ws.cell(row=r, column=col).fill = fill
        ws.merge_cells(start_row=r, start_column=2, end_row=r, end_column=3)
        _put(ws, r, 2, text, Font(name="Calibri", size=size, bold=True), CENTER, fill)
        if qty is not None:
            _put(ws, r, 5, _n(qty), fill=fill)
        r += 1

    cats: dict[str, list[Item]] = {}
    for it in paid:
        cats.setdefault(it.category, []).append(it)
    for cat in sorted(cats, key=str.lower):
        rows = sorted(cats[cat], key=lambda i: i.name.lower())
        band(cat, CAT, sum((sum(i.qty.values(), Decimal(0)) for i in rows), Decimal(0)))
        for it in rows:
            item_row(it, True)
    if bonus:
        band(t["bonus"], BONUS, None, 14)
        num = 0
        for it in sorted(bonus, key=lambda i: i.name.lower()):
            item_row(it, False)
    # --- итоги ---
    ws.merge_cells(start_row=r, start_column=2, end_row=r, end_column=3)
    for col in range(1, last + 1):
        ws.cell(row=r, column=col).border = BOX
    _put(ws, r, 2, t["all"], F, CENTER)
    _put(ws, r, 5, _n(sum(col_tot, Decimal(0))), fill=GREEN)
    for j in range(nc):
        _put(ws, r, c0 + j, _n(col_tot[j]), fill=GREEN)
    r += 1
    ws.merge_cells(start_row=r, start_column=2, end_row=r, end_column=3)
    for col in range(1, last + 1):
        ws.cell(row=r, column=col).border = BOX
    _put(ws, r, 2, t["sum"], F, Alignment(horizontal="right", vertical="center"))
    _put(ws, r, 4, sh.price_type, F, UPC)
    _put(ws, r, 5, _n(sum(sh.sums, Decimal(0))), F, RIGHT_UP, fmt="#,##0")
    for j in range(nc):
        _put(ws, r, c0 + j, _n(sh.sums[j]), F, RIGHT_UP, fmt="#,##0")
    ws.row_dimensions[r].height = 60
    for row in (1, 7):
        ws.row_dimensions[row].height = 18.75
    # --- ширины и печать ---
    for col, w in {"A": 4, "B": 15, "C": 25, "D": 10, "E": 10}.items():
        ws.column_dimensions[col].width = w
    for j in range(nc):
        ws.column_dimensions[get_column_letter(c0 + j)].width = 6
    ws.column_dimensions[get_column_letter(cb)].width = 6
    ws.column_dimensions[get_column_letter(cp)].width = 6
    ws.print_area = f"A1:{get_column_letter(last)}{r}"
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.orientation = "landscape" if nc > 10 else "portrait"
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.print_title_rows = "1:7"
    for side in ("left", "right", "top", "bottom"):
        setattr(ws.page_margins, side, 0.3)
