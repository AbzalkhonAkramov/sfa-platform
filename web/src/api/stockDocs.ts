// Склад (этап 3): документы, остатки, партии, движение — на сервере.
// В демо-режиме страницы продолжают работать на mock-данных (см. warehouseDocs.tsx).
import { db, type Row } from "@/mocks/db";
import { ApiError, http } from "./http";
import type { Adapter } from "./remoteRef";

export type WebDocKind =
  "purchase" | "transfer" | "adjustment" | "writeoff" | "supplierReturn";
export const SERVER_KIND: Record<WebDocKind, string> = {
  purchase: "purchase",
  transfer: "transfer",
  adjustment: "adjustment",
  writeoff: "writeoff",
  supplierReturn: "supplier_return",
};
export const DOC_COLL: Record<WebDocKind, string> = {
  purchase: "purchases",
  transfer: "transfers",
  adjustment: "adjustments",
  writeoff: "writeoffs",
  supplierReturn: "supplierReturns",
};

export const STATUS_NAME: Record<string, string> = {
  draft: "Черновик",
  pending: "На подтверждении",
  confirmed: "Подтверждён",
  cancelled: "Отменён",
};
const TRANSFER_KIND: Record<string, string> = {
  Обычное: "regular",
  "Загрузка машины": "van_load",
  "Выгрузка машины": "van_unload",
};
const TRANSFER_NAME = Object.fromEntries(
  Object.entries(TRANSFER_KIND).map(([a, b]) => [b, a]),
);

const byId = (coll: string, id: string | null | undefined) =>
  id ? (db[coll] ?? []).find((r) => r.id === id) : undefined;
const nameOf = (coll: string, id: string | null | undefined) =>
  byId(coll, id)?.name ?? "";
function idOf(
  coll: string,
  name: unknown,
  label: string,
  required = false,
): string | null {
  if (!name) {
    if (required) throw new ApiError(422, "required", `Укажите: ${label}`);
    return null;
  }
  const r = (db[coll] ?? []).find((x) => x.name === name);
  if (!r) throw new ApiError(422, "unknown", `${label}: «${name}» не найдено`);
  return r.id;
}
const num = (v: unknown) => Number(v ?? 0);

/** Строка документа в формате веба */
export function lineRow(l: any, docId: string): Row {
  const p = byId("products", l.product_id);
  const qty = num(l.qty);
  const inBlock = Number(p?.inBlock) || 1;
  return {
    id: l.id,
    docId,
    productId: l.product_id,
    product: p?.name ?? "—",
    category: p?.category ?? "",
    price: num(l.price),
    blocks: Math.trunc(qty / inBlock),
    qty,
    qtyBook: l.qty_book === null ? null : num(l.qty_book),
    sum: num(l.sum),
    expiresAt: l.expires_at ?? "",
  };
}

/** Шапка документа в формате веба */
export function docRow(d: any): Row {
  return {
    id: d.id,
    code: d.number,
    kindCode: d.kind,
    date: d.doc_date,
    status: STATUS_NAME[d.status] ?? d.status,
    statusCode: d.status,
    warehouse: nameOf("warehouses", d.warehouse_id),
    from: nameOf("warehouses", d.warehouse_id),
    to: nameOf("warehouses", d.to_warehouse_id),
    supplier: nameOf("suppliers", d.supplier_id),
    priceType: nameOf("priceTypes", d.price_type_id),
    salePriceType: nameOf("priceTypes", d.sale_price_type_id),
    kind: d.transfer_kind
      ? (TRANSFER_NAME[d.transfer_kind] ?? d.transfer_kind)
      : undefined,
    comment: d.comment ?? "",
    reason: d.reason ?? "",
    extraCost: num(d.extra_cost),
    qty: num(d.qty),
    lines: d.lines_count,
    sum: num(d.sum),
    costSum: d.cost_sum === null ? null : num(d.cost_sum),
    createdAt: d.created_at,
    createdBy: d.created_by_name ?? "",
    updatedAt: d.updated_at,
    confirmedAt: d.confirmed_at,
    confirmedBy: d.confirmed_by_name ?? "",
  };
}

export type EditorLine = {
  productId: string;
  price: number;
  blocks: number;
  qty: number;
  inBlock: number;
  expires?: string;
};

function body(kind: WebDocKind, v: Record<string, any>, lines: EditorLine[]) {
  const transfer = kind === "transfer";
  return {
    kind: SERVER_KIND[kind],
    doc_date: v.date ? new Date(v.date).toISOString() : null,
    warehouse_id: idOf(
      "warehouses",
      transfer ? v.from : v.warehouse,
      transfer ? "Со склада" : "Склад",
      true,
    ),
    to_warehouse_id: transfer
      ? idOf("warehouses", v.to, "На склад", true)
      : null,
    supplier_id:
      kind === "purchase" || kind === "supplierReturn"
        ? idOf("suppliers", v.supplier, "Поставщик", true)
        : null,
    price_type_id: idOf("priceTypes", v.priceType, "Тип цены"),
    sale_price_type_id: idOf(
      "priceTypes",
      v.salePriceType,
      "Тип цены (продажа)",
    ),
    transfer_kind: transfer ? (TRANSFER_KIND[v.kind] ?? "regular") : null,
    comment: v.comment || null,
    extra_cost: kind === "purchase" ? Number(v.extraCost) || 0 : 0,
    lines: lines.map((l) => ({
      product_id: l.productId,
      qty: l.blocks * l.inBlock + l.qty,
      price: Number(l.price) || 0,
      expires_at: l.expires || null,
    })),
  };
}

/** Кнопка редактора → действие сервера */
export const actionOf = (label: string) =>
  label.includes("черновик")
    ? "draft"
    : label.includes("подтвержд")
      ? "submit"
      : label.includes("Провести")
        ? "confirm"
        : undefined;

export const stockDocsApi = {
  get: async (id: string) => {
    const d = await http<any>(`/stock-docs/${id}`);
    return {
      doc: docRow(d),
      lines: (d.lines as any[]).map((l) => lineRow(l, d.id)),
    };
  },
  save: async (
    kind: WebDocKind,
    v: Record<string, any>,
    lines: EditorLine[],
    label: string,
    editId?: string,
  ) => {
    const action = actionOf(label);
    const q = action ? `?action=${action}` : "";
    const d = editId
      ? await http<any>(`/stock-docs/${editId}${q}`, {
          method: "PUT",
          json: body(kind, v, lines),
        })
      : await http<any>(`/stock-docs${q}`, {
          method: "POST",
          json: body(kind, v, lines),
        });
    return docRow(d);
  },
  confirm: async (id: string) =>
    docRow(await http(`/stock-docs/${id}/confirm`, { method: "POST" })),
  cancel: async (id: string) =>
    docRow(await http(`/stock-docs/${id}/cancel`, { method: "POST" })),
  remove: async (id: string) => http(`/stock-docs/${id}`, { method: "DELETE" }),
  history: async (id: string) =>
    (await http<any[]>(`/stock-docs/${id}/history`)).map((h) => ({
      at: h.at,
      by: h.user_name ?? "—",
      action: h.action,
      head: h.snapshot
        ? docRow({
            ...h.snapshot,
            id,
            doc_date: h.snapshot.doc_date,
            lines_count: h.snapshot.lines?.length ?? 0,
            qty: (h.snapshot.lines ?? []).reduce(
              (s: number, l: any) => s + num(l.qty),
              0,
            ),
            sum: (h.snapshot.lines ?? []).reduce(
              (s: number, l: any) => s + num(l.qty) * num(l.price),
              0,
            ),
            cost_sum: null,
          })
        : null,
      lines: (h.snapshot?.lines ?? []).map((l: any, i: number) =>
        lineRow({ ...l, id: String(i), sum: num(l.qty) * num(l.price) }, id),
      ),
    })),
};

const docAdapter = (kind: WebDocKind): Adapter => ({
  list: async () =>
    (
      await http<{ items: any[] }>(
        `/stock-docs?kind=${SERVER_KIND[kind]}&limit=5000`,
      )
    ).items.map(docRow),
  create: async () => {
    throw new ApiError(
      400,
      "use_editor",
      "Документ создаётся на странице документа",
    );
  },
  // массовые действия списка: «Подтвердить» приходит как patch { status: 'Подтверждён' }
  update: async (id, patch) => {
    if (patch.status === "Подтверждён") return stockDocsApi.confirm(id);
    if (patch.status === "Отменён") return stockDocsApi.cancel(id);
    throw new ApiError(
      400,
      "unsupported",
      "Изменить документ можно на его странице",
    );
  },
  remove: async (ids) => {
    for (const id of ids) await stockDocsApi.remove(id);
    return ids.length;
  },
});

// ---------- остатки и партии ----------
function stockRow(s: any): Row {
  const p = byId("products", s.product_id);
  const onHand = num(s.on_hand);
  const value = s.value === null ? null : num(s.value);
  return {
    id: `${s.warehouse_id}:${s.product_id}`,
    productId: s.product_id,
    warehouseId: s.warehouse_id,
    product: p?.name ?? "—",
    code: p?.code ?? "",
    sku: p?.sku ?? "",
    category: p?.category ?? "",
    brand: p?.brand ?? "",
    inBlock: p?.inBlock ?? 1,
    warehouse: nameOf("warehouses", s.warehouse_id),
    onHand,
    reserved: num(s.reserved),
    available: num(s.available),
    sum: value ?? 0,
    cost: value !== null && onHand ? Math.round(value / onHand) : 0,
    minStock: (Number(p?.inBlock) || 1) * 10,
    nearestExpiry: s.nearest_expiry ?? "",
  };
}
export const loadStock = async (at?: string) =>
  (await http<any[]>(`/stock${at ? `?at=${encodeURIComponent(at)}` : ""}`)).map(
    stockRow,
  );

const lotRow = (l: any): Row => ({
  id: l.id,
  productId: l.product_id,
  product: nameOf("products", l.product_id) || "—",
  warehouse: nameOf("warehouses", l.warehouse_id),
  receivedAt: l.received_at,
  expiresAt: l.expires_at ?? "",
  cost: l.unit_cost === null ? null : num(l.unit_cost),
  qtyIn: num(l.qty_in),
  qtyLeft: num(l.qty_left),
  doc: l.doc_number ?? "",
});

/** Отчёт о движении: колонки страницы ← виды документов сервера (продажи и возвраты появятся с модулем заказов). */
export async function loadMovements(from: string, to: string): Promise<Row[]> {
  const rows = await http<any[]>(
    `/stock/movements?date_from=${encodeURIComponent(from)}&date_to=${encodeURIComponent(to)}`,
  );
  return rows.map((m) => {
    const t = (k: string) => num(m.by_type[k]);
    return {
      id: `${m.warehouse_id}:${m.product_id}`,
      product: nameOf("products", m.product_id) || "—",
      warehouse: nameOf("warehouses", m.warehouse_id),
      start: num(m.start),
      income: t("purchase") + t("adjustment"),
      sales: t("order"),
      returns: t("return") - t("supplier_return"),
      writeoff: t("writeoff"),
      transfer: t("transfer"),
      end: num(m.end),
    };
  });
}

export const STOCK_ADAPTERS: Record<string, Adapter> = {
  ...Object.fromEntries(
    (Object.keys(DOC_COLL) as WebDocKind[]).map((k) => [
      DOC_COLL[k],
      docAdapter(k),
    ]),
  ),
  stock: {
    list: () => loadStock(),
    create: async () => {
      throw new ApiError(
        400,
        "readonly",
        "Остатки меняются только документами",
      );
    },
    update: async () => {
      throw new ApiError(
        400,
        "readonly",
        "Остатки меняются только документами",
      );
    },
  },
  lots: {
    list: async () => (await http<any[]>("/stock/lots")).map(lotRow),
    create: async () => {
      throw new ApiError(400, "readonly", "Партии создаются поступлениями");
    },
    update: async () => {
      throw new ApiError(400, "readonly", "Партии создаются поступлениями");
    },
  },
};
