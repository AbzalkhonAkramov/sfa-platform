// Заказы и рейсы (этап 4) — на сервере. Строки заказов и шапки кладутся в кэш `db`,
// чтобы синхронные части интерфейса (печать, карта, рейсы) работали без изменений.
import { db, type Row } from '@/mocks/db';
import { openPrint, type PrintKind } from '@/lib/print';
import { ApiError, downloadFile, errorText, http } from './http';
import { isServerMode } from './auth';
import { paymentsApi } from './finance';
import type { Adapter } from './remoteRef';

export const ORDER_STATUS: Record<string, string> = {
  pending_approval: 'На одобрении',
  new: 'Новый',
  shipped: 'Отгружен',
  delivered: 'Доставлен',
  returned: 'Возврат',
  cancelled: 'Отменён',
  rejected: 'Отклонён',
};
export const ORDER_KIND: Record<string, string> = { sale: 'Продажа', shelf_return: 'Возврат с полки', exchange: 'Обмен' };
const KIND_CODE = Object.fromEntries(Object.entries(ORDER_KIND).map(([a, b]) => [b, a]));
const SOURCE: Record<string, string> = { web: 'Веб', mobile: 'Мобильное приложение', import: 'Импорт' };
const TRIP_STATUS: Record<string, string> = { loading: 'Загружается', on_route: 'В пути', done: 'Завершён' };
const TRIP_CODE = Object.fromEntries(Object.entries(TRIP_STATUS).map(([a, b]) => [b, a]));

const byId = (coll: string, id?: string | null) => (id ? (db[coll] ?? []).find((r) => r.id === id) : undefined);
const nameOf = (coll: string, id?: string | null) => byId(coll, id)?.name ?? '';
function idOf(coll: string, name: unknown, label: string): string | null {
  if (!name) return null;
  const r = (db[coll] ?? []).find((x) => x.name === name);
  if (!r) throw new ApiError(422, 'unknown', `${label}: «${name}» не найдено`);
  return r.id;
}
const num = (v: unknown) => Number(v ?? 0);
const ACTION_NAME: Record<string, string> = {
  create: 'Создан',
  edit: 'Изменён',
  approve: 'Одобрен',
  reject: 'Отклонён',
  ship: 'Отгружен',
  deliver: 'Доставлен',
  cancel: 'Отменён',
  return: 'Возврат',
  reopen: 'Возвращён в «Новый»',
  partial_return: 'Частичный возврат',
};

export function orderRow(o: any): Row {
  const c = byId('clients', o.client_id);
  const agent = byId('agents', o.agent_id);
  const sign = o.kind === 'shelf_return' ? -1 : 1;
  const trip = byId('trips', o.trip_id);
  return {
    id: o.id,
    code: o.number,
    kind: ORDER_KIND[o.kind] ?? o.kind,
    kindCode: o.kind,
    status: ORDER_STATUS[o.status] ?? o.status,
    statusCode: o.status,
    subStatus: o.sub_status ?? '',
    violation: (o.violations ?? []).join('; '),
    client: c?.name ?? '—',
    clientId: o.client_id,
    clientCode: c?.code ?? '',
    clientBalance: c?.balance ?? 0,
    clientCategory: c?.category ?? '',
    clientType: c?.type ?? '',
    clientPhone: c?.phone ?? '',
    legalName: c?.legalName ?? '',
    inn: c?.inn ?? '',
    address: c?.address ?? '',
    territory: c?.territory ?? '',
    visitDays: c?.day ?? '',
    location: c?.lat != null ? `${Number(c.lat).toFixed(5)}, ${Number(c.lng).toFixed(5)}` : '',
    agent: agent?.name ?? '',
    agentPhone: agent?.phone ?? '',
    agentId: o.agent_id,
    supervisor: agent?.supervisor ?? '',
    expeditor: nameOf('expeditors', o.expeditor_id),
    warehouse: nameOf('warehouses', o.warehouse_id),
    direction: nameOf('tradeDirections', o.trade_direction_id),
    priceType: nameOf('priceTypes', o.price_type_id),
    paymentMethod: nameOf('paymentMethods', o.payment_method_id),
    reason: nameOf('returnReasons', o.return_reason_id),
    tag: nameOf('tags', o.tag_id),
    baseOrder: o.base_order_number ?? '',
    baseOrderId: o.base_order_id,
    tripId: o.trip_id,
    tripCode: trip?.code ?? '',
    tripSeq: o.trip_seq ?? undefined,
    total: sign * num(o.total),
    discountSum: num(o.discount_total),
    discountPct: num(o.total) + num(o.discount_total) ? Math.round((num(o.discount_total) / (num(o.total) + num(o.discount_total))) * 1000) / 10 : 0,
    costTotal: o.cost_total == null ? null : num(o.cost_total),
    debtLeft: num(o.debt_left),
    qty: num(o.qty),
    volume: num(o.qty),
    bonusQty: num(o.bonus_qty),
    partialReturnQty: num(o.returned_qty),
    diffQty: -num(o.returned_qty),
    orderedAt: o.ordered_at,
    shipDate: o.ship_date ?? '',
    paymentDue: o.payment_due ?? '',
    consignment: o.consignment,
    comment: o.comment ?? '',
    note: o.note ?? '',
    source: SOURCE[o.source] ?? o.source,
    createdAt: o.created_at,
    createdBy: o.created_by_name ?? '',
    updatedAt: o.updated_at,
    shippedAt: o.shipped_at,
    deliveredAt: o.delivered_at,
    cancelledAt: o.cancelled_at,
    closed: ['returned', 'cancelled', 'rejected'].includes(o.status),
    statusLog: o.status_log?.map((l: any) => ({ at: l.at, status: `${ACTION_NAME[l.action] ?? l.action}${l.comment ? ` · ${l.comment}` : ''}`, by: l.by_name ?? '—' })),
  };
}

export function orderLineRow(l: any, orderId: string): Row {
  const p = byId('products', l.product_id);
  const qty = num(l.qty);
  const inBlock = Number(p?.inBlock) || 1;
  return {
    id: l.id,
    orderId,
    productId: l.product_id,
    product: p?.name ?? '—',
    category: p?.category ?? '',
    price: num(l.price),
    listPrice: l.list_price == null ? null : num(l.list_price),
    blocks: Math.trunc(qty / inBlock),
    qty,
    discount: num(l.discount_pct),
    sum: num(l.sum),
    bonus: l.is_bonus,
    ret: num(l.returned_qty),
    cost: l.cost == null ? null : num(l.cost),
  };
}

/** Положить заказ (и его строки) в кэш, заменив прежние версии. */
function cache(o: any): Row {
  const row = orderRow(o);
  const list = (db.orders ??= []);
  const i = list.findIndex((x) => x.id === row.id);
  if (i >= 0) list[i] = row;
  else list.unshift(row);
  if (o.lines) db.orderLines = [...(db.orderLines ?? []).filter((l) => l.orderId !== row.id), ...o.lines.map((l: any) => orderLineRow(l, row.id))];
  return row;
}

export type OrderEditorLine = { productId: string; price: number; blocks: number; qty: number; inBlock: number; discount: number };

function orderBody(kind: string, client: Row, v: Record<string, any>, lines: OrderEditorLine[], baseOrderId?: string) {
  const k = KIND_CODE[kind] ?? 'sale';
  return {
    kind: k,
    client_id: client.id,
    agent_id: idOf('agents', v.agent, 'Агент'),
    expeditor_id: idOf('expeditors', v.expeditor, 'Экспедитор'),
    warehouse_id: idOf('warehouses', v.warehouse, 'Склад'),
    trade_direction_id: idOf('tradeDirections', v.direction, 'Направление'),
    price_type_id: idOf('priceTypes', v.priceType, 'Тип цены'),
    payment_method_id: k === 'sale' ? idOf('paymentMethods', v.paymentMethod, 'Условие оплаты') : null,
    return_reason_id: k === 'sale' ? null : idOf('returnReasons', v.reason, 'Причина возврата'),
    tag_id: idOf('tags', v.tag, 'Тег'),
    base_order_id: baseOrderId ?? null,
    ordered_at: v.orderedAt ? new Date(v.orderedAt).toISOString() : null,
    ship_date: v.shipDate || null,
    payment_due: v.paymentDue || null,
    comment: v.comment || null,
    note: v.note || null,
    lines: lines.map((l) => ({ product_id: l.productId, qty: l.blocks * l.inBlock + l.qty, price: Number(l.price) || 0, discount_pct: Number(l.discount) || 0 })),
  };
}

/** Действие по смене статуса из веб-интерфейса (целевой статус → действие сервера). */
export function actionFor(current: string, target: string): string {
  if (target === 'Новый') return current === 'На одобрении' ? 'approve' : 'reopen';
  const map: Record<string, string> = { Отклонён: 'reject', Отгружен: 'ship', Доставлен: 'deliver', Отменён: 'cancel', Возврат: 'return' };
  if (!map[target]) throw new ApiError(400, 'bad_status', `Нельзя перевести в «${target}»`);
  return map[target];
}

const QUICK: [string, string, (v: any) => unknown][] = [
  ['shipDate', 'ship_date', (v) => v || null],
  ['paymentDue', 'payment_due', (v) => v || null],
  ['subStatus', 'sub_status', (v) => v || null],
  ['comment', 'comment', (v) => v || null],
  ['note', 'note', (v) => v || null],
  ['expeditor', 'expeditor_id', (v) => idOf('expeditors', v, 'Экспедитор')],
  ['tag', 'tag_id', (v) => idOf('tags', v, 'Тег')],
];
const quickBody = (patch: Record<string, any>) => Object.fromEntries(QUICK.filter(([w]) => w in patch).map(([w, s, f]) => [s, f(patch[w])]));

export const ordersApi = {
  get: async (id: string) => {
    const o = await http<any>(`/orders/${id}`);
    const row = cache(o);
    return { order: row, lines: (db.orderLines ?? []).filter((l) => l.orderId === id) };
  },
  save: async (kind: string, client: Row, v: Record<string, any>, lines: OrderEditorLine[], editId?: string, baseOrderId?: string) => {
    const body = orderBody(kind, client, v, lines, baseOrderId);
    return cache(editId ? await http(`/orders/${editId}`, { method: 'PUT', json: body }) : await http('/orders', { method: 'POST', json: body }));
  },
  action: async (id: string, action: string, body: { comment?: string; lines?: { line_id: string; qty: number }[] } = {}) => cache(await http(`/orders/${id}/actions/${action}`, { method: 'POST', json: body })),
  patch: async (id: string, patch: Record<string, any>) => cache(await http(`/orders/${id}`, { method: 'PATCH', json: quickBody(patch) })),
  /** Загрузить заказы со строками (для печати и экспорта). */
  withLines: async (ids: string[]) => {
    const out: Row[] = [];
    for (let i = 0; i < ids.length; i += 200) {
      const q = ids.slice(i, i + 200).map((x) => `ids=${x}`).join('&');
      const r = await http<{ items: any[] }>(`/orders?with_lines=true&limit=500&${q}`);
      out.push(...r.items.map(cache));
    }
    return out;
  },
};

/** Печать в серверном режиме: окно печати получает снимок заказов и строк (своего кэша у него нет). */
export async function printOrdersServer(kind: PrintKind, ids: string[], extra: Record<string, any> = {}) {
  await ordersApi.withLines(ids);
  const set = new Set(ids);
  openPrint(kind, ids, { ...extra, snapshot: { orders: db.orders.filter((o) => set.has(o.id)), orderLines: db.orderLines.filter((l) => set.has(l.orderId)) } });
}

/** Печать заказов из любого режима: в серверном сначала подгружаются строки. */
export function printOrderIds(kind: PrintKind, ids: string[], extra: Record<string, any> = {}) {
  if (!isServerMode()) return openPrint(kind, ids, extra);
  printOrdersServer(kind, ids, extra).catch((e) => console.error(e));
}

/** Файлы Excel по выбранным заказам: накладные (два экземпляра на листе) или загрузочный лист по агентам. */
export function ordersXlsx(file: 'invoices' | 'load-sheets', ids: string[], lang: 'ru' | 'uz' = 'ru') {
  if (!ids.length) return;
  if (!isServerMode()) return openPrint(file === 'invoices' ? 'invoice' : 'load-sheet', ids, { lang });
  downloadFile(`/orders/${file}.xlsx`, { ids: ids.slice(0, 500), lang }, `${file}.xlsx`).catch((e) => console.error(`${file}.xlsx:`, errorText(e)));
}

async function bulk(ids: string[], patch: Record<string, any>) {
  if (patch.__cashIn) return paymentsApi.fromOrders(ids.map((id) => byId('orders', id)).filter(Boolean) as Row[], patch.__cashIn);
  const body: Record<string, unknown> = { ids };
  if (patch.status) {
    const cur = new Set(ids.map((id) => byId('orders', id)?.status));
    const actions = new Set([...cur].map((c) => actionFor(String(c), patch.status)));
    if (actions.size > 1) {
      // «Новый» из разных статусов — разные действия: по одному
      for (const id of ids) await ordersApi.action(id, actionFor(String(byId('orders', id)?.status), patch.status));
      return ids.length;
    }
    body.action = [...actions][0];
  } else body.patch = quickBody(patch);
  const res = await http<{ id: string; ok: boolean; error?: string }[]>('/orders/bulk', { method: 'POST', json: body });
  const failed = res.filter((r) => !r.ok);
  if (failed.length) {
    const first = failed.slice(0, 3).map((f) => `${byId('orders', f.id)?.code ?? ''}: ${f.error}`);
    throw new ApiError(409, 'partial', `Выполнено ${res.length - failed.length} из ${res.length}. ${first.join('; ')}`);
  }
  return res.length;
}

// ---------- рейсы ----------
const tripRow = (t: any): Row => ({
  id: t.id,
  code: t.number,
  date: t.trip_date,
  vehicle: t.vehicle ?? '',
  expeditor: nameOf('expeditors', t.expeditor_id),
  status: TRIP_STATUS[t.status] ?? t.status,
  orders: t.orders,
  sum: num(t.total),
  comment: t.comment ?? '',
});
const tripBody = (d: Partial<Row>) => {
  const o: Record<string, unknown> = {};
  if ('date' in d) o.trip_date = String(d.date).slice(0, 10);
  if ('vehicle' in d) o.vehicle = d.vehicle || null;
  if ('expeditor' in d) o.expeditor_id = idOf('expeditors', d.expeditor, 'Экспедитор');
  if ('status' in d) o.status = TRIP_CODE[d.status as string] ?? 'loading';
  if ('comment' in d) o.comment = d.comment || null;
  return o;
};
export const tripsApi = {
  setOrders: async (tripId: string, orderIds: string[]) => {
    const t = tripRow(await http(`/trips/${tripId}/orders`, { method: 'PUT', json: { order_ids: orderIds } }));
    await refreshOrders({ trip_id: tripId });
    db.orders.forEach((o) => {
      if (o.tripId === tripId && !orderIds.includes(o.id)) Object.assign(o, { tripId: null, tripCode: '', tripSeq: undefined });
    });
    orderIds.forEach((id, i) => Object.assign(byId('orders', id) ?? {}, { tripId, tripCode: t.code, tripSeq: i + 1 }));
    const idx = db.trips.findIndex((x) => x.id === tripId);
    if (idx >= 0) db.trips[idx] = t;
    return t;
  },
  update: async (id: string, patch: Partial<Row>) => {
    const t = tripRow(await http(`/trips/${id}`, { method: 'PATCH', json: tripBody(patch) }));
    const idx = db.trips.findIndex((x) => x.id === id);
    if (idx >= 0) db.trips[idx] = t;
    return t;
  },
};

async function refreshOrders(params: Record<string, string> = {}) {
  const q = new URLSearchParams({ limit: '5000', ...params }).toString();
  return (await http<{ items: any[] }>(`/orders?${q}`)).items.map(cache);
}

export const ORDER_ADAPTERS: Record<string, Adapter & { bulk?: (ids: string[], patch: Record<string, any>) => Promise<number> }> = {
  orders: {
    list: async () => (await http<{ items: any[] }>('/orders?limit=5000')).items.map(orderRow),
    create: async () => {
      throw new ApiError(400, 'use_editor', 'Заказ создаётся на странице заказа');
    },
    update: async (id, patch) => {
      if (patch.status) return ordersApi.action(id, actionFor(String(byId('orders', id)?.status), patch.status));
      return ordersApi.patch(id, patch);
    },
    remove: async () => {
      throw new ApiError(409, 'no_delete', 'Заказы не удаляются — отмените заказ');
    },
    bulk,
  },
  trips: {
    list: async () => (await http<any[]>('/trips')).map(tripRow),
    create: async (d) => tripRow(await http('/trips', { method: 'POST', json: { status: 'loading', ...tripBody(d) } })),
    update: (id, patch) => tripsApi.update(id, patch),
    remove: async () => {
      throw new ApiError(409, 'no_delete', 'Рейсы не удаляются');
    },
  },
};
