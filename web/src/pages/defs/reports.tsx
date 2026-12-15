import { useState, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { Column, ListDef, Row } from '@/components/types';
import { ListPage } from '@/pages/ListPage';
import { PhotoReportDetail, VisitDetail } from './details';
import { DataTable } from '@/components/DataTable';
import { Dropdown, MultiSelect, PageHeader, useToast } from '@/components/ui';
import { FormModal } from '@/components/Form';
import { db, newId } from '@/mocks/db';
import { downloadCsv, money } from '@/format';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isServerMode } from '@/api/auth';
import { errorText } from '@/api/http';
import { DIM_TITLE, loadOrderLines, loadSales, templatesApi, type Dim } from '@/api/reports';
import { loadMovements } from '@/api/stockDocs';
import { ServerReport } from './warehouse';
import { fieldServerPages } from './field';

const SOLD = ['Отгружен', 'Доставлен'];
const sold = () => db.orders.filter((o) => SOLD.includes(o.status) && o.kind === 'Продажа');

// group orders by a field
function byOrders(field: string, filter: (o: Row) => boolean = (o) => SOLD.includes(o.status)): Row[] {
  const m = new Map<string, Row>();
  db.orders.filter(filter).forEach((o) => {
    const k = String(o[field] || '—');
    const x = m.get(k) ?? { id: k, name: k, orders: 0, sum: 0, qty: 0, clients: new Set<string>() };
    x.orders += 1;
    x.sum += o.total;
    x.qty += o.qty;
    x.clients.add(o.clientId);
    m.set(k, x);
  });
  return [...m.values()].map((x) => ({ ...x, akb: x.clients.size, avg: Math.round(x.sum / x.orders), clients: undefined }));
}
const aggCols = (title: string): Column[] => [
  { key: 'name', title },
  { key: 'orders', title: 'Заказов', kind: 'number', total: true },
  { key: 'akb', title: 'АКБ', kind: 'number', total: true },
  { key: 'qty', title: 'Кол-во, шт', kind: 'number', total: true },
  { key: 'sum', title: 'Сумма', kind: 'money', total: true },
  { key: 'avg', title: 'Средний чек', kind: 'money' },
];
const report = (title: string, rows: () => Row[], columns: Column[], extra: Partial<ListDef> = {}): (() => ReactNode) => () => <ListPage def={{ title, rows, columns, dateField: 'none', ...extra }} />;

const productSales = () => {
  const m = new Map<string, Row>();
  const ok = new Set(sold().map((o) => o.id));
  db.orderLines.filter((l) => ok.has(l.orderId)).forEach((l) => {
    const p = db.products.find((x) => x.id === l.productId)!;
    const x = m.get(l.productId) ?? { id: l.productId, name: l.product, category: p.category, brand: p.brand, qty: 0, blocks: 0, sum: 0, orders: 0 };
    x.qty += l.qty;
    x.blocks += l.blocks;
    x.sum += l.sum;
    x.orders += 1;
    m.set(l.productId, x);
  });
  return [...m.values()].sort((a, b) => b.sum - a.sum);
};

const abc = () => {
  const rows = byOrders('client').sort((a, b) => b.sum - a.sum);
  const total = rows.reduce((s, r) => s + r.sum, 0);
  let acc = 0;
  return rows.map((r) => {
    acc += r.sum;
    const share = acc / total;
    return { ...r, share: Math.round((r.sum / total) * 1000) / 10, cls: share <= 0.8 ? 'A' : share <= 0.95 ? 'B' : 'C' };
  });
};
const rfm = () =>
  byOrders('client').map((r, i) => {
    const R = 1 + (i % 5);
    const F = r.orders >= 3 ? 5 : r.orders + 1;
    const M = r.sum > 8_000_000 ? 5 : r.sum > 4_000_000 ? 4 : r.sum > 2_000_000 ? 3 : 2;
    const seg = R >= 4 && F >= 3 ? 'Чемпионы' : R >= 3 ? 'Лояльные' : F >= 3 ? 'В зоне риска' : 'Спящие';
    return { ...r, R, F, M, rfm: `${R}${F}${M}`, seg };
  });

function BuilderPage() {
  const toast = useToast();
  const dims = ['Агент', 'Клиент', 'Территория', 'Направление', 'Склад', 'Экспедитор', 'Статус', 'Тип заявки'];
  const fieldOf: Record<string, string> = { Агент: 'agent', Клиент: 'client', Территория: 'territory', Направление: 'direction', Склад: 'warehouse', Экспедитор: 'expeditor', Статус: 'status', 'Тип заявки': 'kind' };
  const [dim, setDim] = useState(['Агент']);
  const [metrics, setMetrics] = useState(['Сумма', 'Заказов']);
  const [saving, setSaving] = useState(false);
  const [, force] = useState(0);
  const templates = db.reportTemplates;
  const rows = byOrders(fieldOf[dim[0] ?? 'Агент'], () => true).sort((a, b) => b.sum - a.sum);
  const mcols: Record<string, Column> = { Сумма: { key: 'sum', title: 'Сумма', kind: 'money', total: true }, Заказов: { key: 'orders', title: 'Заказов', kind: 'number', total: true }, АКБ: { key: 'akb', title: 'АКБ', kind: 'number' }, Количество: { key: 'qty', title: 'Кол-во', kind: 'number', total: true }, 'Средний чек': { key: 'avg', title: 'Средний чек', kind: 'money' } };
  return (
    <div className="page">
      <PageHeader title="Конструктор отчётов" sub="Выберите группировку и показатели. Шаблон можно сохранить.">
        {templates.length > 0 && (
          <Dropdown
            label={`Шаблоны (${templates.length})`}
            items={templates.map((t) => ({ label: t.name, onClick: () => (setDim([t.dim]), setMetrics(t.metrics)) }))}
          />
        )}
        <button className="btn" onClick={() => downloadCsv(`Отчёт по ${dim[0] ?? 'Агент'}`, [dim[0] ?? 'Агент', ...metrics], rows.map((r) => [r.name, ...metrics.map((m) => r[mcols[m].key])]))}>
          Экспорт в Excel
        </button>
        <button className="btn" onClick={() => setSaving(true)}>
          Сохранить шаблон
        </button>
      </PageHeader>
      {saving && (
        <FormModal
          def={{ title: 'Сохранить шаблон отчёта', fields: [{ key: 'name', label: 'Название шаблона', required: true }] }}
          initial={{ name: `${dim[0]}: ${metrics.join(', ')}` }}
          onClose={() => setSaving(false)}
          onSave={(v) => {
            const ex = templates.find((t) => t.name === v.name);
            if (ex) Object.assign(ex, { dim: dim[0], metrics });
            else templates.unshift({ id: newId('rt'), name: v.name, dim: dim[0], metrics });
            setSaving(false);
            force((x) => x + 1);
            toast('Шаблон сохранён');
          }}
        />
      )}
      <div className="card">
        <div className="filters">
          <div className="field">
            Группировка
            <MultiSelect single label="Группировка" options={dims} value={dim} onChange={(v) => setDim(v.length ? v : ['Агент'])} />
          </div>
          <div className="field">
            Показатели
            <MultiSelect label="Показатели" options={Object.keys(mcols)} value={metrics} onChange={setMetrics} />
          </div>
        </div>
      </div>
      <div className="card card-pad" style={{ height: 300 }}>
        <ResponsiveContainer>
          <BarChart data={rows.slice(0, 15)}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="name" tick={{ fontSize: 11 }} interval={0} angle={-20} height={60} textAnchor="end" />
            <YAxis tickFormatter={(v) => `${Math.round(v / 1e6)} млн`} tick={{ fontSize: 11 }} width={60} />
            <Tooltip formatter={(v: number) => money(v)} />
            <Bar dataKey="sum" name="Сумма" fill="#3b4fd9" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="card">
        <DataTable columns={[{ key: 'name', title: dim[0] ?? 'Агент' }, ...metrics.map((m) => mcols[m])]} rows={rows} />
      </div>
    </div>
  );
}

function ExportPage() {
  const toast = useToast();
  const [from, setFrom] = useState(new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10));
  const [to, setTo] = useState(new Date().toISOString().slice(0, 10));
  const inP = (d: unknown) => {
    const x = String(d ?? '').slice(0, 10);
    return x >= from && x <= to;
  };
  const orderIds = () => new Set(db.orders.filter((o) => inP(o.orderedAt)).map((o) => o.id));
  const SETS: Record<string, () => [string[], unknown[][]]> = {
    'Заказы (шапка)': () => [
      ['Номер', 'Дата', 'Тип', 'Статус', 'Клиент', 'Агент', 'Экспедитор', 'Склад', 'Направление', 'Тип цены', 'Оплата', 'Кол-во', 'Сумма'],
      db.orders.filter((o) => inP(o.orderedAt)).map((o) => [o.code, String(o.orderedAt).slice(0, 16), o.kind, o.status, o.client, o.agent, o.expeditor, o.warehouse, o.direction, o.priceType, o.paymentMethod, o.qty, o.total]),
    ],
    'Заказы (строки товаров)': () => {
      const ids = orderIds();
      const code = new Map(db.orders.map((o) => [o.id, o.code]));
      return [['Заказ', 'Товар', 'Блоки', 'Штуки', 'Цена', 'Скидка %', 'Сумма'], db.orderLines.filter((l) => ids.has(l.orderId)).map((l) => [code.get(l.orderId), l.product, l.blocks, l.qty, l.price, l.discount, l.sum])];
    },
    Оплаты: () => [['Оплата', 'Дата', 'Клиент', 'Заказ', 'Способ', 'Направление', 'Сумма', 'Принял', 'Касса', 'Статус'], db.payments.filter((p) => inP(p.date)).map((p) => [p.code, String(p.date).slice(0, 16), p.client, p.order, p.method, p.direction, p.amount, p.collector, p.cashbox, p.status])],
    Клиенты: () => [['Код', 'Клиент', 'Телефон', 'Адрес', 'Территория', 'Категория', 'Агент', 'День', 'Баланс', 'Лимит'], db.clients.map((c) => [c.code, c.name, c.phone, c.address, c.territory, c.category, c.agent, c.day, c.balance, c.creditLimit])],
    Остатки: () => [['Склад', 'Товар', 'Остаток', 'Резерв', 'Доступно'], db.stock.map((s) => [s.warehouse, s.product, s.qty, s.reserved, s.available])],
    Визиты: () => [['Дата', 'Агент', 'Клиент', 'Начало', 'Конец', 'Мин', 'В геозоне', 'Результат'], db.visits.filter((v) => inP(v.date)).map((v) => [String(v.date).slice(0, 10), v.agent, v.client, v.start, v.end, v.duration, v.inZone, v.result])],
    Расходы: () => [['Дата', 'Статья', 'Касса', 'Сумма', 'Комментарий'], db.expenses.filter((e) => inP(e.date)).map((e) => [String(e.date).slice(0, 10), e.article, e.cashbox, e.amount, e.comment])],
    'Движение товаров': () => [
      ['Документ', 'Дата', 'Товар', 'Кол-во', 'Цена', 'Сумма'],
      (['purchases', 'transfers', 'adjustments', 'writeoffs', 'supplierReturns'] as const).flatMap((c) => {
        const docs = new Map(db[c].filter((d) => inP(d.date)).map((d) => [d.id, d]));
        return db.docLines.filter((l) => docs.has(l.docId)).map((l) => [docs.get(l.docId)!.code, String(docs.get(l.docId)!.date).slice(0, 10), l.product, l.qty, l.price, l.sum]);
      }),
    ],
  };
  return (
    <div className="page">
      <PageHeader title="Excel-экспорт" sub="Выгрузка «сырых» данных за период в CSV (открывается в Excel).">
        <label className="field">
          С
          <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="field">
          По
          <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </PageHeader>
      <div className="grid-2">
        {Object.keys(SETS).map((s) => (
          <div key={s} className="card card-pad row" style={{ justifyContent: 'space-between' }}>
            <strong>{s}</strong>
            <button
              className="btn"
              onClick={() => {
                const [h, rows] = SETS[s]();
                downloadCsv(`${s} ${from}—${to}`, h, rows);
                toast(`${s}: строк ${rows.length}`);
              }}
            >
              Скачать
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

const visitAgg = () =>
  db.agents.slice(0, 15).map((a) => {
    const v = db.visits.filter((x) => x.agent === a.name);
    const plan = db.clients.filter((c) => c.agent === a.name).length;
    return { id: a.id, name: a.name, plan, fact: v.length, orders: v.filter((x) => x.result === 'Заказ').length, rejects: v.filter((x) => x.result === 'Отказ').length, inZone: v.filter((x) => x.inZone === 'Да').length, pct: plan ? Math.round((v.length / plan) * 100) : 0, minutes: v.reduce((s, x) => s + x.duration, 0) };
  });

const mockPages: Record<string, () => ReactNode> = {
  '/reports/agents': report('Заказы по агентам', () => byOrders('agent'), aggCols('Агент'), { filters: [{ key: 'name', label: 'Агент' }] }),
  '/reports/clients': report('Продажи по клиентам', () => byOrders('client'), aggCols('Клиент')),
  '/reports/products': report('Продажи по товарам (SKU)', productSales, [
    { key: 'name', title: 'Товар' },
    { key: 'category', title: 'Категория' },
    { key: 'brand', title: 'Бренд' },
    { key: 'orders', title: 'Строк заказов', kind: 'number', total: true },
    { key: 'blocks', title: 'Блоков', kind: 'number', total: true },
    { key: 'qty', title: 'Штук', kind: 'number', total: true },
    { key: 'sum', title: 'Сумма', kind: 'money', total: true },
  ], { filters: [{ key: 'category', label: 'Категория' }, { key: 'brand', label: 'Бренд' }] }),
  '/reports/order-count': report('Отчёт по количеству заказов', () => byOrders('status', () => true), [{ key: 'name', title: 'Статус', kind: 'status' }, { key: 'orders', title: 'Заказов', kind: 'number', total: true }, { key: 'sum', title: 'Сумма', kind: 'money', total: true }]),
  '/reports/expeditors': report('Отгрузки по экспедиторам', () => byOrders('expeditor'), aggCols('Экспедитор')),
  '/reports/shelf-returns': report('Возвраты с полки', () => byOrders('agent', (o) => o.kind === 'Возврат с полки'), aggCols('Агент')),
  '/reports/expeditor-returns': report('Возвраты экспедиторов', () => byOrders('expeditor', (o) => o.status === 'Возврат'), aggCols('Экспедитор')),
  '/reports/export': () => <ExportPage />,
  '/reports/equipment': report('Отчёт по оборудованию', () => db.inventoryTypes.map((t) => { const e = db.equipment.filter((x) => x.type === t.name); return { id: t.id, name: t.name, total: e.length, installed: e.filter((x) => x.status === 'Установлено').length, stock: e.filter((x) => x.status === 'На складе').length, repair: e.filter((x) => x.status === 'В ремонте').length }; }), [
    { key: 'name', title: 'Тип' },
    { key: 'total', title: 'Всего', kind: 'number', total: true },
    { key: 'installed', title: 'Установлено', kind: 'number', total: true },
    { key: 'stock', title: 'На складе', kind: 'number', total: true },
    { key: 'repair', title: 'В ремонте', kind: 'number', total: true },
  ]),
  '/reports/photos': () => (
    <ListPage
      def={{
        title: 'Фотоотчёты',
        collection: 'photoReports',
        dateField: 'date',
        columns: [
          { key: 'date', title: 'Дата', kind: 'datetime' },
          { key: 'agent', title: 'Агент' },
          { key: 'client', title: 'Клиент' },
          { key: 'category', title: 'Категория' },
          { key: 'photos', title: 'Фото', kind: 'number', total: true },
          { key: 'rating', title: 'Оценка' },
        ],
        detail: (r, close) => <PhotoReportDetail r={r} onClose={close} />,
        filters: [{ key: 'agent', label: 'Агент' }, { key: 'category', label: 'Категория' }],
        bulk: [{ label: 'Оценка 5', patch: { rating: '5' } }, { label: 'Оценка 4', patch: { rating: '4' } }, { label: 'Оценка 3', patch: { rating: '3' } }],
      }}
    />
  ),
  '/reports/tasks': report('Отчёт по задачам', () => db.agents.slice(0, 15).map((a) => { const t = db.tasks.filter((x) => x.assignee === a.name); return { id: a.id, name: a.name, total: t.length, done: t.filter((x) => x.status === 'Выполнена').length, overdue: t.filter((x) => x.status === 'Просрочена').length, open: t.filter((x) => ['Новая', 'В работе'].includes(x.status)).length }; }), [
    { key: 'name', title: 'Исполнитель' },
    { key: 'total', title: 'Всего', kind: 'number', total: true },
    { key: 'done', title: 'Выполнено', kind: 'number', total: true },
    { key: 'open', title: 'В работе', kind: 'number', total: true },
    { key: 'overdue', title: 'Просрочено', kind: 'number', total: true },
  ]),
  '/reports/feedback': report('Обратная связь (бот акта сверки)', () => db.payments.filter((p) => p.clientConfirmed === 'Да').map((p) => ({ id: p.id, date: p.date, client: p.client, amount: p.amount, answer: 'Подтвердил' })), [
    { key: 'date', title: 'Дата', kind: 'datetime' },
    { key: 'client', title: 'Клиент' },
    { key: 'amount', title: 'Сумма оплаты', kind: 'money', total: true },
    { key: 'answer', title: 'Ответ клиента' },
  ]),
  '/reports/bonuses': report('Отчёт по бонусам', () => db.bonuses.map((b, i) => ({ id: b.id, name: b.name, kind: b.kind, orders: 10 + i * 7, qty: 30 + i * 11, sum: (30 + i * 11) * 25000 })), [
    { key: 'name', title: 'Бонус' },
    { key: 'kind', title: 'Тип' },
    { key: 'orders', title: 'Заказов', kind: 'number', total: true },
    { key: 'qty', title: 'Выдано, шт', kind: 'number', total: true },
    { key: 'sum', title: 'Стоимость', kind: 'money', total: true },
  ]),
  '/reports/bonus-accumulation': report('Накопительный бонус', () => db.clients.slice(0, 40).map((c, i) => ({ id: c.id, name: c.name, agent: c.agent, bought: 10 + ((i * 7) % 40), threshold: 50, earned: Math.floor((10 + ((i * 7) % 40)) / 50) })), [
    { key: 'name', title: 'Клиент' },
    { key: 'agent', title: 'Агент' },
    { key: 'bought', title: 'Накоплено, шт', kind: 'number' },
    { key: 'threshold', title: 'Порог', kind: 'number' },
    { key: 'earned', title: 'Положено бонусов', kind: 'number', total: true },
  ]),
  '/reports/visits': report('Отчёт по визитам', visitAgg, [
    { key: 'name', title: 'Агент' },
    { key: 'plan', title: 'План', kind: 'number', total: true },
    { key: 'fact', title: 'Факт', kind: 'number', total: true },
    { key: 'pct', title: 'Выполнение', kind: 'percent' },
    { key: 'orders', title: 'С заказом', kind: 'number', total: true },
    { key: 'rejects', title: 'Отказы', kind: 'number', total: true },
    { key: 'inZone', title: 'В геозоне', kind: 'number', total: true },
  ]),
  '/reports/daily-visits': () => (
    <ListPage
      def={{
        title: 'Дневное посещение',
        collection: 'visits',
        dateField: 'date',
        columns: [
          { key: 'date', title: 'Дата', kind: 'date' },
          { key: 'agent', title: 'Агент' },
          { key: 'client', title: 'Клиент' },
          { key: 'territory', title: 'Территория' },
          { key: 'start', title: 'Начало' },
          { key: 'end', title: 'Конец' },
          { key: 'duration', title: 'Мин', kind: 'number' },
          { key: 'distance', title: 'До точки, м', kind: 'number' },
          { key: 'inZone', title: 'В геозоне', kind: 'status' },
          { key: 'result', title: 'Результат' },
        ],
        filters: [{ key: 'agent', label: 'Агент' }, { key: 'result', label: 'Результат' }, { key: 'inZone', label: 'В геозоне' }],
        detail: (r, close) => <VisitDetail v={r} onClose={close} />,
      }}
    />
  ),
  '/reports/working-time': report('Итоги визитов (рабочее время)', () => visitAgg().map((r) => ({ ...r, avg: r.fact ? Math.round(r.minutes / r.fact) : 0, first: '09:0' + (r.fact % 10), last: '18:' + (10 + (r.fact % 40)) })), [
    { key: 'name', title: 'Агент' },
    { key: 'first', title: 'Первый визит' },
    { key: 'last', title: 'Последний визит' },
    { key: 'fact', title: 'Визитов', kind: 'number', total: true },
    { key: 'minutes', title: 'В точках, мин', kind: 'number', total: true },
    { key: 'avg', title: 'Средний визит, мин', kind: 'number' },
  ]),
  '/reports/prices': report('Отчёт по ценам', () => db.products.map((p) => ({ id: p.id, name: p.name, category: p.category, cost: p.cost, price: p.price, wholesale: Math.round(p.price * 0.95), margin: Math.round(((p.price - p.cost) / p.cost) * 100) })), [
    { key: 'name', title: 'Товар' },
    { key: 'category', title: 'Категория' },
    { key: 'cost', title: 'Закупочная', kind: 'money' },
    { key: 'price', title: 'Продажа', kind: 'money' },
    { key: 'wholesale', title: 'Оптовая', kind: 'money' },
    { key: 'margin', title: 'Наценка', kind: 'percent' },
  ], { filters: [{ key: 'category', label: 'Категория' }] }),
  '/reports/tara': report('Отчёт по таре', () => db.tara.map((t) => { const d = db.taraDocs.filter((x) => x.tara === t.name); const given = d.reduce((s, x) => s + x.given, 0); const ret = d.reduce((s, x) => s + x.returned, 0); return { id: t.id, name: t.name, given, ret, left: given - ret }; }), [
    { key: 'name', title: 'Тара' },
    { key: 'given', title: 'Выдано', kind: 'number', total: true },
    { key: 'ret', title: 'Возвращено', kind: 'number', total: true },
    { key: 'left', title: 'У клиентов', kind: 'number', total: true },
  ]),
  '/reports/builder': () => <BuilderPage />,
  '/reports/abc': report('Классификация торговых точек (ABC)', abc, [
    { key: 'name', title: 'Клиент' },
    { key: 'orders', title: 'Заказов', kind: 'number' },
    { key: 'sum', title: 'Сумма', kind: 'money', total: true },
    { key: 'share', title: 'Доля', kind: 'percent' },
    { key: 'cls', title: 'Класс', render: (r) => <span className={`badge ${r.cls === 'A' ? 'green' : r.cls === 'B' ? 'amber' : 'gray'}`}>{r.cls}</span> },
  ], { filters: [{ key: 'cls', label: 'Класс' }] }),
  '/reports/expeditor-visits': report('Визиты экспедиторов', () => db.expeditors.map((e, i) => { const o = db.orders.filter((x) => x.expeditor === e.name); return { id: e.id, name: e.name, planned: o.length, delivered: o.filter((x) => x.status === 'Доставлен').length, returned: o.filter((x) => x.status === 'Возврат').length, late: i % 3 }; }), [
    { key: 'name', title: 'Экспедитор' },
    { key: 'planned', title: 'Заказов', kind: 'number', total: true },
    { key: 'delivered', title: 'Доставлено', kind: 'number', total: true },
    { key: 'returned', title: 'Возврат', kind: 'number', total: true },
    { key: 'late', title: 'С опозданием', kind: 'number', total: true },
  ]),
  '/reports/u-returns': report('Универсальный: возвраты', () => byOrders('territory', (o) => o.kind === 'Возврат с полки' || o.status === 'Возврат'), aggCols('Территория')),
  '/reports/u-bonuses': report('Универсальный: бонусы', () => byOrders('agent').map((r, i) => ({ ...r, bonusQty: 5 + (i % 9) * 3, bonusSum: (5 + (i % 9) * 3) * 21000 })), [
    { key: 'name', title: 'Агент' },
    { key: 'orders', title: 'Заказов', kind: 'number', total: true },
    { key: 'bonusQty', title: 'Бонус, шт', kind: 'number', total: true },
    { key: 'bonusSum', title: 'Бонус, сум', kind: 'money', total: true },
  ]),
  '/reports/u-visits': report('Универсальный: посещения', () => db.territories.map((t) => { const v = db.visits.filter((x) => x.territory === t.name); return { id: t.id, name: t.name, visits: v.length, orders: v.filter((x) => x.result === 'Заказ').length, inZone: v.filter((x) => x.inZone === 'Да').length }; }), [
    { key: 'name', title: 'Территория' },
    { key: 'visits', title: 'Визитов', kind: 'number', total: true },
    { key: 'orders', title: 'С заказом', kind: 'number', total: true },
    { key: 'inZone', title: 'В геозоне', kind: 'number', total: true },
  ]),
  '/reports/u-sales': report('Универсальный: продажи и скидки', () => byOrders('direction').map((r) => ({ ...r, discount: Math.round(r.sum * 0.02) })), [
    { key: 'name', title: 'Направление' },
    { key: 'orders', title: 'Заказов', kind: 'number', total: true },
    { key: 'sum', title: 'Продажи', kind: 'money', total: true },
    { key: 'discount', title: 'Скидки', kind: 'money', total: true },
  ]),
  '/reports/discounts': () => (
    <ListPage
      def={{
        title: 'Детальный отчёт по скидкам',
        rows: () => {
          const ids = new Map(db.orders.map((o) => [o.id, o]));
          return db.orderLines.filter((l) => l.discount > 0).map((l) => { const o = ids.get(l.orderId)!; return { id: l.id, date: o.orderedAt, code: o.code, client: o.client, agent: o.agent, product: l.product, discount: l.discount, sum: l.sum, amount: Math.round((l.sum / (1 - l.discount / 100)) * (l.discount / 100)) }; });
        },
        columns: [
          { key: 'date', title: 'Дата', kind: 'date' },
          { key: 'code', title: 'Заказ' },
          { key: 'client', title: 'Клиент' },
          { key: 'agent', title: 'Агент' },
          { key: 'product', title: 'Товар' },
          { key: 'discount', title: 'Скидка', kind: 'percent' },
          { key: 'amount', title: 'Сумма скидки', kind: 'money', total: true },
          { key: 'sum', title: 'Сумма строки', kind: 'money', total: true },
        ],
        filters: [{ key: 'agent', label: 'Агент' }],
        dateField: 'date',
      }}
    />
  ),
  '/reports/rfm': report('RFM-анализ', rfm, [
    { key: 'name', title: 'Клиент' },
    { key: 'R', title: 'R (давность)', kind: 'number' },
    { key: 'F', title: 'F (частота)', kind: 'number' },
    { key: 'M', title: 'M (деньги)', kind: 'number' },
    { key: 'rfm', title: 'RFM' },
    { key: 'seg', title: 'Сегмент' },
    { key: 'sum', title: 'Сумма', kind: 'money', total: true },
  ], { filters: [{ key: 'seg', label: 'Сегмент' }] }),
  '/reports/vansellers': report('Контроль ван-селлеров', () => db.agents.filter((a) => a.kind === 'Van-selling').map((a, i) => ({ id: a.id, name: a.name, loaded: 400 + i * 50, sold: 310 + i * 40, returned: 20, left: 70 + i * 10, cash: 12_000_000 + i * 2_000_000, handed: 10_000_000 + i * 2_000_000 })), [
    { key: 'name', title: 'Ван-селлер' },
    { key: 'loaded', title: 'Загружено, шт', kind: 'number', total: true },
    { key: 'sold', title: 'Продано', kind: 'number', total: true },
    { key: 'returned', title: 'Возвращено', kind: 'number', total: true },
    { key: 'left', title: 'В машине', kind: 'number', total: true },
    { key: 'cash', title: 'Собрано денег', kind: 'money', total: true },
    { key: 'handed', title: 'Сдано в кассу', kind: 'money', total: true },
  ]),
  '/reports/expeditor-debts': report('Долги по экспедиторам', () => db.expeditors.map((e) => { const cs = db.clients.filter((c) => c.expeditor === e.name); return { id: e.id, name: e.name, clients: cs.length, debt: cs.reduce((s, c) => s + c.debt, 0), onHands: db.employeeBalances.find((b) => b.name === e.name)?.unconfirmed ?? 0 }; }), [
    { key: 'name', title: 'Экспедитор' },
    { key: 'clients', title: 'Клиентов', kind: 'number' },
    { key: 'debt', title: 'Долг клиентов', kind: 'money', total: true },
    { key: 'onHands', title: 'Деньги на руках', kind: 'money', total: true },
  ]),
  '/reports/compare': report('Сравнительный анализ продаж', () => byOrders('agent').map((r, i) => { const prev = Math.round(r.sum * (0.7 + (i % 6) / 10)); return { ...r, prev, diff: r.sum - prev, pct: prev ? Math.round(((r.sum - prev) / prev) * 100) : 0 }; }), [
    { key: 'name', title: 'Агент' },
    { key: 'prev', title: 'Прошлый период', kind: 'money', total: true },
    { key: 'sum', title: 'Текущий период', kind: 'money', total: true },
    { key: 'diff', title: 'Разница', kind: 'money', total: true },
    { key: 'pct', title: 'Изменение', kind: 'percent' },
  ]),
};

// ---------- серверный режим: отчёты из сводной выборки продаж ----------
const marginCols: Column[] = [
  { key: 'discount', title: 'Скидка', kind: 'money', total: true, hidden: true },
  { key: 'cost', title: 'Себестоимость', kind: 'money', total: true, hidden: true },
  { key: 'margin', title: 'Маржа', kind: 'money', total: true, hidden: true },
  { key: 'marginPct', title: 'Маржа %', kind: 'percent', hidden: true },
];
const sr =
  (title: string, load: (from: string, to: string) => Promise<Row[]>, columns: Column[], extra: Partial<ListDef> = {}): (() => ReactNode) =>
  () => <ServerReport period load={load} def={{ title, columns, sub: 'По дате отгрузки; возвраты с полки уменьшают продажи', ...extra }} />;
const sales = (dims: Dim[], more: Partial<Parameters<typeof loadSales>[0]> = {}) => (from: string, to: string) => loadSales({ dims, from, to, ...more });
const abs = (rows: Row[]) => rows.map((r) => ({ ...r, sum: Math.abs(r.sum), qty: Math.abs(r.qty), avg: Math.abs(r.avg) }));
const daysAgo = (at?: string) => (at ? (Date.now() - new Date(at).getTime()) / 864e5 : 9999);

function ServerBuilder() {
  const toast = useToast();
  const qc = useQueryClient();
  const dimList = Object.keys(DIM_TITLE) as Dim[];
  const [dims, setDims] = useState<Dim[]>(['agent']);
  const [metrics, setMetrics] = useState(['Сумма', 'Заказов']);
  const [from, setFrom] = useState(new Date().toLocaleDateString('sv-SE').slice(0, 8) + '01');
  const [to, setTo] = useState(new Date().toLocaleDateString('sv-SE'));
  const [saving, setSaving] = useState(false);
  const q = useQuery({ queryKey: ['builder', dims, from, to], queryFn: () => loadSales({ dims, from, to }), enabled: dims.length > 0 });
  const tpl = useQuery({ queryKey: ['report-templates'], queryFn: templatesApi.list });
  const rows = q.data ?? [];
  const mcols: Record<string, Column> = {
    Сумма: { key: 'sum', title: 'Сумма', kind: 'money', total: true },
    Заказов: { key: 'orders', title: 'Заказов', kind: 'number', total: true },
    АКБ: { key: 'akb', title: 'АКБ', kind: 'number' },
    Количество: { key: 'qty', title: 'Кол-во', kind: 'number', total: true },
    'Средний чек': { key: 'avg', title: 'Средний чек', kind: 'money' },
    Скидка: { key: 'discount', title: 'Скидка', kind: 'money', total: true },
    Бонус: { key: 'bonusQty', title: 'Бонус, шт', kind: 'number', total: true },
    Себестоимость: { key: 'cost', title: 'Себестоимость', kind: 'money', total: true },
    Маржа: { key: 'margin', title: 'Маржа', kind: 'money', total: true },
  };
  const dimCols: Column[] = dims.map((d) => ({ key: `k_${d}`, title: DIM_TITLE[d] }));
  return (
    <div className="page">
      <PageHeader title="Конструктор отчётов" sub="До трёх группировок и любые показатели. Шаблон сохраняется на сервере и доступен всем.">
        {(tpl.data?.length ?? 0) > 0 && (
          <Dropdown
            label={`Шаблоны (${tpl.data!.length})`}
            items={tpl.data!.map((t) => ({ label: t.name, onClick: () => (setDims(t.config.dims ?? ['agent']), setMetrics(t.config.metrics ?? ['Сумма'])) }))}
          />
        )}
        <button className="btn" onClick={() => downloadCsv(`Отчёт: ${dims.map((d) => DIM_TITLE[d]).join(', ')}`, [...dims.map((d) => DIM_TITLE[d]), ...metrics], rows.map((r) => [...dims.map((d) => r[`k_${d}`]), ...metrics.map((m) => r[mcols[m].key])]))}>
          Экспорт в Excel
        </button>
        <button className="btn" onClick={() => setSaving(true)}>
          Сохранить шаблон
        </button>
      </PageHeader>
      {saving && (
        <FormModal
          def={{ title: 'Сохранить шаблон отчёта', fields: [{ key: 'name', label: 'Название шаблона', required: true }] }}
          initial={{ name: `${dims.map((d) => DIM_TITLE[d]).join(' / ')}: ${metrics.join(', ')}` }}
          onClose={() => setSaving(false)}
          onSave={async (v) => {
            try {
              await templatesApi.save(v.name, { dims, metrics });
              qc.invalidateQueries({ queryKey: ['report-templates'] });
              setSaving(false);
              toast('Шаблон сохранён');
            } catch (e) {
              toast(errorText(e));
            }
          }}
        />
      )}
      <div className="card">
        <div className="filters">
          <div className="field">
            Группировки (до 3)
            <MultiSelect label="Группировка" options={dimList.map((d) => DIM_TITLE[d])} value={dims.map((d) => DIM_TITLE[d])} onChange={(v) => setDims(dimList.filter((d) => v.includes(DIM_TITLE[d])).slice(0, 3))} />
          </div>
          <div className="field">
            Показатели
            <MultiSelect label="Показатели" options={Object.keys(mcols)} value={metrics} onChange={setMetrics} />
          </div>
          <label className="field">
            С
            <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="field">
            По
            <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          {q.isFetching && <span className="small muted">Загрузка…</span>}
          {q.error && <span className="small danger">{errorText(q.error)}</span>}
        </div>
      </div>
      {dims.length === 1 && (
        <div className="card card-pad" style={{ height: 300 }}>
          <ResponsiveContainer>
            <BarChart data={rows.slice(0, 15)}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="name" tick={{ fontSize: 11 }} interval={0} angle={-20} height={60} textAnchor="end" />
              <YAxis tickFormatter={(v) => `${Math.round(v / 1e6)} млн`} tick={{ fontSize: 11 }} width={60} />
              <Tooltip formatter={(v: number) => money(v)} />
              <Bar dataKey="sum" name="Сумма" fill="#3b4fd9" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      <div className="card">
        <DataTable columns={[...dimCols, ...metrics.map((m) => mcols[m])]} rows={rows} />
      </div>
    </div>
  );
}

function ServerExportPage() {
  const toast = useToast();
  const [from, setFrom] = useState(new Date(Date.now() - 30 * 864e5).toLocaleDateString('sv-SE'));
  const [to, setTo] = useState(new Date().toLocaleDateString('sv-SE'));
  const [busy, setBusy] = useState('');
  const inP = (d: unknown) => {
    const x = String(d ?? '').slice(0, 10);
    return x >= from && x <= to;
  };
  const SETS: Record<string, () => Promise<[string[], unknown[][]]>> = {
    'Заказы (шапка)': async () => [
      ['Номер', 'Дата', 'Тип', 'Статус', 'Клиент', 'Агент', 'Экспедитор', 'Склад', 'Направление', 'Тип цены', 'Оплата', 'Кол-во', 'Сумма', 'Остаток долга'],
      db.orders.filter((o) => inP(o.orderedAt)).map((o) => [o.code, String(o.orderedAt).slice(0, 16), o.kind, o.status, o.client, o.agent, o.expeditor, o.warehouse, o.direction, o.priceType, o.paymentMethod, o.qty, o.total, o.debtLeft]),
    ],
    'Заказы (строки товаров)': async () => [
      ['Заказ', 'Дата', 'Тип', 'Статус', 'Клиент', 'Агент', 'Код товара', 'Товар', 'Штуки', 'Цена', 'Скидка %', 'Сумма', 'Бонус'],
      (await loadOrderLines(from, to)).map((l) => [l.code, String(l.date).slice(0, 16), l.kind, l.status, l.client, l.agent, l.productCode, l.product, l.qty, l.price, l.discount, l.sum, l.bonus ? 'Да' : '']),
    ],
    Оплаты: async () => [['Оплата', 'Дата', 'Клиент', 'Заказ', 'Способ', 'Направление', 'Сумма', 'Принял', 'Касса', 'Статус'], db.payments.filter((p) => inP(p.date)).map((p) => [p.code, String(p.date).slice(0, 16), p.client, p.order, p.method, p.direction, p.amount, p.collector, p.cashbox, p.status])],
    Клиенты: async () => [['Код', 'Клиент', 'Телефон', 'Адрес', 'Территория', 'Категория', 'Агент', 'День', 'Баланс', 'Лимит'], db.clients.map((c) => [c.code, c.name, c.phone, c.address, c.territory, c.category, c.agent, c.day, c.balance, c.creditLimit])],
    Остатки: async () => [['Склад', 'Товар', 'Остаток', 'Резерв', 'Доступно'], db.stock.map((s) => [s.warehouse, s.product, s.qty, s.reserved, s.available])],
    Расходы: async () => [['Документ', 'Дата', 'Статья', 'Касса', 'Сумма', 'Комментарий'], db.expenses.filter((e) => inP(e.date)).map((e) => [e.code, String(e.date).slice(0, 10), e.article, e.cashbox, e.amount, e.comment])],
    'Движение товаров': async () => [
      ['Склад', 'Товар', 'На начало', 'Приход', 'Продажи', 'Возвраты', 'Списания', 'Перемещения', 'На конец'],
      (await loadMovements(`${from}T00:00:00`, `${to}T23:59:59`)).map((m) => [m.warehouse, m.product, m.start, m.income, m.sales, m.returns, m.writeoff, m.transfer, m.end]),
    ],
  };
  return (
    <div className="page">
      <PageHeader title="Excel-экспорт" sub="Выгрузка данных за период в CSV (открывается в Excel).">
        <label className="field">
          С
          <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="field">
          По
          <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </PageHeader>
      <div className="grid-2">
        {Object.keys(SETS).map((name) => (
          <div key={name} className="card card-pad row" style={{ justifyContent: 'space-between' }}>
            <strong>{name}</strong>
            <button
              className="btn"
              disabled={!!busy}
              onClick={async () => {
                setBusy(name);
                try {
                  const [h, rows] = await SETS[name]();
                  downloadCsv(`${name} ${from}—${to}`, h, rows);
                  toast(`${name}: строк ${rows.length}`);
                } catch (e) {
                  toast(errorText(e));
                } finally {
                  setBusy('');
                }
              }}
            >
              {busy === name ? 'Готовится…' : 'Скачать'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

const serverPages: Record<string, () => ReactNode> = {
  '/reports/agents': sr('Заказы по агентам', sales(['agent']), [...aggCols('Агент'), ...marginCols], { filters: [{ key: 'name', label: 'Агент' }] }),
  '/reports/clients': sr('Продажи по клиентам', sales(['client']), [...aggCols('Клиент'), ...marginCols]),
  '/reports/products': sr(
    'Продажи по товарам (SKU)',
    async (from, to) =>
      (await loadSales({ dims: ['product'], from, to })).map((r) => {
        const p = db.products.find((x) => x.id === r.keyId);
        return { ...r, category: p?.category ?? '', brand: p?.brand ?? '', blocks: Math.trunc(r.qty / (Number(p?.inBlock) || 1)) };
      }),
    [
      { key: 'name', title: 'Товар' },
      { key: 'category', title: 'Категория' },
      { key: 'brand', title: 'Бренд' },
      { key: 'orders', title: 'Заказов', kind: 'number', total: true },
      { key: 'blocks', title: 'Блоков', kind: 'number', total: true },
      { key: 'qty', title: 'Штук', kind: 'number', total: true },
      { key: 'bonusQty', title: 'Бонус, шт', kind: 'number', total: true, hidden: true },
      { key: 'sum', title: 'Сумма', kind: 'money', total: true },
      ...marginCols,
    ],
    { filters: [{ key: 'category', label: 'Категория' }, { key: 'brand', label: 'Бренд' }] },
  ),
  '/reports/order-count': sr(
    'Отчёт по количеству заказов',
    sales(['status'], { basis: 'ordered', status: ['pending_approval', 'new', 'shipped', 'delivered', 'returned', 'cancelled', 'rejected'], kind: ['sale'] }),
    [{ key: 'name', title: 'Статус', kind: 'status' }, { key: 'orders', title: 'Заказов', kind: 'number', total: true }, { key: 'sum', title: 'Сумма', kind: 'money', total: true }],
    { sub: 'Заказы-продажи по дате заявки' },
  ),
  '/reports/expeditors': sr('Отгрузки по экспедиторам', sales(['expeditor']), aggCols('Экспедитор')),
  '/reports/shelf-returns': sr('Возвраты с полки', async (f, t) => abs(await loadSales({ dims: ['agent'], from: f, to: t, kind: ['shelf_return'] })), aggCols('Агент')),
  '/reports/expeditor-returns': sr('Возвраты экспедиторов', sales(['expeditor'], { status: ['returned'], kind: ['sale'] }), aggCols('Экспедитор'), { sub: 'Полностью возвращённые заказы по дате отгрузки' }),
  '/reports/u-returns': sr('Универсальный: возвраты', async (f, t) => abs(await loadSales({ dims: ['territory'], from: f, to: t, kind: ['shelf_return'] })), aggCols('Территория')),
  '/reports/u-bonuses': sr('Универсальный: бонусы', sales(['agent'], { kind: ['sale'] }), [
    { key: 'name', title: 'Агент' },
    { key: 'orders', title: 'Заказов', kind: 'number', total: true },
    { key: 'bonusQty', title: 'Бонус, шт', kind: 'number', total: true },
    { key: 'sum', title: 'Продажи', kind: 'money', total: true },
  ]),
  '/reports/u-sales': sr('Универсальный: продажи и скидки', sales(['direction'], { kind: ['sale'] }), [
    { key: 'name', title: 'Направление' },
    { key: 'orders', title: 'Заказов', kind: 'number', total: true },
    { key: 'gross', title: 'По прайсу', kind: 'money', total: true },
    { key: 'discount', title: 'Скидки', kind: 'money', total: true },
    { key: 'sum', title: 'Продажи', kind: 'money', total: true },
  ]),
  '/reports/abc': sr(
    'Классификация торговых точек (ABC)',
    async (f, t) => {
      const rows = (await loadSales({ dims: ['client'], from: f, to: t, kind: ['sale'] })).sort((a, b) => b.sum - a.sum);
      const total = rows.reduce((s, r) => s + r.sum, 0) || 1;
      let acc = 0;
      return rows.map((r) => {
        acc += r.sum;
        return { ...r, share: Math.round((r.sum / total) * 1000) / 10, cls: acc / total <= 0.8 ? 'A' : acc / total <= 0.95 ? 'B' : 'C' };
      });
    },
    [
      { key: 'name', title: 'Клиент' },
      { key: 'orders', title: 'Заказов', kind: 'number' },
      { key: 'sum', title: 'Сумма', kind: 'money', total: true },
      { key: 'share', title: 'Доля', kind: 'percent' },
      { key: 'cls', title: 'Класс', render: (r) => <span className={`badge ${r.cls === 'A' ? 'green' : r.cls === 'B' ? 'amber' : 'gray'}`}>{r.cls}</span> },
    ],
    { filters: [{ key: 'cls', label: 'Класс' }], sub: 'A — 80% выручки, B — следующие 15%, C — остальное' },
  ),
  '/reports/rfm': sr(
    'RFM-анализ',
    async (f, t) => {
      const rows = await loadSales({ dims: ['client'], from: f, to: t, kind: ['sale'] });
      const sums = rows.map((r) => r.sum).sort((a, b) => a - b);
      const mScore = (v: number) => 1 + Math.min(4, Math.floor((sums.filter((x) => x < v).length / Math.max(1, sums.length)) * 5));
      return rows.map((r) => {
        const d = daysAgo(r.lastAt);
        const R = d <= 7 ? 5 : d <= 14 ? 4 : d <= 30 ? 3 : d <= 60 ? 2 : 1;
        const F = r.orders >= 10 ? 5 : r.orders >= 6 ? 4 : r.orders >= 3 ? 3 : r.orders >= 2 ? 2 : 1;
        const M = mScore(r.sum);
        const seg = R >= 4 && F >= 4 ? 'Чемпионы' : R >= 3 && F >= 3 ? 'Лояльные' : R <= 2 && F >= 3 ? 'В зоне риска' : R >= 4 ? 'Новые' : 'Спящие';
        return { ...r, R, F, M, rfm: `${R}${F}${M}`, seg };
      });
    },
    [
      { key: 'name', title: 'Клиент' },
      { key: 'R', title: 'R (давность)', kind: 'number' },
      { key: 'F', title: 'F (частота)', kind: 'number' },
      { key: 'M', title: 'M (деньги)', kind: 'number' },
      { key: 'rfm', title: 'RFM' },
      { key: 'seg', title: 'Сегмент' },
      { key: 'sum', title: 'Сумма', kind: 'money', total: true },
    ],
    { filters: [{ key: 'seg', label: 'Сегмент' }], sub: 'R — дней с последней отгрузки, F — число заказов, M — квинтиль суммы' },
  ),
  '/reports/compare': sr(
    'Сравнительный анализ продаж',
    async (f, t) => {
      const a = new Date(f.slice(0, 10));
      const b = new Date(t.slice(0, 10));
      const len = b.getTime() - a.getTime() + 864e5;
      const pf = new Date(a.getTime() - len).toISOString().slice(0, 10);
      const pt = new Date(a.getTime() - 864e5).toISOString().slice(0, 10);
      const [cur, prev] = await Promise.all([loadSales({ dims: ['agent'], from: f, to: t }), loadSales({ dims: ['agent'], from: pf, to: pt })]);
      const byId = new Map<string, Row>();
      for (const r of prev) byId.set(r.id, { ...r, prev: r.sum, sum: 0 });
      for (const r of cur) byId.set(r.id, { ...r, prev: byId.get(r.id)?.prev ?? 0 });
      return [...byId.values()].map((r) => ({ ...r, diff: r.sum - r.prev, pct: r.prev ? Math.round(((r.sum - r.prev) / r.prev) * 100) : 0 }));
    },
    [
      { key: 'name', title: 'Агент' },
      { key: 'prev', title: 'Прошлый период', kind: 'money', total: true },
      { key: 'sum', title: 'Текущий период', kind: 'money', total: true },
      { key: 'diff', title: 'Разница', kind: 'money', total: true },
      { key: 'pct', title: 'Изменение', kind: 'percent' },
    ],
    { sub: 'Текущий период против такого же по длине предыдущего' },
  ),
  '/reports/discounts': sr(
    'Детальный отчёт по скидкам',
    async (f, t) => (await loadOrderLines(f, t)).filter((l) => l.discount > 0 && ['Отгружен', 'Доставлен'].includes(l.status)),
    [
      { key: 'date', title: 'Дата', kind: 'date' },
      { key: 'code', title: 'Заказ' },
      { key: 'client', title: 'Клиент' },
      { key: 'agent', title: 'Агент' },
      { key: 'product', title: 'Товар' },
      { key: 'discount', title: 'Скидка', kind: 'percent' },
      { key: 'amount', title: 'Сумма скидки', kind: 'money', total: true },
      { key: 'sum', title: 'Сумма строки', kind: 'money', total: true },
    ],
    { filters: [{ key: 'agent', label: 'Агент' }], sub: 'Строки отгруженных заказов со скидкой, по дате заявки' },
  ),
  '/reports/builder': () => <ServerBuilder />,
  '/reports/export': () => <ServerExportPage />,
  ...fieldServerPages,
};

export const reportsPages: Record<string, () => ReactNode> = Object.fromEntries(
  Object.entries(mockPages).map(([path, page]) => [path, () => (isServerMode() && serverPages[path] ? serverPages[path]() : page())]),
);
