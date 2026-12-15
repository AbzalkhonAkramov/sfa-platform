// Отчёты по продажам (этап 6): сводная выборка сервера → строки с названиями измерений.
import { db, type Row } from '@/mocks/db';
import { http } from './http';
import { ORDER_KIND, ORDER_STATUS } from './orders';

export type Dim =
  | 'agent' | 'supervisor' | 'client' | 'product' | 'category' | 'brand' | 'product_group' | 'territory' | 'client_category'
  | 'direction' | 'warehouse' | 'expeditor' | 'status' | 'kind' | 'price_type' | 'day' | 'week' | 'month';

export const DIM_TITLE: Record<Dim, string> = {
  agent: 'Агент', supervisor: 'Супервайзер', client: 'Клиент', product: 'Товар', category: 'Категория товара', brand: 'Бренд',
  product_group: 'Группа товаров', territory: 'Территория', client_category: 'Категория клиента', direction: 'Направление',
  warehouse: 'Склад', expeditor: 'Экспедитор', status: 'Статус', kind: 'Тип заявки', price_type: 'Тип цены', day: 'День', week: 'Неделя', month: 'Месяц',
};
const DIM_COLL: Partial<Record<Dim, string[]>> = {
  agent: ['agents'], supervisor: ['supervisors'], client: ['clients'], product: ['products'], category: ['productCategories'],
  brand: ['brands'], product_group: ['productGroups'], territory: ['territories'], client_category: ['clientCategories'],
  direction: ['tradeDirections'], warehouse: ['warehouses'], expeditor: ['expeditors'], price_type: ['priceTypes'],
};

export function dimName(dim: Dim, key: string | null): string {
  if (key == null) return '—';
  if (dim === 'status') return ORDER_STATUS[key] ?? key;
  if (dim === 'kind') return ORDER_KIND[key] ?? key;
  for (const c of DIM_COLL[dim] ?? []) {
    const r = (db[c] ?? []).find((x) => x.id === key);
    if (r) return r.name;
  }
  return DIM_COLL[dim] ? '—' : key;
}

export type SalesParams = {
  dims: Dim[];
  from?: string;
  to?: string;
  basis?: 'ordered' | 'shipped';
  status?: string[];
  kind?: string[];
};

/** Строка отчёта: name — название первого измерения, k_<dim> — названия всех измерений, id — составной ключ. */
export async function loadSales(p: SalesParams): Promise<Row[]> {
  const q = new URLSearchParams();
  p.dims.forEach((d) => q.append('dims', d));
  if (p.from) q.set('date_from', p.from.slice(0, 10));
  if (p.to) q.set('date_to', p.to.slice(0, 10));
  if (p.basis) q.set('basis', p.basis);
  p.status?.forEach((s) => q.append('status', s));
  p.kind?.forEach((k) => q.append('kind', k));
  const rows = await http<any[]>(`/reports/sales?${q}`);
  return rows.map((r) => {
    const names = Object.fromEntries(p.dims.map((d) => [`k_${d}`, dimName(d, r.keys[d])]));
    const sum = Number(r.sum);
    return {
      id: p.dims.map((d) => r.keys[d] ?? '').join('|') || 'all',
      keyId: r.keys[p.dims[0]],
      name: names[`k_${p.dims[0]}`],
      ...names,
      orders: r.orders,
      akb: r.clients,
      qty: Number(r.qty),
      returnedQty: Number(r.returned_qty),
      bonusQty: Number(r.bonus_qty),
      gross: Number(r.gross),
      discount: Number(r.discount),
      sum,
      avg: r.orders ? Math.round(sum / r.orders) : 0,
      cost: r.cost == null ? null : Number(r.cost),
      margin: r.margin == null ? null : Number(r.margin),
      marginPct: r.margin == null || !sum ? null : Math.round((Number(r.margin) / sum) * 1000) / 10,
      firstAt: r.first_at,
      lastAt: r.last_at,
    };
  });
}

export async function loadOrderLines(from: string, to: string): Promise<Row[]> {
  const rows = await http<any[]>(`/reports/order-lines?date_from=${from.slice(0, 10)}&date_to=${to.slice(0, 10)}`);
  return rows.map((l, i) => {
    const p = db.products.find((x) => x.id === l.product_id);
    const qty = Number(l.qty) - Number(l.returned_qty);
    const sum = Number(l.sum);
    const disc = Number(l.discount_pct);
    return {
      id: `${l.order_id}-${i}`,
      orderId: l.order_id,
      code: l.number,
      date: l.ordered_at,
      shippedAt: l.shipped_at,
      kind: ORDER_KIND[l.kind] ?? l.kind,
      status: ORDER_STATUS[l.status] ?? l.status,
      client: dimName('client', l.client_id),
      agent: dimName('agent', l.agent_id),
      productCode: p?.code ?? '',
      product: p?.name ?? '—',
      blocks: Math.trunc(qty / (Number(p?.inBlock) || 1)),
      qty,
      price: Number(l.price),
      discount: disc,
      sum,
      amount: disc ? Math.round(Number(l.price) * qty - sum) : 0,
      bonus: l.is_bonus,
    };
  });
}

export type Template = { id: string; name: string; config: Record<string, any>; shared: boolean };
export const templatesApi = {
  list: () => http<Template[]>('/reports/templates'),
  save: (name: string, config: Record<string, any>) => http<Template>('/reports/templates', { method: 'POST', json: { name, config } }),
  remove: (id: string) => http(`/reports/templates/${id}`, { method: 'DELETE' }),
};
