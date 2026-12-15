// Визиты и фотоотчёты (сервер: /api/field/*). Названия — из кэша справочников.
import { db, type Row } from '@/mocks/db';
import { http } from './http';

const byId = (coll: string, id?: string | null) => (id ? (db[coll] ?? []).find((x: Row) => x.id === id) : undefined);
const name = (coll: string, id?: string | null) => byId(coll, id)?.name ?? '—';
const d10 = (s: string) => s.slice(0, 10);

export const RESULT: Record<string, string> = { order: 'Заказ', refusal: 'Отказ', visit: 'Без заказа' };

export type VisitDto = {
  id: string;
  agent_id: string;
  client_id: string;
  started_at: string;
  ended_at: string;
  duration_min: number;
  start_lat: number | null;
  start_lng: number | null;
  distance_m: number | null;
  geofence_m: number | null;
  in_zone: boolean | null;
  reject_reason_id: string | null;
  comment: string | null;
  result: string;
  orders: number;
  order_sum: string;
  photos: number;
};

export type PhotoDto = {
  id: string;
  agent_id: string;
  client_id: string;
  visit_id: string | null;
  category_id: string | null;
  taken_at: string;
  lat: number | null;
  lng: number | null;
  size: number;
  comment: string | null;
  rating: number | null;
  url: string;
};

const hm = (s: string) => new Date(s).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

export function visitRow(v: VisitDto): Row {
  const c = byId('clients', v.client_id);
  return {
    id: v.id,
    date: v.started_at,
    agent: name('agents', v.agent_id),
    agentId: v.agent_id,
    client: c?.name ?? '—',
    clientId: v.client_id,
    territory: c?.territory ?? '',
    start: hm(v.started_at),
    end: hm(v.ended_at),
    duration: v.duration_min,
    distance: v.distance_m,
    inZone: v.in_zone == null ? '—' : v.in_zone ? 'Да' : 'Нет',
    result: RESULT[v.result] ?? v.result,
    reason: v.reject_reason_id ? name('rejectReasons', v.reject_reason_id) : '',
    orders: v.orders,
    orderSum: Number(v.order_sum),
    photos: v.photos,
    comment: v.comment ?? '',
    lat: v.start_lat,
    lng: v.start_lng,
  };
}

export const fieldApi = {
  visits: (from: string, to: string) => http<VisitDto[]>(`/field/visits?date_from=${d10(from)}&date_to=${d10(to)}`),
  visit: (id: string) => http<VisitDto & { photo_list: PhotoDto[]; order_list: { id: string; number: string; kind: string; status: string; total: string }[] }>(`/field/visits/${id}`),
  photos: (from: string, to: string) => http<PhotoDto[]>(`/field/photos?date_from=${d10(from)}&date_to=${d10(to)}`),
  rate: (id: string, rating: number | null) => http<PhotoDto>(`/field/photos/${id}`, { method: 'PATCH', json: { rating } }),
  summary: (from: string, to: string) =>
    http<
      {
        agent_id: string;
        plan: number;
        visits: number;
        visited: number;
        orders: number;
        refusals: number;
        in_zone: number;
        out_zone: number;
        minutes: number;
        order_sum: string;
        photos: number;
        first_at: string | null;
        last_at: string | null;
      }[]
    >(`/field/summary?date_from=${d10(from)}&date_to=${d10(to)}`),
};

export async function loadVisitRows(from: string, to: string): Promise<Row[]> {
  return (await fieldApi.visits(from, to)).map(visitRow);
}

export async function loadVisitSummary(from: string, to: string): Promise<Row[]> {
  return (await fieldApi.summary(from, to)).map((s) => ({
    id: s.agent_id,
    name: name('agents', s.agent_id),
    plan: s.plan,
    fact: s.visited,
    visits: s.visits,
    pct: s.plan ? Math.round((s.visited / s.plan) * 100) : 0,
    orders: s.orders,
    rejects: s.refusals,
    noOrder: s.visits - s.orders - s.refusals,
    inZone: s.in_zone,
    outZone: s.out_zone,
    minutes: s.minutes,
    avg: s.visits ? Math.round(s.minutes / s.visits) : 0,
    orderSum: Number(s.order_sum),
    photos: s.photos,
    first: s.first_at ? hm(s.first_at) : '—',
    last: s.last_at ? hm(s.last_at) : '—',
  }));
}

export async function loadVisitsByTerritory(from: string, to: string): Promise<Row[]> {
  const rows = await loadVisitRows(from, to);
  const m = new Map<string, Row>();
  for (const r of rows) {
    const k = r.territory || '—';
    const a = m.get(k) ?? { id: k, name: k, visits: 0, orders: 0, inZone: 0 };
    a.visits += 1;
    a.orders += r.result === 'Заказ' ? 1 : 0;
    a.inZone += r.inZone === 'Да' ? 1 : 0;
    m.set(k, a);
  }
  return [...m.values()];
}

export function photoRow(p: PhotoDto): Row {
  return {
    id: p.id,
    date: p.taken_at,
    agent: name('agents', p.agent_id),
    client: name('clients', p.client_id),
    clientId: p.client_id,
    category: p.category_id ? name('photoCategories', p.category_id) : '—',
    visitId: p.visit_id,
    rating: p.rating,
    url: p.url,
    comment: p.comment ?? '',
  };
}
