// Касса и финансы (этап 5): адаптеры коллекций и загрузчики отчётов. Знак баланса: минус — долг клиента / наш долг поставщику.
import { db, type Row } from '@/mocks/db';
import { ApiError, http } from './http';
import type { Adapter } from './remoteRef';

const byId = (coll: string, id?: string | null) => (id ? (db[coll] ?? []).find((r) => r.id === id) : undefined);
const nameOf = (coll: string, id?: string | null) => byId(coll, id)?.name ?? '';
function idOf(coll: string, name: unknown, label: string, required = false): string | null {
  if (!name) {
    if (required) throw new ApiError(422, 'required', `Укажите: ${label}`);
    return null;
  }
  const r = (db[coll] ?? []).find((x) => x.name === name);
  if (!r) throw new ApiError(422, 'unknown', `${label}: «${name}» не найдено`);
  return r.id;
}
const num = (v: unknown) => Number(v ?? 0);
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);
const day = (v: unknown) => (v ? String(v).slice(0, 10) : null);
const employeeName = (id?: string | null) => {
  if (!id) return '';
  for (const c of ['agents', 'expeditors', 'cashiers', 'supervisors', 'merchandisers', 'storekeepers']) {
    const r = byId(c, id);
    if (r) return r.name;
  }
  return '';
};
const roleOf = (id?: string | null) => (byId('expeditors', id) ? 'Экспедитор' : byId('agents', id) ? 'Агент' : id ? 'Сотрудник' : 'Кассир');

// ---------- кассы ----------
const BOX_KIND: Record<string, string> = { cash: 'Наличные', bank: 'Безналичный счёт' };
const boxRow = (b: any): Row => ({ id: b.id, name: b.name, code: b.code ?? '', kind: BOX_KIND[b.kind] ?? b.kind, cashier: employeeName(b.cashier_id), balance: num(b.balance), active: b.is_active });
const boxBody = (d: Partial<Row>) => {
  const o: Record<string, unknown> = {};
  if ('name' in d) o.name = d.name;
  if ('code' in d) o.code = d.code || null;
  if ('kind' in d) o.kind = d.kind === 'Безналичный счёт' ? 'bank' : 'cash';
  if ('cashier' in d) o.cashier_id = idOf('cashiers', d.cashier, 'Кассир');
  if ('active' in d) o.is_active = !!d.active;
  return o;
};

// ---------- оплаты клиентов ----------
export const PAY_STATUS: Record<string, string> = { unconfirmed: 'Не подтверждена', confirmed: 'Подтверждена', rejected: 'Отклонена', cancelled: 'Аннулирована' };
export function paymentRow(p: any): Row {
  const c = byId('clients', p.client_id);
  return {
    id: p.id,
    code: p.number,
    date: p.paid_at,
    createdAt: p.created_at,
    client: c?.name ?? '—',
    clientId: p.client_id,
    order: p.order_number ?? '',
    orderId: p.order_id,
    kind: p.kind === 'refund' ? 'Возврат денег' : 'Оплата',
    method: nameOf('paymentMethods', p.payment_method_id),
    direction: nameOf('tradeDirections', p.trade_direction_id),
    amount: num(p.amount),
    agent: employeeName(p.agent_id),
    collector: p.collected_by ? employeeName(p.collected_by) : p.created_by_name ?? '',
    collectorRole: roleOf(p.collected_by),
    expeditor: byId('expeditors', p.collected_by)?.name ?? '',
    cashbox: nameOf('cashboxes', p.cashbox_id),
    status: PAY_STATUS[p.status] ?? p.status,
    statusCode: p.status,
    clientConfirmed: p.client_confirmed === true ? 'Да' : p.client_confirmed === false ? 'Нет — спорная' : '—',
    comment: p.comment ?? '',
    createdBy: p.created_by_name ?? '',
    confirmedAt: p.confirmed_at,
    cancelledAt: p.cancelled_at ?? null,
    confirmedBy: p.confirmed_by_name ?? '',
    source: p.source,
  };
}
function paymentBody(d: Partial<Row>) {
  const order = d.order ? (db.orders ?? []).find((o) => o.code === String(d.order).trim()) : undefined;
  if (d.order && !order) throw new ApiError(422, 'unknown', `Заказ «${d.order}» не найден`);
  return {
    paid_at: iso(d.date),
    kind: d.kind === 'Возврат денег' ? 'refund' : 'payment',
    client_id: idOf('clients', d.client, 'Клиент', true),
    order_id: order?.id ?? null,
    payment_method_id: idOf('paymentMethods', d.method, 'Способ оплаты'),
    trade_direction_id: idOf('tradeDirections', d.direction, 'Направление'),
    cashbox_id: idOf('cashboxes', d.cashbox, 'Касса'),
    amount: num(d.amount),
    comment: d.comment || null,
  };
}
const ACTION: Record<string, string> = { Подтверждена: 'confirm', Отклонена: 'reject', Аннулирована: 'cancel' };
const cache = (coll: string, row: Row) => {
  const list = (db[coll] ??= []);
  const i = list.findIndex((x) => x.id === row.id);
  if (i >= 0) list[i] = row;
  else list.unshift(row);
  return row;
};
export const paymentsApi = {
  get: async (id: string) => cache('payments', paymentRow(await http(`/payments/${id}`))),
  action: async (id: string, action: string, cashbox?: string) =>
    cache('payments', paymentRow(await http(`/payments/${id}/${action}`, { method: 'POST', json: { cashbox_id: idOf('cashboxes', cashbox, 'Касса') } }))),
  /** Приход в кассу по заказам (из списка заявок): одна оплата на заказ. */
  fromOrders: async (orders: Row[], v: Record<string, any>) => {
    let n = 0;
    for (const o of orders) {
      const amount = v.mode === 'Остаток долга по заказу' ? o.debtLeft || 0 : Math.abs(o.total);
      if (!amount || o.kind !== 'Продажа') continue;
      cache('payments', paymentRow(await http('/payments', { method: 'POST', json: { ...paymentBody({ client: o.client, method: v.method, cashbox: v.cashbox, amount }), order_id: o.id, comment: 'Приход в кассу из списка заявок' } })));
      n += 1;
    }
    return n;
  },
};
const paymentsAdapter: Adapter = {
  list: async () => (await http<{ items: any[] }>('/payments?limit=20000')).items.map(paymentRow),
  create: async (d) => paymentRow(await http('/payments', { method: 'POST', json: paymentBody(d) })),
  update: async (id, patch) => {
    if (patch.status && ACTION[patch.status]) return paymentsApi.action(id, ACTION[patch.status], patch.cashbox);
    const cur = byId('payments', id) ?? {};
    return paymentRow(await http(`/payments/${id}`, { method: 'PUT', json: paymentBody({ ...cur, ...patch }) }));
  },
  remove: async (ids) => {
    for (const id of ids) await http(`/payments/${id}/cancel`, { method: 'POST', json: {} });
    return ids.length;
  },
  bulk: async (ids, patch) => {
    const action = ACTION[patch.status];
    if (!action) {
      for (const id of ids) await paymentsAdapter.update(id, patch);
      return ids.length;
    }
    const res = await http<{ id: string; ok: boolean; error?: string }[]>('/payments-bulk', {
      method: 'POST',
      json: { ids, action, cashbox_id: idOf('cashboxes', patch.cashbox, 'Касса') },
    });
    const bad = res.filter((r) => !r.ok);
    if (bad.length) throw new ApiError(409, 'partial', `Выполнено ${res.length - bad.length} из ${res.length}. ${bad.slice(0, 3).map((b) => `${byId('payments', b.id)?.code ?? ''}: ${b.error}`).join('; ')}`);
    return res.length;
  },
};

// ---------- денежные документы: проводятся сразу, правка = сторно + новая проводка, удаление = отмена ----------
function docAdapter(coll: string, path: string, row: (x: any) => Row, body: (d: Partial<Row>) => Record<string, unknown>, query = ''): Adapter {
  return {
    list: async () => (await http<{ items: any[] }>(`/${path}?limit=20000${query}`)).items.map(row),
    create: async (d) => row(await http(`/${path}`, { method: 'POST', json: body(d) })),
    // PUT принимает документ целиком: текущая запись из кэша + изменения
    update: async (id, patch) => row(await http(`/${path}/${id}`, { method: 'PUT', json: body({ ...(byId(coll, id) ?? {}), ...patch }) })),
    remove: async (ids) => {
      for (const id of ids) await http(`/${path}/${id}`, { method: 'DELETE' });
      return ids.length;
    },
  };
}
const box = (id?: string) => nameOf('cashboxes', id);

export const FIN_ADAPTERS: Record<string, Adapter> = {
  cashboxes: {
    list: async () => (await http<{ items: any[] }>('/cashboxes?limit=1000')).items.map(boxRow),
    create: async (d) => boxRow(await http('/cashboxes', { method: 'POST', json: { kind: 'cash', ...boxBody(d) } })),
    update: async (id, patch) => boxRow(await http(`/cashboxes/${id}`, { method: 'PATCH', json: boxBody(patch) })),
    remove: async () => {
      throw new ApiError(409, 'no_delete', 'Кассу нельзя удалить — сделайте её неактивной');
    },
  },
  payments: paymentsAdapter,
  supplierPayments: docAdapter(
    'supplierPayments',
    'supplier-payments',
    (x) => ({ id: x.id, code: x.number, date: x.paid_at, supplier: nameOf('suppliers', x.supplier_id), cashbox: box(x.cashbox_id), amount: num(x.amount), comment: x.comment ?? '', createdBy: x.created_by_name ?? '' }),
    (d) => ({ paid_at: iso(d.date), supplier_id: idOf('suppliers', d.supplier, 'Поставщик', true), cashbox_id: idOf('cashboxes', d.cashbox, 'Касса', true), amount: num(d.amount), comment: d.comment || null }),
  ),
  expenses: docAdapter(
    'expenses',
    'expenses',
    (x) => {
      const a = byId('expenseArticles', x.article_id);
      return { id: x.id, code: x.number, date: x.spent_at, fund: a?.fund ?? '', article: a?.name ?? '', cashbox: box(x.cashbox_id), amount: num(x.amount), excludePnl: x.exclude_from_pnl, comment: x.comment ?? '', createdBy: x.created_by_name ?? '', createdAt: x.created_at };
    },
    (d) => ({ spent_at: iso(d.date), article_id: idOf('expenseArticles', d.article, 'Статья', true), cashbox_id: idOf('cashboxes', d.cashbox, 'Касса', true), amount: num(d.amount), exclude_from_pnl: !!d.excludePnl, comment: d.comment || null }),
  ),
  cashIncomes: docAdapter(
    'cashIncomes',
    'cash-incomes',
    (x) => ({ id: x.id, code: x.number, date: x.received_at, cashbox: box(x.cashbox_id), article: x.article, amount: num(x.amount), comment: x.comment ?? '' }),
    (d) => ({ received_at: iso(d.date), cashbox_id: idOf('cashboxes', d.cashbox, 'Касса', true), article: d.article || 'Прочий доход', amount: num(d.amount), comment: d.comment || null }),
  ),
  cashTransfers: docAdapter(
    'cashTransfers',
    'cash-transfers',
    (x) => ({ id: x.id, code: x.number, date: x.moved_at, from: box(x.from_cashbox_id), to: box(x.to_cashbox_id), amount: num(x.amount), comment: x.comment ?? '' }),
    (d) => ({ moved_at: iso(d.date), from_cashbox_id: idOf('cashboxes', d.from, 'Из кассы', true), to_cashbox_id: idOf('cashboxes', d.to, 'В кассу', true), amount: num(d.amount), comment: d.comment || null }),
  ),
  clientOpenings: docAdapter(
    'clientOpenings',
    'opening-balances',
    (x) => ({ id: x.id, code: x.number, client: nameOf('clients', x.party_id), direction: nameOf('tradeDirections', x.trade_direction_id), date: x.as_of, amount: num(x.amount), comment: x.comment ?? '' }),
    (d) => ({ party_type: 'client', party_id: idOf('clients', d.client, 'Клиент', true), trade_direction_id: idOf('tradeDirections', d.direction, 'Направление'), as_of: day(d.date), amount: num(d.amount), comment: d.comment || null }),
    '&party_type=client',
  ),
  supplierOpenings: docAdapter(
    'supplierOpenings',
    'opening-balances',
    (x) => ({ id: x.id, code: x.number, supplier: nameOf('suppliers', x.party_id), date: x.as_of, amount: num(x.amount), comment: x.comment ?? '' }),
    (d) => ({ party_type: 'supplier', party_id: idOf('suppliers', d.supplier, 'Поставщик', true), as_of: day(d.date), amount: num(d.amount), comment: d.comment || null }),
    '&party_type=supplier',
  ),
  employeeBalances: {
    list: async () =>
      (await http<any[]>('/finance/staff-cash')).map((s) => ({ id: s.employee_id, name: employeeName(s.employee_id), role: roleOf(s.employee_id), unconfirmed: num(s.unconfirmed), count: s.count, debt: 0 })),
    create: async () => {
      throw new ApiError(400, 'readonly', 'Только для чтения');
    },
    update: async () => {
      throw new ApiError(400, 'readonly', 'Только для чтения');
    },
    remove: async () => {
      throw new ApiError(400, 'readonly', 'Только для чтения');
    },
  },
};

// ---------- отчёты ----------
const qs = (o: Record<string, string | undefined | null>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v) as [string, string][]).toString();

/** Балансы: общий + по направлениям (ключ — id направления, '' — без направления). */
export async function loadBalances(party: 'client' | 'supplier' = 'client') {
  const rows = await http<{ party_id: string; total: string; by_direction: Record<string, string> }[]>(`/finance/balances?party_type=${party}`);
  return new Map(rows.map((r) => [r.party_id, { total: num(r.total), by: Object.fromEntries(Object.entries(r.by_direction).map(([k, v]) => [k, num(v)])) }]));
}

export async function loadStatement(party: 'client' | 'supplier', partyId: string, from: string, to: string) {
  const s = await http<any>(`/finance/statement?${qs({ party_type: party, party_id: partyId, date_from: from, date_to: to })}`);
  const DOC: Record<string, string> = { order: 'Заказ', payment: 'Оплата', opening: 'Начальное сальдо', purchase: 'Поступление', supplier_return: 'Возврат поставщику', supplier_payment: 'Оплата поставщику' };
  return {
    opening: num(s.opening),
    closing: num(s.closing),
    // дебет — начисления (минус в журнале), кредит — погашения
    rows: (s.rows as any[]).map((r, i) => ({
      id: `${r.doc_id}-${i}`,
      date: r.at,
      doc: `${DOC[r.doc_type] ?? r.doc_type} ${r.doc_number ?? ''}${r.comment ? ` · ${r.comment}` : ''}`,
      debit: num(r.amount) < 0 ? -num(r.amount) : 0,
      credit: num(r.amount) > 0 ? num(r.amount) : 0,
    })),
  };
}

export async function loadTurnover(party: 'client' | 'supplier', from: string, to: string) {
  return (await http<any[]>(`/finance/turnover?${qs({ party_type: party, date_from: from, date_to: to })}`)).map((r) => ({
    id: r.party_id,
    opening: num(r.opening),
    debit: num(r.debit),
    credit: num(r.credit),
    closing: num(r.closing),
  }));
}

const CASH_KIND: Record<string, string> = { payment: 'Оплата клиента', supplier_payment: 'Оплата поставщику', expense: 'Расход', cash_income: 'Прочий приход', cash_transfer: 'Перевод между кассами' };
export async function loadCashFlow(from?: string, to?: string): Promise<Row[]> {
  const rows = await http<any[]>(`/finance/cash-movements?${qs({ date_from: from, date_to: to })}`);
  return rows.map((r) => {
    const a = num(r.amount);
    const kind = r.doc_type === 'expense' ? `Расход: ${r.article ?? ''}` : r.doc_type === 'cash_income' ? r.article || CASH_KIND.cash_income : CASH_KIND[r.doc_type] ?? r.doc_type;
    return { id: r.id, date: r.at, cashbox: nameOf('cashboxes', r.cashbox_id), kind: r.reversal ? `Сторно: ${kind}` : kind, doc: r.doc_number ?? '', who: r.party ?? '', in: a > 0 ? a : 0, out: a < 0 ? -a : 0 };
  });
}

export async function loadOrderDebts(): Promise<Row[]> {
  return (await http<any[]>('/finance/order-debts')).map((d) => ({ id: d.order_id, clientId: d.client_id, shippedAt: d.shipped_at, due: d.payment_due, total: num(d.total), debtLeft: num(d.debt_left) }));
}

export async function loadPnl(from: string, to: string) {
  return (await http<any[]>(`/finance/pnl?${qs({ date_from: from, date_to: to })}`)).map((l) => ({ ...l, amount: num(l.amount) }));
}

export async function loadBusinessBalance() {
  const b = await http<Record<string, string>>('/finance/business-balance');
  return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, num(v)])) as Record<string, number>;
}

export async function cashTransfer(from: string, to: string, amount: number, comment: string) {
  await FIN_ADAPTERS.cashTransfers.create({ from, to, amount, comment, date: new Date().toISOString() });
  db.cashboxes = await FIN_ADAPTERS.cashboxes.list();
}
