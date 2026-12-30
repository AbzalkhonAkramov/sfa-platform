// Отчёт «Заказы по агентам» (серверный режим): фильтры, карточки, «Торговые агенты» и «По категории продуктов».
import { useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/types';
import { MultiSelect, PageHeader } from '@/components/ui';
import { http, errorText } from '@/api/http';
import { db, type Row } from '@/mocks/db';
import { downloadCsv, money } from '@/format';

type M = { sum: number; qty: number; volume: number; weight: number; akb: number; orders: number };
type Out = {
  total: M;
  shipped: M;
  delivered: M;
  paid: number;
  unconfirmed: number;
  agents: { agent_id: string | null; total: M; shipped: M; delivered: M; paid: number; unconfirmed: number }[];
  categories: { agent_id: string | null; category_id: string | null; m: M }[];
};

const STATUSES: [string, string][] = [
  ['new', 'Новый'],
  ['shipped', 'Отгружен'],
  ['delivered', 'Доставлен'],
  ['returned', 'Возврат'],
  ['cancelled', 'Отменён'],
];
// фильтр → [ключ запроса, коллекция справочника]
const FILTERS: [string, string, string][] = [
  ['Категории продуктов', 'category_id', 'productCategories'],
  ['Продукт', 'product_id', 'products'],
  ['Тип цены', 'price_type_id', 'priceTypes'],
  ['Агент', 'agent_id', 'agents'],
  ['Территория', 'territory_id', 'territories'],
  ['Сегменты клиентов', 'client_category_id', 'clientCategories'],
  ['Тип оплаты', 'payment_method_id', 'paymentMethods'],
  ['Группа товаров', 'product_group_id', 'productGroups'],
];
type Measure = 'sum' | 'volume' | 'weight' | 'qty' | 'akb';
const MEASURE_TITLE: Record<Measure, string> = { sum: 'По сумме', volume: 'По объему', weight: 'По весу', qty: 'По количеству', akb: 'По АКБ' };

const n = (v: unknown) => Number(v) || 0;
const fmt = (v: number, digits = 0) => new Intl.NumberFormat('en-US', { maximumFractionDigits: digits }).format(v);
const val = (m: M | undefined, k: Measure) => (m ? n(m[k]) : 0);
const coll = (c: string) => ((db[c] ?? []) as Row[]).filter((r) => r.active !== false && r.isActive !== false);
const nameOf = (c: string, id: string | null) => (id ? ((db[c] ?? []) as Row[]).find((r) => r.id === id)?.name ?? '—' : '—');
const monthStart = () => new Date().toLocaleDateString('sv-SE').slice(0, 8) + '01';
const today = () => new Date().toLocaleDateString('sv-SE');

function Card({ title, color, value, lines }: { title: string; color: string; value: ReactNode; lines: [string, ReactNode][] }) {
  return (
    <div className="card" style={{ borderTop: `4px solid ${color}`, minWidth: 190, flex: '1 1 190px' }}>
      <div style={{ background: color, color: '#fff', padding: '6px 12px', fontWeight: 600 }}>{title}</div>
      <div className="card-pad">
        <div style={{ fontSize: 24, fontWeight: 700, textAlign: 'right', borderBottom: '1px dashed var(--line)', paddingBottom: 6 }}>{value}</div>
        {lines.map(([k, v]) => (
          <div key={k} style={{ textAlign: 'right', fontSize: 13, marginTop: 4 }}>
            {k}: <b>{v}</b>
          </div>
        ))}
      </div>
    </div>
  );
}

function Section({ title, measures, measure, setMeasure, children }: { title: string; measures: Measure[]; measure: Measure; setMeasure: (m: Measure) => void; children: ReactNode }) {
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="row" style={{ justifyContent: 'space-between', background: 'var(--accent)', color: '#fff', padding: '8px 14px', borderRadius: '10px 10px 0 0' }}>
        <strong>{title}</strong>
        <div className="row" style={{ gap: 4 }}>
          {measures.map((m) => (
            <button key={m} className="btn sm" style={m === measure ? undefined : { background: 'transparent', color: '#fff', borderColor: 'transparent' }} onClick={() => setMeasure(m)}>
              {MEASURE_TITLE[m]}
            </button>
          ))}
        </div>
      </div>
      <div className="card-pad">{children}</div>
    </div>
  );
}

function TableTools({ q, setQ, onExcel }: { q: string; setQ: (s: string) => void; onExcel: () => void }) {
  return (
    <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
      <button className="btn sm" onClick={onExcel}>
        Excel
      </button>
      <input className="input" style={{ width: 220 }} placeholder="Поиск" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск" />
    </div>
  );
}

export function AgentOrdersPage() {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [basis, setBasis] = useState<'shipped' | 'ordered'>('shipped');
  const [statuses, setStatuses] = useState<string[]>(['Отгружен', 'Доставлен']);
  const [sel, setSel] = useState<Record<string, string[]>>({});
  const [applied, setApplied] = useState<string>('');
  const [m1, setM1] = useState<Measure>('sum');
  const [m2, setM2] = useState<Measure>('sum');
  const [q1, setQ1] = useState('');
  const [q2, setQ2] = useState('');

  const query = useMemo(() => {
    const p = new URLSearchParams({ date_from: from, date_to: to, basis });
    STATUSES.filter(([, t]) => statuses.includes(t)).forEach(([code]) => p.append('status', code));
    for (const [label, key, c] of FILTERS) {
      for (const name of sel[label] ?? []) {
        const id = coll(c).find((r) => r.name === name)?.id;
        if (id) p.append(key, id);
      }
    }
    return p.toString();
  }, [from, to, basis, statuses, sel]);
  const qs = applied || query;
  const r = useQuery({ queryKey: ['agent-orders', qs], queryFn: () => http<Out>(`/reports/agent-orders?${qs}`) });
  const d = r.data;

  const agentRows = useMemo(
    () =>
      (d?.agents ?? []).map((a) => ({
        id: a.agent_id ?? 'none',
        agentId: a.agent_id,
        name: nameOf('agents', a.agent_id),
        total: val(a.total, m1),
        shipped: val(a.shipped, m1),
        delivered: val(a.delivered, m1),
      })),
    [d, m1],
  );
  const catIds = useMemo(() => {
    const sums = new Map<string, number>();
    (d?.categories ?? []).forEach((c) => sums.set(c.category_id ?? 'none', (sums.get(c.category_id ?? 'none') ?? 0) + n(c.m.sum)));
    return [...sums.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  }, [d]);
  const catRows = useMemo(() => {
    const by = new Map<string, Row>();
    for (const c of d?.categories ?? []) {
      const id = c.agent_id ?? 'none';
      const row = by.get(id) ?? { id, name: nameOf('agents', c.agent_id), all: 0 };
      row[`c_${c.category_id ?? 'none'}`] = val(c.m, m2);
      by.set(id, row);
    }
    // итог по агенту: для АКБ — без суммирования категорий (клиент считается один раз)
    for (const a of d?.agents ?? []) {
      const row = by.get(a.agent_id ?? 'none');
      if (row) row.all = val(a.total, m2);
    }
    return [...by.values()].sort((a, b) => b.all - a.all);
  }, [d, m2]);

  const kind1: Column['kind'] = m1 === 'sum' ? 'money' : 'number';
  const kind2: Column['kind'] = m2 === 'sum' ? 'money' : 'number';
  const total1 = m1 !== 'akb';
  const total2 = m2 !== 'akb';
  const agentCols: Column[] = [
    { key: 'name', title: 'Агент' },
    { key: 'total', title: 'Общие заказы', kind: kind1, total: total1 },
    { key: 'shipped', title: 'Отгруженные', kind: kind1, total: total1 },
    { key: 'delivered', title: 'Доставленные', kind: kind1, total: total1 },
  ];
  const catCols: Column[] = [
    { key: 'name', title: 'Агент' },
    { key: 'all', title: m2 === 'sum' ? 'Сумма' : 'Всего', kind: kind2, total: total2 },
    ...catIds.map((id) => ({ key: `c_${id}`, title: nameOf('productCategories', id === 'none' ? null : id), kind: kind2, total: total2 })),
  ];
  const filt = (rows: Row[], q: string) => (q ? rows.filter((x) => String(x.name).toLowerCase().includes(q.toLowerCase())) : rows);
  const excel = (name: string, cols: Column[], rows: Row[]) =>
    downloadCsv(`${name} ${from}—${to}`, cols.map((c) => c.title), rows.map((x) => cols.map((c) => x[c.key] ?? 0)));

  const t = d?.total;
  const debt = n(d?.paid) - n(d?.delivered.sum);
  return (
    <div className="page">
      <PageHeader title="Заказы по агентам" sub="Возвраты с полки уменьшают продажи; бонусы в количество не входят" />
      <div className="card card-pad" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 8, alignItems: 'end' }}>
        {FILTERS.slice(0, 3).map(([label, , c]) => (
          <MultiSelect key={label} label={label} options={coll(c).map((x) => x.name)} value={sel[label] ?? []} onChange={(v) => setSel((s) => ({ ...s, [label]: v }))} />
        ))}
        <MultiSelect label="Статус" options={STATUSES.map(([, t]) => t)} value={statuses} onChange={setStatuses} />
        <label className="field">
          Дата
          <select className="input" value={basis} onChange={(e) => setBasis(e.target.value as 'shipped' | 'ordered')}>
            <option value="shipped">Дата отгрузки</option>
            <option value="ordered">Дата заказа</option>
          </select>
        </label>
        <label className="field">
          С
          <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="field">
          По
          <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        {FILTERS.slice(3).map(([label, , c]) => (
          <MultiSelect key={label} label={label} options={coll(c).map((x) => x.name)} value={sel[label] ?? []} onChange={(v) => setSel((s) => ({ ...s, [label]: v }))} />
        ))}
        <div className="row" style={{ gap: 8 }}>
          <button className="btn primary" onClick={() => setApplied(query)}>
            Фильтр
          </button>
          <button
            className="btn"
            onClick={() => {
              setSel({});
              setStatuses(['Отгружен', 'Доставлен']);
              setBasis('shipped');
              setFrom(monthStart());
              setTo(today());
              setApplied('');
            }}
          >
            Сбросить
          </button>
        </div>
      </div>

      {r.isError && <div className="alert">{errorText(r.error)}</div>}
      {r.isLoading && <div className="empty">Загрузка…</div>}
      {d && t && (
        <>
          <div className="row" style={{ gap: 12, marginTop: 16, flexWrap: 'wrap', alignItems: 'stretch' }}>
            <Card title="Общие заказы" color="#1f7a99" value={money(n(t.sum))} lines={[['Объем', fmt(n(t.volume), 1)], ['АКБ', fmt(t.akb)]]} />
            <Card title="Отгруженные" color="#e8692c" value={money(n(d.shipped.sum))} lines={[['Количество', fmt(n(d.shipped.qty))], ['Объем', fmt(n(d.shipped.volume), 1)], ['АКБ', fmt(d.shipped.akb)]]} />
            <Card title="Доставленные" color="#3d8a5f" value={money(n(d.delivered.sum))} lines={[['Количество', fmt(n(d.delivered.qty))], ['Объем', fmt(n(d.delivered.volume), 1)], ['АКБ', fmt(d.delivered.akb)]]} />
            <Card title="Оплаты агента(ов)" color="#9b51c0" value={money(n(d.paid))} lines={[['Неподтверждённые платежи', money(n(d.unconfirmed))]]} />
            <Card title="Задолженность агента(ов)" color="#c2306b" value={money(debt)} lines={[['Количество заказов', fmt(t.orders)]]} />
          </div>

          <Section title="Торговые агенты" measures={['sum', 'volume', 'weight', 'akb']} measure={m1} setMeasure={setM1}>
            <TableTools q={q1} setQ={setQ1} onExcel={() => excel('Торговые агенты', agentCols, filt(agentRows, q1))} />
            <DataTable columns={agentCols} rows={filt(agentRows, q1)} pageSize={20} />
          </Section>

          <Section title="По категории продуктов" measures={['sum', 'volume', 'weight', 'qty', 'akb']} measure={m2} setMeasure={setM2}>
            <TableTools q={q2} setQ={setQ2} onExcel={() => excel('По категории продуктов', catCols, filt(catRows, q2))} />
            <div style={{ overflowX: 'auto' }}>
              <DataTable columns={catCols} rows={filt(catRows, q2)} pageSize={20} />
            </div>
          </Section>
        </>
      )}
    </div>
  );
}
