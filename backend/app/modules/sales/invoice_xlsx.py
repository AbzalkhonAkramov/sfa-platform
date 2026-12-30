"""Накладные в Excel: на каждый заказ — два одинаковых экземпляра рядом (A–E и G–K), каждый заказ с новой страницы."""

import io
import math
from dataclasses import dataclass, field
from decimal import Decimal

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, Side
from openpyxl.worksheet.pagebreak import Break

THIN = Side(style="thin")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
F = Font(name="Calibri", size=8)
FB = Font(name="Calibri", size=8, bold=True)
LEFT = Alignment(horizontal="left", vertical="center", wrap_text=True)
CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)
RIGHT = Alignment(horizontal="right", vertical="center", wrap_text=True)
WRAP = Alignment(vertical="center", wrap_text=True)
WIDTHS = {"A": 3, "B": 20, "C": 7, "D": 8, "E": 11, "F": 4}
NAME_CHARS = 24  # примерно столько символов 8-м кеглем влезает в строку колонки B

T = {
    "ru": {
        "sheet": "Накладные",
        "title": "ЗАКАЗ №{n} от {d}",
        "client": "Клиент",
        "address": "Адрес",
        "phone": "Тел",
        "agent": "Агент",
        "expeditor": "Экспедитор",
        "cols": ("№", "Наименование", "Кол-во", "Цена", "Сумма"),
        "total": "Итог",
        "cur": "сум",
        "gave": "Отпустил",
        "took": "Принял",
    },
    "uz": {
        "sheet": "Yuk xatlari",
        "title": "BUYURTMA №{n}, {d}",
        "client": "Mijoz",
        "address": "Manzil",
        "phone": "Tel",
        "agent": "Agent",
        "expeditor": "Ekspeditor",
        "cols": ("№", "Nomi", "Soni", "Narxi", "Summa"),
        "total": "Jami",
        "cur": "so'm",
        "gave": "Topshirdi",
        "took": "Qabul qildi",
    },
}


@dataclass
class InvoiceLine:
    name: str
    qty: Decimal
    price: Decimal
    sum: Decimal


@dataclass
class Invoice:
    number: str
    date: str  # дд.мм.гггг
    client: str
    address: str
    phone: str
    agent: str
    expeditor: str
    lines: list[InvoiceLine] = field(default_factory=list)


def _n(v: Decimal) -> int | float:
    return int(v) if v == v.to_integral_value() else float(v)


def build(invoices: list[Invoice], lang: str = "ru") -> bytes:
    t = T[lang]
    wb = Workbook()
    ws = wb.active
    ws.title = t["sheet"]
    for col, w in WIDTHS.items():
        ws.column_dimensions[col].width = w
        if col != "F":
            ws.column_dimensions[chr(ord(col) + 6)].width = w
    r = 1
    for inv in invoices:
        r = _block(ws, r, inv, t)
        ws.row_breaks.append(Break(id=r - 1))
    ws.print_area = f"A1:K{max(r - 1, 1)}"
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.orientation = "portrait"
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    for side in ("left", "right", "top", "bottom"):
        setattr(ws.page_margins, side, 0.2)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _block(ws, r: int, inv: Invoice, t: dict) -> int:
    """Пишет один заказ (оба экземпляра), возвращает номер следующей свободной строки."""
    head = [
        (t["title"].format(n=inv.number, d=inv.date), FB),
        (f"{t['client']}: {inv.client}", F),
        (f"{t['address']}: {inv.address}", F),
        (f"{t['phone']}: {inv.phone}", F),
        (f"{t['agent']}: {inv.agent}", F),
        (f"{t['expeditor']}: {inv.expeditor}", F),
    ]
    qty = sum((ln.qty for ln in inv.lines), Decimal(0))
    total = sum((ln.sum for ln in inv.lines), Decimal(0))
    for off in (0, 6):  # A–E и G–K

        def c(col: int, row: int, off: int = off):
            return ws.cell(row=row, column=col + off)

        for i, (text, font) in enumerate(head):
            row = r + i
            ws.merge_cells(start_row=row, start_column=1 + off, end_row=row, end_column=5 + off)
            cell = c(1, row)
            cell.value, cell.font, cell.alignment = text, font, LEFT
        row = r + len(head)
        for j, title in enumerate(t["cols"]):
            cell = c(1 + j, row)
            cell.value, cell.font, cell.alignment, cell.border = title, FB, CENTER, BOX
        for k, ln in enumerate(inv.lines, 1):
            row += 1
            vals = (k, ln.name, _n(ln.qty), _n(ln.price), _n(ln.sum))
            for j, v in enumerate(vals):
                cell = c(1 + j, row)
                cell.value, cell.font, cell.alignment, cell.border = v, F, WRAP, BOX
                if j >= 3:
                    cell.number_format = "#,##0"
            ws.row_dimensions[row].height = max(15, 11.25 * math.ceil(len(ln.name) / NAME_CHARS))
        row += 1
        for j in range(5):
            c(1 + j, row).border = BOX
        for col, v, al in ((2, t["total"], LEFT), (3, _n(qty), RIGHT), (5, f"{_n(total):,} {t['cur']}", RIGHT)):
            cell = c(col, row)
            cell.value, cell.font, cell.alignment = v, FB, al
        row += 1
        ws.merge_cells(start_row=row, start_column=2 + off, end_row=row, end_column=3 + off)
        ws.merge_cells(start_row=row, start_column=4 + off, end_row=row, end_column=5 + off)
        for col, v in ((2, f"{t['gave']}: _______________________"), (4, f"{t['took']}: _______________________")):
            cell = c(col, row)
            cell.value, cell.font, cell.alignment = v, F, WRAP
        ws.row_dimensions[row].height = 24.95
    return row + 1
