import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { isServerMode } from "@/api/auth";
import { errorText } from "@/api/http";
import { loadMovements, loadStock } from "@/api/stockDocs";
import type { Column, ListDef, Row } from "@/components/types";
import { ListPage } from "@/pages/ListPage";
import { db } from "@/mocks/db";
import { docRoutes } from "./warehouseDocs";
import { stockImport } from "./importSpecs";
import { options } from "@/api/client";
import { ImportPage } from "./orders";

const DOC_STATUSES = ["Черновик", "На подтверждении", "Подтверждён"];
const docBulk = [
  {
    label: "Подтвердить",
    patch: { status: "Подтверждён" },
    confirm: "Подтвердить выбранные документы? Остатки на складе изменятся.",
  },
  { label: "Удалить", remove: true },
];
const whFilter = {
  key: "warehouse",
  label: "Склад",
  options: () => options("warehouses"),
};

const docList = (
  title: string,
  coll: string,
  columns: Column[],
  newHref: string,
  filters: ListDef["filters"] = [whFilter],
): ListDef => ({
  title,
  collection: coll,
  rowLink: (r) => `${newHref.replace(/\/new$/, "")}/${r.id}`,
  dateField: "date",
  columns: [...columns, { key: "status", title: "Статус", kind: "status" }],
  filters: [
    ...(filters ?? []),
    { key: "status", label: "Статус", options: DOC_STATUSES },
  ],
  create: { href: newHref },
  bulk: docBulk,
  importExcel: true,
});

const stockCols: Column[] = [
  { key: "code", title: "Код" },
  { key: "product", title: "Товар" },
  { key: "category", title: "Категория" },
  { key: "brand", title: "Бренд" },
  { key: "sku", title: "Артикул", hidden: true },
  { key: "inBlock", title: "Шт в блоке", kind: "number", hidden: true },
  { key: "warehouse", title: "Склад" },
  { key: "onHand", title: "Фактический остаток", kind: "number", total: true },
  {
    key: "reserved",
    title: "Новые заявки (резерв)",
    kind: "number",
    total: true,
  },
  {
    key: "available",
    title: "Доступно для продажи",
    kind: "number",
    total: true,
  },
  { key: "sum", title: "Сумма по себестоимости", kind: "money", total: true },
];
const stockFilters = [
  whFilter,
  { key: "category", label: "Категория" },
  { key: "brand", label: "Бренд" },
];

// computed reports
const movements = () =>
  db.stock
    .slice(0, 40)
    .map((s, i) => ({
      id: s.id,
      product: s.product,
      warehouse: s.warehouse,
      start: s.onHand + 40 - (i % 9),
      income: 60 + (i % 7) * 5,
      sales: 50 + (i % 11) * 3,
      returns: i % 4,
      writeoff: i % 6 === 0 ? 2 : 0,
      transfer: 0,
      end: s.onHand,
    }));
const daily = () =>
  Array.from({ length: 14 }, (_, i) => {
    const d = new Date(2026, 11, 13 - i);
    return {
      id: String(i),
      date: d.toISOString(),
      sales: 30_000_000 + ((i * 7919) % 20) * 1_000_000,
      qty: 900 + ((i * 31) % 300),
      stock: 114000 - i * 120,
      stockSum: 3_100_000_000 - i * 9_000_000,
    };
  });
const profit = () =>
  db.productCategories.map((c, i) => {
    const sales = 40_000_000 + i * 9_000_000;
    const cost = Math.round(sales * 0.79);
    return {
      id: c.id,
      category: c.name,
      qty: 400 + i * 60,
      sales,
      cost,
      gross: sales - cost,
      margin: Math.round(((sales - cost) / sales) * 100),
    };
  });

/** Серверный отчёт за дату/период: поля периода над таблицей, строки — с сервера. */
export function ServerReport({
  def,
  period,
  load,
}: {
  def: ListDef;
  period: boolean;
  load: (from: string, to: string) => Promise<Row[]>;
}) {
  const today = new Date().toLocaleDateString("sv-SE"); // локальная дата, не UTC
  const [from, setFrom] = useState(today.slice(0, 8) + "01");
  const [to, setTo] = useState(today);
  const q = useQuery({
    queryKey: ["report", def.title, from, to],
    queryFn: () => load(`${from}T00:00:00`, `${to}T23:59:59`),
  });
  const d = useMemo<ListDef>(
    () => ({
      ...def,
      collection: undefined,
      rows: () => q.data ?? [],
      note: (
        <div className="card card-pad row">
          {period && (
            <label className="field" style={{ width: 200 }}>
              С даты
              <input
                className="input"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>
          )}
          <label className="field" style={{ width: 200 }}>
            {period ? "По дату" : "Дата"}
            <input
              className="input"
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          {q.isFetching && <span className="small muted">Загрузка…</span>}
          {q.error && (
            <span className="small" style={{ color: "var(--red)" }}>
              {errorText(q.error)}
            </span>
          )}
        </div>
      ),
    }),
    [def, q.data, q.isFetching, q.error, from, to, period],
  );
  return <ListPage def={d} />;
}

export const warehousePages: Record<string, () => ReactNode> = {
  ...docRoutes,
  "/warehouse/list": () => (
    <ListPage
      def={{
        title: "Склады",
        collection: "warehouses",
        columns: [
          { key: "name", title: "Склад" },
          { key: "kind", title: "Тип" },
          { key: "direction", title: "Направление торговли" },
          { key: "storekeeper", title: "Кладовщик" },
          { key: "agents", title: "Агентов", kind: "number" },
          { key: "expeditors", title: "Экспедиторов", kind: "number" },
        ],
        filters: [{ key: "kind", label: "Тип" }],
        create: {
          title: "Склад",
          fields: [
            { key: "name", label: "Название", required: true },
            {
              key: "kind",
              label: "Тип",
              type: "select",
              options: ["Основной", "Van-selling", "Брак"],
              required: true,
            },
            {
              key: "direction",
              label: "Направление торговли",
              type: "select",
              options: () => options("tradeDirections"),
              hint: "У направления один основной склад",
            },
            {
              key: "storekeeper",
              label: "Кладовщик / ответственный",
              type: "select",
              options: () => [...options("storekeepers"), ...options("agents")],
            },
            {
              key: "agentsList",
              label: "Агенты",
              type: "multi",
              options: () => options("agents"),
            },
            {
              key: "expeditorsList",
              label: "Экспедиторы",
              type: "multi",
              options: () => options("expeditors"),
            },
            {
              key: "active",
              label: "Активный",
              type: "checkbox",
              default: true,
            },
          ],
        },
        editable: true,
        activeToggle: true,
      }}
    />
  ),
  "/warehouse/stock": () => (
    <ListPage
      def={{
        title: "Остатки",
        sub: "Доступно = фактический остаток − резерв по заказам «Новый» и «На одобрении»",
        collection: "stock",
        columns: stockCols,
        filters: stockFilters,
        extraButtons: [
          { label: "Движение товаров", href: "/warehouse/movements" },
        ],
        pageSize: 50,
      }}
    />
  ),
  "/warehouse/purchases": () => (
    <ListPage
      def={docList(
        "Поступления",
        "purchases",
        [
          { key: "code", title: "Документ" },
          { key: "date", title: "Дата поступления", kind: "date" },
          { key: "supplier", title: "Поставщик" },
          { key: "warehouse", title: "Склад" },
          { key: "blocks", title: "В блоках", kind: "number", total: true },
          { key: "qty", title: "В штуках", kind: "number", total: true },
          { key: "sum", title: "Сумма", kind: "money", total: true },
          { key: "createdAt", title: "Создан", kind: "datetime", hidden: true },
          { key: "comment", title: "Комментарий", hidden: true },
        ],
        "/warehouse/purchases/new",
        [whFilter, { key: "supplier", label: "Поставщик" }],
      )}
    />
  ),
  "/warehouse/purchases/drafts": () => (
    <ListPage
      def={{
        ...docList(
          "Неподтверждённые поступления",
          "purchases",
          [
            { key: "code", title: "Документ" },
            { key: "date", title: "Дата", kind: "date" },
            { key: "supplier", title: "Поставщик" },
            { key: "warehouse", title: "Склад" },
            { key: "sum", title: "Сумма", kind: "money", total: true },
          ],
          "/warehouse/purchases/new",
        ),
        tabs: [
          {
            title: "Ждут подтверждения",
            filter: (r) => r.status !== "Подтверждён",
          },
        ],
      }}
    />
  ),
  "/warehouse/supplier-returns": () => (
    <ListPage
      def={docList(
        "Возвраты поставщикам",
        "supplierReturns",
        [
          { key: "code", title: "Документ" },
          { key: "date", title: "Дата", kind: "date" },
          { key: "supplier", title: "Поставщик" },
          { key: "warehouse", title: "Склад" },
          { key: "qty", title: "Кол-во", kind: "number", total: true },
          { key: "sum", title: "Сумма", kind: "money", total: true },
          { key: "comment", title: "Комментарий" },
        ],
        "/warehouse/supplier-returns/new",
      )}
    />
  ),
  "/warehouse/adjustments": () => (
    <ListPage
      def={docList(
        "Корректировки",
        "adjustments",
        [
          { key: "code", title: "Документ" },
          { key: "date", title: "Дата", kind: "date" },
          { key: "warehouse", title: "Склад" },
          { key: "qty", title: "Кол-во (±)", kind: "number", total: true },
          { key: "sum", title: "Сумма (±)", kind: "money", total: true },
          { key: "comment", title: "Комментарий" },
          { key: "createdBy", title: "Кто создал" },
        ],
        "/warehouse/adjustments/new",
      )}
    />
  ),
  "/warehouse/transfers": () => (
    <ListPage
      def={docList(
        "Перемещения товаров",
        "transfers",
        [
          { key: "code", title: "Документ" },
          { key: "date", title: "Дата", kind: "date" },
          { key: "from", title: "Со склада" },
          { key: "to", title: "На склад" },
          { key: "kind", title: "Тип" },
          { key: "qty", title: "Кол-во", kind: "number", total: true },
          { key: "blocks", title: "Блоки", kind: "number", total: true },
          { key: "comment", title: "Комментарий", hidden: true },
        ],
        "/warehouse/transfers/new",
        [
          { key: "from", label: "Со склада" },
          { key: "to", label: "На склад" },
          { key: "kind", label: "Тип" },
        ],
      )}
    />
  ),
  "/warehouse/writeoffs": () => (
    <ListPage
      def={docList(
        "Списания",
        "writeoffs",
        [
          { key: "code", title: "Документ" },
          { key: "date", title: "Дата списания", kind: "date" },
          { key: "warehouse", title: "Склад" },
          { key: "qty", title: "Кол-во", kind: "number", total: true },
          { key: "sum", title: "Сумма (оценка)", kind: "money", total: true },
          { key: "comment", title: "Причина" },
        ],
        "/warehouse/writeoffs/new",
      )}
    />
  ),
  "/warehouse/stock-recommended": () => (
    <ListPage
      def={{
        title: "Остатки (рекомендуемый запас)",
        sub: "Мин. запас = средние продажи за 14 дней × срок поставки",
        rows: () =>
          db.stock.map((s) => ({
            ...s,
            need: Math.max(0, s.minStock - s.available),
            state: s.available < s.minStock ? "Заказать" : "Норма",
          })),
        columns: [
          { key: "product", title: "Товар" },
          { key: "warehouse", title: "Склад" },
          { key: "available", title: "Доступно", kind: "number" },
          { key: "minStock", title: "Рекомендуемый запас", kind: "number" },
          { key: "need", title: "Заказать", kind: "number", total: true },
          {
            key: "state",
            title: "Состояние",
            render: (r) => (
              <span
                className={`badge ${r.state === "Заказать" ? "orange" : "green"}`}
              >
                {r.state}
              </span>
            ),
          },
        ],
        filters: [...stockFilters, { key: "state", label: "Состояние" }],
      }}
    />
  ),
  "/warehouse/stock-on-date": () => {
    const def: ListDef = {
      title: "Остатки на определённую дату",
      columns: stockCols.filter(
        (c) => !["reserved", "available"].includes(c.key),
      ),
      filters: stockFilters,
    };
    if (isServerMode())
      return (
        <ServerReport
          def={def}
          period={false}
          load={(_from, to) => loadStock(new Date(to).toISOString())}
        />
      );
    return (
      <ListPage
        def={{
          ...def,
          note: (
            <div className="card card-pad row">
              <label className="field" style={{ width: 220 }}>
                Дата
                <input
                  className="input"
                  type="date"
                  defaultValue="2026-12-01"
                />
              </label>
            </div>
          ),
          collection: "stock",
        }}
      />
    );
  },
  "/warehouse/lots": () => (
    <ListPage
      def={{
        title: "Остатки по партиям",
        sub: "Списание идёт по FIFO — сначала самые ранние партии",
        collection: "lots",
        columns: [
          { key: "product", title: "Товар" },
          { key: "warehouse", title: "Склад" },
          { key: "receivedAt", title: "Дата прихода", kind: "date" },
          { key: "expiresAt", title: "Годен до", kind: "date" },
          { key: "cost", title: "Себестоимость", kind: "money" },
          { key: "qtyIn", title: "Пришло", kind: "number" },
          { key: "qtyLeft", title: "Осталось", kind: "number", total: true },
        ],
        filters: [whFilter],
        pageSize: 50,
      }}
    />
  ),
  "/warehouse/stock-pivot": () => (
    <ListPage
      def={{
        title: "Отчёт по остаткам (pivot)",
        rows: () =>
          db.productCategories.map((c) => {
            const rows = db.stock.filter((s) => s.category === c.name);
            const by = (w: number) =>
              rows
                .filter((s) => s.warehouse === db.warehouses[w].name)
                .reduce((a, s) => a + s.onHand, 0);
            return {
              id: c.id,
              category: c.name,
              w0: by(0),
              w1: by(1),
              w2: by(2),
              total: rows.reduce((a, s) => a + s.onHand, 0),
              sum: rows.reduce((a, s) => a + s.sum, 0),
            };
          }),
        columns: [
          { key: "category", title: "Категория" },
          {
            key: "w0",
            title: db.warehouses[0].name,
            kind: "number",
            total: true,
          },
          {
            key: "w1",
            title: db.warehouses[1].name,
            kind: "number",
            total: true,
          },
          {
            key: "w2",
            title: db.warehouses[2].name,
            kind: "number",
            total: true,
          },
          { key: "total", title: "Всего, шт", kind: "number", total: true },
          { key: "sum", title: "Сумма", kind: "money", total: true },
        ],
        search: false,
      }}
    />
  ),
  "/warehouse/purchase-report": () => (
    <ListPage
      def={{
        title: "Отчёт по поступлениям",
        collection: "purchases",
        dateField: "date",
        columns: [
          { key: "date", title: "Дата", kind: "date" },
          { key: "code", title: "Документ" },
          { key: "supplier", title: "Поставщик" },
          { key: "warehouse", title: "Склад" },
          { key: "qty", title: "Кол-во", kind: "number", total: true },
          { key: "sum", title: "Сумма", kind: "money", total: true },
        ],
        filters: [whFilter, { key: "supplier", label: "Поставщик" }],
      }}
    />
  ),
  "/warehouse/purchase-pivot": () => (
    <ListPage
      def={{
        title: "Отчёт по поступлениям (pivot)",
        rows: () =>
          db.suppliers.map((s) => {
            const r = db.purchases.filter((p) => p.supplier === s.name);
            return {
              id: s.id,
              supplier: s.name,
              docs: r.length,
              qty: r.reduce((a, p) => a + p.qty, 0),
              sum: r.reduce((a, p) => a + p.sum, 0),
            };
          }),
        columns: [
          { key: "supplier", title: "Поставщик" },
          { key: "docs", title: "Документов", kind: "number", total: true },
          { key: "qty", title: "Кол-во", kind: "number", total: true },
          { key: "sum", title: "Сумма", kind: "money", total: true },
        ],
      }}
    />
  ),
  "/warehouse/profit": () => (
    <ListPage
      def={{
        title: "Склад: финансовый отчёт",
        sub: "Себестоимость — по партиям FIFO",
        rows: profit,
        columns: [
          { key: "category", title: "Категория" },
          { key: "qty", title: "Продано, шт", kind: "number", total: true },
          { key: "sales", title: "Выручка", kind: "money", total: true },
          { key: "cost", title: "Себестоимость", kind: "money", total: true },
          {
            key: "gross",
            title: "Валовая прибыль",
            kind: "money",
            total: true,
          },
          { key: "margin", title: "Маржа", kind: "percent" },
        ],
        dateField: "none",
      }}
    />
  ),
  "/warehouse/material": () => (
    <ListPage
      def={{
        title: "Материальный отчёт",
        sub: "Остаток на начало + приход − расход = остаток на конец (в сумме по себестоимости)",
        rows: () =>
          movements().map((m) => ({
            ...m,
            startSum: m.start * 20000,
            inSum: m.income * 20000,
            outSum: (m.sales + m.writeoff) * 20000,
            endSum: m.end * 20000,
          })),
        columns: [
          { key: "product", title: "Товар" },
          { key: "warehouse", title: "Склад" },
          { key: "startSum", title: "На начало", kind: "money", total: true },
          { key: "inSum", title: "Приход", kind: "money", total: true },
          { key: "outSum", title: "Расход", kind: "money", total: true },
          { key: "endSum", title: "На конец", kind: "money", total: true },
        ],
        filters: [whFilter],
        dateField: "none",
      }}
    />
  ),
  "/warehouse/daily": () => (
    <ListPage
      def={{
        title: "Продажи и остатки по дням",
        rows: daily,
        columns: [
          { key: "date", title: "Дата", kind: "date" },
          { key: "qty", title: "Продано, шт", kind: "number", total: true },
          { key: "sales", title: "Продажи, сум", kind: "money", total: true },
          { key: "stock", title: "Остаток, шт", kind: "number" },
          { key: "stockSum", title: "Остаток, сум", kind: "money" },
        ],
        dateField: "date",
      }}
    />
  ),
  "/warehouse/movements": () => {
    const def: ListDef = {
      title: "Отчёт по движению товаров",

      columns: [
        { key: "product", title: "Товар" },
        { key: "warehouse", title: "Склад" },
        { key: "start", title: "На начало", kind: "number", total: true },
        { key: "income", title: "Приход", kind: "number", total: true },
        { key: "sales", title: "Продажа", kind: "number", total: true },
        { key: "returns", title: "Возвраты", kind: "number", total: true },
        { key: "writeoff", title: "Списание", kind: "number", total: true },
        { key: "transfer", title: "Перемещение", kind: "number", total: true },
        { key: "end", title: "На конец", kind: "number", total: true },
      ],
      filters: [whFilter],
      dateField: "none",
    };
    if (isServerMode())
      return (
        <ServerReport
          def={{
            ...def,
            sub: "Продажи и возвраты клиентов появятся вместе с модулем заказов",
          }}
          period
          load={(from, to) =>
            loadMovements(
              new Date(from).toISOString(),
              new Date(to).toISOString(),
            )
          }
        />
      );
    return <ListPage def={{ ...def, rows: movements }} />;
  },
  "/warehouse/import": () => (
    <ImportPage title="Импорт остатков" spec={stockImport} />
  ),
};
