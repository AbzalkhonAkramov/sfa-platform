import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ListPage } from '@/pages/ListPage';
import { DataTable } from '@/components/DataTable';
import { MapView } from '@/components/MapView';
import { Kpi, MultiSelect, PageHeader, Seg, useToast } from '@/components/ui';
import { db, ROLES, type Row } from '@/mocks/db';
import { options } from '@/api/client';
import { isServerMode } from '@/api/auth';
import { AccessServerPage } from '@/pages/AccessServerPage';
import { dateTime, money } from '@/format';
import { useQuery } from '@tanstack/react-query';
import { loadSales, type Dim } from '@/api/reports';
import { loadVisitSummary } from '@/api/field';
import { mobileApi } from '@/api/mobile';

const C = ['#3b4fd9', '#11703f', '#d9a20b', '#b42318', '#7a5af8', '#0e9384'];
const short = (v: number) => (Math.abs(v) >= 1e6 ? `${Math.round(v / 1e6)} млн` : money(v));
const SOLD = ['Отгружен', 'Доставлен'];

/** Локальная дата YYYY-MM-DD (не UTC). */
const ymd = (d: Date) => d.toLocaleDateString('sv-SE');
const todayYmd = () => ymd(new Date());
const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d;
};
const PERIOD_DAYS: Record<string, number> = { Сегодня: 1, '7 дней': 7, '14 дней': 14, Месяц: 30 };

const salesByDay = () =>
  Array.from({ length: 14 }, (_, i) => {
    const d = daysAgo(13 - i);
    const key = ymd(d);
    const os = db.orders.filter((o) => o.orderedAt.slice(0, 10) === key && o.kind === 'Продажа');
    return { day: `${d.getDate()}.${d.getMonth() + 1}`, sum: os.reduce((s, o) => s + o.total, 0), orders: os.length };
  });

function ChartCard({ title, children, height = 260 }: { title: string; children: ReactNode; height?: number }) {
  return (
    <div className="card">
      <div className="card-head">
        <h2>{title}</h2>
      </div>
      <div style={{ height, padding: '8px 8px 0' }}>
        <ResponsiveContainer>{children as any}</ResponsiveContainer>
      </div>
    </div>
  );
}

// ---------- Супервайзер ----------
function SupervisorDashboard() {
  return isServerMode() ? <ServerSupervisorDashboard /> : <DemoSupervisorDashboard />;
}

/** Сервер: план/факт визитов за сегодня — /field/summary, последняя синхронизация — /sync/devices. */
function ServerSupervisorDashboard() {
  const [sv, setSv] = useState<string[]>([]);
  const today = todayYmd();
  const sum = useQuery({ queryKey: ['dash-supervisor', today], queryFn: () => loadVisitSummary(today, today) });
  const dev = useQuery({ queryKey: ['dash-devices'], queryFn: () => mobileApi.devices() });
  const agents = db.agents.filter((a) => a.active && (!sv.length || sv.includes(a.supervisor)));
  const rows = agents.map((a) => {
    const s = sum.data?.find((x) => x.id === a.id);
    const sync = (dev.data ?? []).filter((d) => d.employee_id === a.id).map((d) => d.last_sync_at).sort().pop() ?? '';
    return { id: a.id, name: a.name, lastSync: sync, plan: s?.plan ?? 0, visits: s?.visits ?? 0, orders: s?.orders ?? 0, sum: s?.orderSum ?? 0, rejects: s?.rejects ?? 0, inZone: s?.inZone ?? 0 };
  });
  const tot = (k: string) => rows.reduce((t, r) => t + Number((r as any)[k] ?? 0), 0);
  return (
    <div className="page">
      <PageHeader title="Супервайзер" sub={`Сегодня, ${today.split('-').reverse().join('.')} · данные обновляются при синхронизации агентов`}>
        <div style={{ width: 260 }}>
          <MultiSelect label="Все супервайзеры" options={options('supervisors')} value={sv} onChange={setSv} />
        </div>
      </PageHeader>
      {(sum.error || dev.error) && <div className="alert warn">Не удалось загрузить данные: {String((sum.error || dev.error as any)?.message ?? '')}</div>}
      <div className="grid-kpi">
        <Kpi label="Агентов" value={rows.length} />
        <Kpi label="Визиты" value={`${tot('visits')} / ${tot('plan')}`} progress={(tot('visits') / Math.max(1, tot('plan'))) * 100} />
        <Kpi label="Заказов" value={tot('orders')} sub={`${money(tot('sum'))} сум`} />
        <Kpi label="Отказы" value={tot('rejects')} color="var(--danger)" />
        <Kpi label="На одобрении" value={<Link to="/orders">{db.orders.filter((o) => o.status === 'На одобрении').length}</Link>} color="var(--warn)" />
      </div>
      <div className="card">
        <DataTable
          columns={[
            { key: 'name', title: 'Агент' },
            { key: 'lastSync', title: 'Синхр.', kind: 'datetime' },
            { key: 'plan', title: 'План', kind: 'number', total: true },
            { key: 'visits', title: 'Визиты', kind: 'number', total: true },
            { key: 'inZone', title: 'В геозоне', kind: 'number', total: true },
            { key: 'orders', title: 'Заказы', kind: 'number', total: true },
            { key: 'sum', title: 'Сумма', kind: 'money', total: true },
            { key: 'rejects', title: 'Отказы', kind: 'number', total: true },
          ]}
          rows={rows}
        />
      </div>
    </div>
  );
}

function DemoSupervisorDashboard() {
  const [sv, setSv] = useState<string[]>([]);
  const agents = db.agents.filter((a) => a.active && (!sv.length || sv.includes(a.supervisor)));
  const today = '2026-12-13'; // демо-данные сгенерированы на эту дату
  const rows = agents.map((a) => {
    const os = db.orders.filter((o) => o.agent === a.name && o.orderedAt.slice(0, 10) === today);
    const vs = db.visits.filter((v) => v.agent === a.name && v.date.slice(0, 10) === today);
    const plan = db.clients.filter((c) => c.agent === a.name && c.day === 'Вс').length || db.clients.filter((c) => c.agent === a.name).length / 6;
    return { id: a.id, name: a.name, online: a.online ? 'Да' : 'Нет', lastSync: a.lastSync, plan: Math.round(plan), visits: vs.length, orders: os.length, sum: os.reduce((s, o) => s + o.total, 0), rejects: vs.filter((v) => v.result === 'Отказ').length, inZone: vs.filter((v) => v.inZone === 'Да').length };
  });
  const tot = (k: string) => rows.reduce((s, r) => s + (r as any)[k], 0);
  return (
    <div className="page">
      <PageHeader title="Супервайзер" sub="Сегодня, 13.12.2026 · данные обновляются при синхронизации агентов">
        <div style={{ width: 260 }}>
          <MultiSelect label="Все супервайзеры" options={options('supervisors')} value={sv} onChange={setSv} />
        </div>
      </PageHeader>
      <div className="grid-kpi">
        <Kpi label="Агентов онлайн" value={`${rows.filter((r) => r.online === 'Да').length} / ${rows.length}`} color="var(--ok)" />
        <Kpi label="Визиты" value={`${tot('visits')} / ${tot('plan')}`} progress={(tot('visits') / Math.max(1, tot('plan'))) * 100} />
        <Kpi label="Заказов" value={tot('orders')} sub={`${money(tot('sum'))} сум`} />
        <Kpi label="Отказы" value={tot('rejects')} color="var(--danger)" />
        <Kpi label="На одобрении" value={<Link to="/orders">{db.orders.filter((o) => o.status === 'На одобрении').length}</Link>} color="var(--warn)" />
      </div>
      <div className="grid-2">
        <div className="card">
          <DataTable
            columns={[
              { key: 'name', title: 'Агент' },
              { key: 'online', title: 'Онлайн', kind: 'status' },
              { key: 'lastSync', title: 'Синхр.', kind: 'datetime' },
              { key: 'visits', title: 'Визиты', kind: 'number', total: true },
              { key: 'orders', title: 'Заказы', kind: 'number', total: true },
              { key: 'sum', title: 'Сумма', kind: 'money', total: true },
              { key: 'rejects', title: 'Отказы', kind: 'number', total: true },
            ]}
            rows={rows}
          />
        </div>
        <MapView points={agents.map((a) => ({ id: a.id, lat: a.lat, lng: a.lng, label: a.name, sub: a.online ? 'онлайн' : `синхр. ${dateTime(a.lastSync)}`, color: a.online ? '#11703f' : '#8b92a1' }))} height={520} />
      </div>
    </div>
  );
}

// ---------- Продажи ----------
function SalesDashboard() {
  return isServerMode() ? <ServerSalesDashboard /> : <DemoSalesDashboard />;
}

/** Сервер: сводный отчёт продаж (/reports/sales, по отгрузке) за выбранный период. */
function ServerSalesDashboard() {
  const [period, setPeriod] = useState('14 дней');
  const from = ymd(daysAgo(PERIOD_DAYS[period] - 1));
  const to = todayYmd();
  const q = (dims: Dim[], kind?: string[]) =>
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useQuery({ queryKey: ['dash-sales', dims, kind, from, to], queryFn: () => loadSales({ dims, from, to, kind }) });
  const total = q(['kind'], ['sale']);
  const ret = q(['kind'], ['shelf_return']);
  const byDay = q(['day'], ['sale']);
  const byCat = q(['category'], ['sale']);
  const byDir = q(['direction'], ['sale']);
  const byAgent = q(['agent'], ['sale']);
  const t = total.data?.[0];
  const sum = t?.sum ?? 0;
  const days = Array.from({ length: PERIOD_DAYS[period] }, (_, i) => {
    const d = daysAgo(PERIOD_DAYS[period] - 1 - i);
    const r = byDay.data?.find((x) => x.keyId === ymd(d));
    return { day: `${d.getDate()}.${d.getMonth() + 1}`, sum: r?.sum ?? 0 };
  });
  const top = (rows?: Row[]) => [...(rows ?? [])].sort((a, b) => b.sum - a.sum).map((r) => ({ name: r.name, value: r.sum }));
  const err = [total, byDay, byCat].find((x) => x.error)?.error as any;
  return (
    <div className="page">
      <PageHeader title="Продажи" sub="По дате отгрузки: статусы «Отгружен» и «Доставлен»">
        <Seg items={Object.keys(PERIOD_DAYS)} value={period} onChange={setPeriod} />
      </PageHeader>
      {err && <div className="alert warn">Не удалось загрузить отчёт: {String(err.message ?? err)}</div>}
      <div className="grid-kpi">
        <Kpi label="Продажи (отгружено)" value={money(sum)} sub="сум" />
        <Kpi label="Заказов" value={t?.orders ?? 0} />
        <Kpi label="АКБ" value={t?.akb ?? 0} sub={`из ${db.clients.length} клиентов`} />
        <Kpi label="Средний чек" value={money(t?.avg ?? 0)} />
        <Kpi label="Возвраты с полки" value={money(Math.abs(ret.data?.[0]?.sum ?? 0))} color="var(--danger)" />
      </div>
      <ChartCard title="Продажи по дням">
        <BarChart data={days}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="day" tick={{ fontSize: 11 }} />
          <YAxis tickFormatter={short} tick={{ fontSize: 11 }} width={60} />
          <Tooltip formatter={(v: number) => money(v)} />
          <Bar dataKey="sum" name="Сумма" fill={C[0]} radius={[4, 4, 0, 0]} />
        </BarChart>
      </ChartCard>
      <div className="grid-2">
        <ChartCard title="По категориям">
          <BarChart data={top(byCat.data)} layout="vertical" margin={{ left: 40 }}>
            <XAxis type="number" tickFormatter={short} tick={{ fontSize: 11 }} />
            <YAxis type="category" dataKey="name" width={150} tick={{ fontSize: 11 }} />
            <Tooltip formatter={(v: number) => money(v)} />
            <Bar dataKey="value" name="Сумма" fill={C[0]} radius={[0, 4, 4, 0]} />
          </BarChart>
        </ChartCard>
        <ChartCard title="По направлениям">
          <PieChart>
            <Pie data={top(byDir.data)} dataKey="value" nameKey="name" innerRadius={60} outerRadius={100} label={(e) => e.name}>
              {top(byDir.data).map((_, i) => (
                <Cell key={i} fill={C[i % C.length]} />
              ))}
            </Pie>
            <Tooltip formatter={(v: number) => money(v)} />
          </PieChart>
        </ChartCard>
      </div>
      <ChartCard title="Топ агентов">
        <BarChart data={top(byAgent.data).slice(0, 8)}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="name" tick={{ fontSize: 11 }} />
          <YAxis tickFormatter={short} tick={{ fontSize: 11 }} width={60} />
          <Tooltip formatter={(v: number) => money(v)} />
          <Bar dataKey="value" name="Сумма" fill={C[1]} radius={[4, 4, 0, 0]} />
        </BarChart>
      </ChartCard>
    </div>
  );
}

function DemoSalesDashboard() {
  const [period, setPeriod] = useState('14 дней');
  const sold = db.orders.filter((o) => SOLD.includes(o.status));
  const sum = sold.reduce((s, o) => s + o.total, 0);
  const byCat = db.productCategories.map((c) => {
    const ids = new Set(db.products.filter((p) => p.category === c.name).map((p) => p.id));
    const okOrders = new Set(sold.map((o) => o.id));
    return { name: c.name, value: db.orderLines.filter((l) => ids.has(l.productId) && okOrders.has(l.orderId)).reduce((s, l) => s + l.sum, 0) };
  });
  const byDir = db.tradeDirections.map((d) => ({ name: d.name, value: sold.filter((o) => o.direction === d.name).reduce((s, o) => s + o.total, 0) }));
  const topAgents = db.agents
    .slice(0, 15)
    .map((a) => ({ name: a.name.replace(/^ТП-\d /, ''), value: sold.filter((o) => o.agent === a.name).reduce((s, o) => s + o.total, 0) }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 8);
  return (
    <div className="page">
      <PageHeader title="Продажи">
        <Seg items={['Сегодня', '7 дней', '14 дней', 'Месяц']} value={period} onChange={setPeriod} />
      </PageHeader>
      <div className="grid-kpi">
        <Kpi label="Продажи (отгружено)" value={money(sum)} sub="сум" />
        <Kpi label="Заказов" value={sold.length} />
        <Kpi label="АКБ" value={new Set(sold.map((o) => o.clientId)).size} sub={`из ${db.clients.length} клиентов`} />
        <Kpi label="Средний чек" value={money(Math.round(sum / Math.max(1, sold.length)))} />
        <Kpi label="Возвраты с полки" value={money(Math.abs(db.orders.filter((o) => o.kind === 'Возврат с полки').reduce((s, o) => s + o.total, 0)))} color="var(--danger)" />
      </div>
      <ChartCard title="Продажи по дням">
        <BarChart data={salesByDay()}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="day" tick={{ fontSize: 11 }} />
          <YAxis tickFormatter={short} tick={{ fontSize: 11 }} width={60} />
          <Tooltip formatter={(v: number) => money(v)} />
          <Bar dataKey="sum" name="Сумма" fill={C[0]} radius={[4, 4, 0, 0]} />
        </BarChart>
      </ChartCard>
      <div className="grid-2">
        <ChartCard title="По категориям">
          <BarChart data={byCat} layout="vertical" margin={{ left: 40 }}>
            <XAxis type="number" tickFormatter={short} tick={{ fontSize: 11 }} />
            <YAxis type="category" dataKey="name" width={150} tick={{ fontSize: 11 }} />
            <Tooltip formatter={(v: number) => money(v)} />
            <Bar dataKey="value" name="Сумма" fill={C[0]} radius={[0, 4, 4, 0]} />
          </BarChart>
        </ChartCard>
        <ChartCard title="По направлениям">
          <PieChart>
            <Pie data={byDir} dataKey="value" nameKey="name" innerRadius={60} outerRadius={100} label={(e) => e.name}>
              {byDir.map((_, i) => (
                <Cell key={i} fill={C[i]} />
              ))}
            </Pie>
            <Tooltip formatter={(v: number) => money(v)} />
          </PieChart>
        </ChartCard>
      </div>
      <ChartCard title="Топ агентов">
        <BarChart data={topAgents}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="name" tick={{ fontSize: 11 }} />
          <YAxis tickFormatter={short} tick={{ fontSize: 11 }} width={60} />
          <Tooltip formatter={(v: number) => money(v)} />
          <Bar dataKey="value" name="Сумма" fill={C[1]} radius={[4, 4, 0, 0]} />
        </BarChart>
      </ChartCard>
    </div>
  );
}

// ---------- Финансы ----------
function FinanceDashboard() {
  const confirmed = db.payments.filter((p) => p.status === 'Подтверждена');
  const pending = db.payments.filter((p) => p.status !== 'Подтверждена');
  const debt = db.clients.reduce((s, c) => s + c.debt, 0);
  const month = todayYmd().slice(0, 7);
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = daysAgo(13 - i);
    const k = ymd(d);
    return { day: `${d.getDate()}.${d.getMonth() + 1}`, in: confirmed.filter((p) => ymd(new Date(p.date)) === k).reduce((s, p) => s + p.amount, 0), out: db.expenses.filter((e) => ymd(new Date(e.date)) === k).reduce((s, e) => s + e.amount, 0) };
  });
  const byMethod = db.paymentMethods.map((m) => ({ name: m.name, value: confirmed.filter((p) => p.method === m.name).reduce((s, p) => s + p.amount, 0) })).filter((x) => x.value);
  return (
    <div className="page">
      <PageHeader title="Финансы" />
      <div className="grid-kpi">
        <Kpi label="Дебиторка клиентов" value={money(debt)} color="var(--danger)" />
        <Kpi label="Ждёт подтверждения" value={<Link to="/finance/approval">{money(pending.reduce((s, p) => s + p.amount, 0))}</Link>} sub={`${pending.length} оплат`} color="var(--warn)" />
        <Kpi label="В кассах" value={money(db.cashboxes.reduce((s, c) => s + c.balance, 0))} color="var(--ok)" />
        <Kpi label="Расходы за месяц" value={money(db.expenses.filter((e) => ymd(new Date(e.date)).startsWith(month)).reduce((s, e) => s + e.amount, 0))} />
        <Kpi label="Долг поставщикам" value={money(Math.abs(db.suppliers.reduce((s, x) => s + x.balance, 0)))} />
      </div>
      <ChartCard title="Поступления и расходы по дням">
        <LineChart data={days}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="day" tick={{ fontSize: 11 }} />
          <YAxis tickFormatter={short} tick={{ fontSize: 11 }} width={60} />
          <Tooltip formatter={(v: number) => money(v)} />
          <Line dataKey="in" name="Поступления" stroke={C[1]} strokeWidth={2} dot={false} />
          <Line dataKey="out" name="Расходы" stroke={C[3]} strokeWidth={2} dot={false} />
        </LineChart>
      </ChartCard>
      <div className="grid-2">
        <ChartCard title="Оплаты по способам">
          <PieChart>
            <Pie data={byMethod} dataKey="value" nameKey="name" innerRadius={60} outerRadius={100} label={(e) => e.name}>
              {byMethod.map((_, i) => (
                <Cell key={i} fill={C[i]} />
              ))}
            </Pie>
            <Tooltip formatter={(v: number) => money(v)} />
          </PieChart>
        </ChartCard>
        <div className="card">
          <div className="card-head">
            <h2>Крупнейшие должники</h2>
            <Link to="/finance/balances" className="small">
              Все балансы
            </Link>
          </div>
          <DataTable
            footer={false}
            columns={[
              { key: 'name', title: 'Клиент', link: (r) => `/clients/${r.id}` },
              { key: 'agent', title: 'Агент' },
              { key: 'balance', title: 'Баланс', kind: 'money' },
            ]}
            rows={[...db.clients].sort((a, b) => a.balance - b.balance).slice(0, 8)}
          />
        </div>
      </div>
    </div>
  );
}

// ---------- GPS ----------
function GpsPage() {
  const [sel, setSel] = useState<string[]>([]);
  const agents = db.agents.filter((a) => a.active && (!sel.length || sel.includes(a.name)));
  return (
    <div className="page">
      <PageHeader title="GPS-мониторинг" sub="Последняя известная точка каждого агента">
        <div style={{ width: 280 }}>
          <MultiSelect label="Все агенты" options={options('agents')} value={sel} onChange={setSel} />
        </div>
      </PageHeader>
      <div className="grid-2">
        <MapView points={agents.map((a) => ({ id: a.id, lat: a.lat, lng: a.lng, label: a.name, sub: `${a.online ? 'онлайн' : 'офлайн'} · ${dateTime(a.lastSync)}`, color: a.online ? '#11703f' : '#8b92a1' }))} height={600} />
        <div className="card">
          <DataTable
            columns={[
              { key: 'name', title: 'Агент' },
              { key: 'online', title: 'Статус', render: (r) => <span className={`badge ${r.online ? 'green' : 'gray'}`}>{r.online ? 'Онлайн' : 'Офлайн'}</span> },
              { key: 'lastSync', title: 'Последняя точка', kind: 'datetime' },
              { key: 'device', title: 'Устройство' },
            ]}
            rows={agents}
          />
        </div>
      </div>
    </div>
  );
}

function TracksPage() {
  const [agent, setAgent] = useState(db.agents[0] ? [db.agents[0].name] : []);
  const [day, setDay] = useState('2026-12-13');
  const a = db.agents.find((x) => x.name === agent[0]) ?? db.agents[0];
  const clients = db.clients.filter((c) => c.agent === a.name).slice(0, 12);
  const track: [number, number][] = clients.map((c) => [c.lat, c.lng]);
  const visits = clients.map((c, i) => ({ id: c.id, n: i + 1, name: c.name, time: `${9 + Math.floor(i / 2)}:${i % 2 ? '30' : '05'}`, duration: 5 + ((i * 7) % 20), inZone: i % 5 === 3 ? 'Нет' : 'Да' }));
  return (
    <div className="page">
      <PageHeader title="Треки агентов">
        <div style={{ width: 260 }}>
          <MultiSelect single label="Агент" options={options('agents')} value={agent} onChange={(v) => v.length && setAgent(v)} />
        </div>
        <input className="input" type="date" value={day} onChange={(e) => setDay(e.target.value)} style={{ width: 170 }} aria-label="День" />
      </PageHeader>
      <div className="grid-kpi">
        <Kpi label="Пройдено" value="38,4 км" />
        <Kpi label="Визитов" value={visits.length} />
        <Kpi label="Вне геозоны" value={visits.filter((v) => v.inZone === 'Нет').length} color="var(--danger)" />
        <Kpi label="Рабочее время" value="08:52 – 18:10" />
      </div>
      <div className="grid-2">
        <MapView points={clients.map((c, i) => ({ id: c.id, lat: c.lat, lng: c.lng, label: `${i + 1}. ${c.name}`, color: visits[i].inZone === 'Да' ? '#3b4fd9' : '#b42318' }))} track={track} height={540} />
        <div className="card">
          <DataTable
            columns={[
              { key: 'n', title: '№', kind: 'number' },
              { key: 'name', title: 'Клиент' },
              { key: 'time', title: 'Время' },
              { key: 'duration', title: 'Мин', kind: 'number' },
              { key: 'inZone', title: 'В геозоне', kind: 'status' },
            ]}
            rows={visits}
          />
        </div>
      </div>
    </div>
  );
}

// ---------- Контроль доступа ----------
const PERMS: { group: string; items: string[] }[] = [
  { group: 'Заявки', items: ['Просмотр', 'Создание', 'Редактирование', 'Одобрение / отклонение', 'Смена статуса', 'Отмена отгруженных', 'Печать накладных'] },
  { group: 'Клиенты', items: ['Просмотр', 'Создание', 'Редактирование', 'Подтверждение новых', 'Объединение', 'Изменение лимитов'] },
  { group: 'Склад', items: ['Просмотр остатков', 'Поступления', 'Подтверждение поступлений', 'Перемещения', 'Корректировки', 'Списания', 'Видеть себестоимость'] },
  { group: 'Касса', items: ['Оплаты клиентов', 'Подтверждение оплат', 'Расходы', 'Поставщики', 'Кассы', 'P&L и баланс'] },
  { group: 'Команда', items: ['Агенты', 'Настройки приложения агента', 'KPI и планы', 'Задачи'] },
  { group: 'Отчёты', items: ['Отчёты по продажам', 'Финансовые отчёты', 'Excel-экспорт', 'GPS'] },
  { group: 'Настройки', items: ['Справочники', 'Товары и цены', 'Бонусы и скидки', 'Пользователи', 'Закрытие периодов', 'Интеграции'] },
];
const ACCESS_STORE: Record<string, boolean> = {};
function AccessPage() {
  const toast = useToast();
  const [role, setRole] = useState('Менеджер');
  const [on, setOn] = useState<Record<string, boolean>>(() => ({ ...ACCESS_STORE }));
  const dirty = Object.keys(on).some((k) => on[k] !== ACCESS_STORE[k]);
  const key = (g: string, i: string) => `${role}|${g}|${i}`;
  const val = (g: string, i: string) => on[key(g, i)] ?? (role === 'Администратор' || (role === 'Менеджер' && g !== 'Настройки') || (role === 'Кассир' && g === 'Касса') || (role === 'Складчик' && g === 'Склад'));
  return (
    <div className="page">
      <PageHeader title="Контроль доступа" sub="Права роли. Можно переопределить для конкретного пользователя.">
        <button className="btn" disabled={!dirty} onClick={() => setOn({ ...ACCESS_STORE })}>
          Отменить изменения
        </button>
        <button
          className="btn primary"
          disabled={!dirty}
          onClick={() => {
            Object.assign(ACCESS_STORE, on);
            setOn({ ...ACCESS_STORE });
            toast('Права сохранены, применятся при следующем входе пользователей');
          }}
        >
          Сохранить
        </button>
      </PageHeader>
      <div className="settings">
        <nav className="settings-nav" style={{ width: 220 }}>
          {ROLES.map((r) => (
            <a key={r} href="#" className={r === role ? 'active' : ''} onClick={(e) => (e.preventDefault(), setRole(r))}>
              {r}
            </a>
          ))}
        </nav>
        <div className="settings-body grid-2">
          {PERMS.map((p) => (
            <div key={p.group} className="card">
              <div className="card-head">
                <h2>{p.group}</h2>
                <label className="row small">
                  <input type="checkbox" checked={p.items.every((i) => val(p.group, i))} onChange={(e) => setOn((s) => ({ ...s, ...Object.fromEntries(p.items.map((i) => [key(p.group, i), e.target.checked])) }))} /> все
                </label>
              </div>
              <div className="card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {p.items.map((i) => (
                  <label key={i} className="row">
                    <input type="checkbox" checked={val(p.group, i)} onChange={(e) => setOn((s) => ({ ...s, [key(p.group, i)]: e.target.checked }))} /> {i}
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export const miscPages: Record<string, () => ReactNode> = {
  '/dashboard': () => <SupervisorDashboard />,
  '/dashboard/sales': () => <SalesDashboard />,
  '/dashboard/finance': () => <FinanceDashboard />,
  '/gps': () => <GpsPage />,
  '/gps/tracks': () => <TracksPage />,
  '/access': () => (isServerMode() ? <AccessServerPage /> : <AccessPage />),
  '/notifications': () => (
    <ListPage
      def={{
        title: 'Центр уведомлений',
        collection: 'notifications',
        columns: [
          { key: 'date', title: 'Когда', kind: 'datetime' },
          { key: 'kind', title: 'Раздел' },
          { key: 'text', title: 'Событие' },
        ],
        filters: [{ key: 'kind', label: 'Раздел' }],
      }}
    />
  ),
  '/integration-log': () => (
    <ListPage
      def={{
        title: 'Журнал интеграций',
        collection: 'integrationLog',
        dateField: 'date',
        columns: [
          { key: 'date', title: 'Когда', kind: 'datetime' },
          { key: 'system', title: 'Система' },
          { key: 'direction', title: 'Направление' },
          { key: 'status', title: 'Статус', kind: 'status' },
          { key: 'message', title: 'Сообщение' },
        ],
        filters: [{ key: 'system', label: 'Система' }, { key: 'status', label: 'Статус' }],
      }}
    />
  ),
};

