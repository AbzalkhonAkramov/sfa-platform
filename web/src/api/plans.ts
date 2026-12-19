// Планы продаж (сервер: /api/plans/*). Имена агентов/категорий/товаров — из кэша справочников.
import { db, type Row } from '@/mocks/db';
import { http } from './http';

export const METRICS = ['sum', 'qty', 'volume', 'akb', 'orders'] as const;
export type Metric = (typeof METRICS)[number];
export type Metrics = Partial<Record<Metric, number | null>>;
export type Basis = 'shipped' | 'ordered';
export type PlanFilter = { year: number; month: number; basis: Basis; shelfReturns: boolean; supervisorId?: string; categoryIds?: string[] };

export type TargetRow = Metrics & { agent_id: string | null; category_id: string | null };
export type ResultRow = {
  plan: Metrics;
  fact: Record<Metric, number>;
  pct: number | null;
  forecast: number;
  forecast_pct: number | null;
  need_per_day: number | null;
};
export type AgentResult = ResultRow & { agent_id: string; categories: (ResultRow & { category_id: string })[] };
export type Results = {
  work_days: number;
  worked: number;
  left: number;
  total: ResultRow;
  agents: AgentResult[];
  categories: (ResultRow & { category_id: string })[];
};
export type Daily = { days_in_month: number; sundays: number[]; work_days: number; worked: number; left: number; agents: { agent_id: string; days: Record<string, Record<Metric, number>> }[] };
export type OutletDay = { fact: Record<Metric, number> | null; forecast: Record<'sum' | 'qty' | 'volume', number>; okb: number; akb: number };
export type Outlet = { work_days: number; worked: number; left: number; weekday_count: Record<string, number>; agents: { agent_id: string; okb: number; akb: number; week: Record<string, OutletDay> }[] };
export type ProductPlanRow = { agent_id: string; product_id: string; plan_qty: number | null; plan_sum: number | null; fact_qty: number; fact_sum: number };

export const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
export const WEEK = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

const nameIn = (coll: string, id?: string | null) => (id ? ((db[coll] ?? []) as Row[]).find((x) => x.id === id)?.name : undefined);
export const agentName = (id?: string | null) => nameIn('agents', id) ?? nameIn('supervisors', id) ?? '—';
export const categoryName = (id?: string | null) => nameIn('productCategories', id) ?? '—';
export const productRow = (id: string) => ((db.products ?? []) as Row[]).find((x) => x.id === id);

const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
const qs = (f: PlanFilter, extra: Record<string, string | number | boolean> = {}) => {
  const p = new URLSearchParams({ year: String(f.year), month: String(f.month), basis: f.basis, shelf_returns: String(f.shelfReturns) });
  if (f.supervisorId) p.set('supervisor_id', f.supervisorId);
  (f.categoryIds ?? []).forEach((c) => p.append('category_id', c));
  Object.entries(extra).forEach(([k, v]) => p.set(k, String(v)));
  return p.toString();
};
const normTarget = (r: any): TargetRow => ({ agent_id: r.agent_id, category_id: r.category_id, ...Object.fromEntries(METRICS.map((k) => [k, num(r[k])])) });

export const plansApi = {
  targets: async (year: number, month: number) =>
    (await http<{ rows: any[]; updated_at: string | null }>(`/plans/targets?year=${year}&month=${month}`)).rows.map(normTarget),
  saveTargets: (year: number, month: number, rows: TargetRow[]) =>
    http(`/plans/targets?year=${year}&month=${month}`, { method: 'PUT', json: { rows } }),
  recommend: async (f: PlanFilter, history: number, growth: number) =>
    (await http<{ rows: any[] }>(`/plans/recommend?${qs(f, { history, growth_pct: growth })}`)).rows.map(normTarget),
  results: (f: PlanFilter) => http<Results>(`/plans/results?${qs(f)}`),
  daily: (f: PlanFilter) => http<Daily>(`/plans/daily?${qs(f)}`),
  outlet: (f: PlanFilter) => http<Outlet>(`/plans/outlet?${qs({ ...f, categoryIds: [] })}`),
  products: async (f: PlanFilter) =>
    (await http<{ rows: any[] }>(`/plans/products?${qs({ ...f, categoryIds: [], supervisorId: undefined })}`)).rows.map(
      (r): ProductPlanRow => ({ ...r, plan_qty: num(r.plan_qty), plan_sum: num(r.plan_sum), fact_qty: Number(r.fact_qty), fact_sum: Number(r.fact_sum) }),
    ),
  saveProducts: (year: number, month: number, rows: { agent_id: string; product_id: string; qty: number | null; sum: number | null }[]) =>
    http(`/plans/products?year=${year}&month=${month}`, { method: 'PUT', json: { rows } }),
};
