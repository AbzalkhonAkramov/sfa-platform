import { useState, type ReactNode } from 'react';
import { isServerMode } from '@/api/auth';
import { fieldServerPages } from './field';
import type { Column, Row } from '@/components/types';
import { ImportModal, ListPage } from '@/pages/ListPage';
import { toNumber } from '@/lib/files';
import { PhotoReportDetail } from './details';
import { Kpi, PageHeader, Seg, useToast } from '@/components/ui';
import { db } from '@/mocks/db';
import { options } from '@/api/client';
import { money } from '@/format';

const pctBar = (pct: number) => (
  <div style={{ minWidth: 120 }}>
    <div className="bar">
      <div style={{ width: `${Math.min(100, pct)}%`, background: pct >= 100 ? 'var(--ok)' : pct < 60 ? 'var(--danger)' : undefined }} />
    </div>
    <span className="small">{pct}%</span>
  </div>
);

const planResults = () =>
  db.plans.map((p, i) => {
    const fact = Math.round(p.sum * (0.35 + ((i * 41) % 70) / 100));
    const akbFact = Math.round(p.akb * (0.5 + ((i * 17) % 55) / 100));
    return { ...p, fact, pct: Math.round((fact / p.sum) * 100), akbFact, forecast: Math.round((fact / 13) * 31) };
  });

const MONTHS = ['Ноябрь 2026', 'Декабрь 2026', 'Январь 2027'];
type PlanCell = Record<string, number | ''>;
// месяц → агент(plan.id) → «метрика» или «метрика|категория» → значение
const PLAN_STORE: Record<string, Record<string, PlanCell>> = {};
const planFor = (month: string): Record<string, PlanCell> =>
  PLAN_STORE[month] ?? (month === 'Декабрь 2026' ? Object.fromEntries(db.plans.map((p) => [p.id, { sum: p.sum, qty: p.qty, akb: p.akb, orders: p.orders }])) : {});

function PlansSetupPage() {
  const toast = useToast();
  const [month, setMonth] = useState('Декабрь 2026');
  const [metric, setMetric] = useState('Сумма');
  const [data, setData] = useState<Record<string, PlanCell>>(() => structuredClone(planFor('Декабрь 2026')));
  const [dirty, setDirty] = useState(false);
  const [importing, setImporting] = useState(false);
  const key = metric === 'Сумма' ? 'sum' : metric === 'Количество' ? 'qty' : metric === 'АКБ' ? 'akb' : 'orders';
  const cats = db.productCategories.slice(0, 5);
  const val = (id: string, k: string) => data[id]?.[k] ?? '';
  const set = (id: string, k: string, v: string) => {
    setData((d) => ({ ...d, [id]: { ...d[id], [k]: v === '' ? '' : Number(v) } }));
    setDirty(true);
  };
  const switchMonth = (m: string) => {
    setMonth(m);
    setData(structuredClone(planFor(m)));
    setDirty(false);
  };
  const prev = MONTHS[MONTHS.indexOf(month) - 1];
  return (
    <div className="page">
      <PageHeader title="Установка планов" sub="План на агента по месяцу. Можно задать в разрезе категорий товаров.">
        <Seg items={MONTHS} value={month} onChange={switchMonth} />
        <button className="btn" onClick={() => setImporting(true)}>
          Импорт
        </button>
        <button
          className="btn"
          disabled={!prev}
          title={prev ? `Скопировать планы: ${prev}` : 'Нет предыдущего месяца'}
          onClick={() => {
            setData(structuredClone(planFor(prev)));
            setDirty(true);
            toast(`Скопировано из «${prev}». Проверьте и сохраните.`);
          }}
        >
          Скопировать с прошлого месяца
        </button>
        <button
          className="btn primary"
          disabled={!dirty}
          onClick={() => {
            PLAN_STORE[month] = structuredClone(data);
            if (month === 'Декабрь 2026') db.plans.forEach((p) => Object.assign(p, Object.fromEntries(Object.entries(data[p.id] ?? {}).filter(([k, v]) => !k.includes('|') && v !== ''))));
            setDirty(false);
            toast(`Планы на ${month.toLowerCase()} сохранены`);
          }}
        >
          Сохранить
        </button>
      </PageHeader>
      {dirty && <div className="alert info">Есть несохранённые изменения.</div>}
      <div className="card">
        <div className="toolbar">
          <Seg items={['Сумма', 'Количество', 'АКБ', 'Заказы']} value={metric} onChange={setMetric} />
        </div>
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Агент</th>
                <th className="r">Итого</th>
                {cats.map((c) => (
                  <th key={c.id} className="r">
                    {c.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {db.plans.map((p) => (
                <tr key={p.id}>
                  <td>{p.agent}</td>
                  <td className="r">
                    <input className="input" type="number" min={0} style={{ width: 140, height: 30, textAlign: 'right' }} value={val(p.id, key)} onChange={(e) => set(p.id, key, e.target.value)} aria-label={`${p.agent}: итого`} />
                  </td>
                  {cats.map((c) => (
                    <td key={c.id} className="r">
                      <input className="input" type="number" min={0} style={{ width: 110, height: 30, textAlign: 'right' }} value={val(p.id, `${key}|${c.name}`)} onChange={(e) => set(p.id, `${key}|${c.name}`, e.target.value)} aria-label={`${p.agent}: ${c.name}`} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {importing && (
        <ImportModal
          title={`Планы (${metric.toLowerCase()}), ${month}`}
          onClose={() => setImporting(false)}
          spec={{
            headers: ['Агент', 'Итого', ...cats.map((c) => c.name)],
            apply: (row, dry) => {
              const p = db.plans.find((x) => x.agent === row['Агент']);
              if (!p) return `Агент «${row['Агент']}» не найден`;
              const nums = ['Итого', ...cats.map((c) => c.name)].map((h) => [h, row[h] === '' ? '' : toNumber(row[h])] as const);
              if (nums.some(([, v]) => v !== '' && isNaN(v as number))) return 'Значения должны быть числами';
              if (!dry) {
                nums.forEach(([h, v]) => set(p.id, h === 'Итого' ? key : `${key}|${h}`, String(v)));
              }
              return null;
            },
          }}
        />
      )}
    </div>
  );
}

const auditCols: Column[] = [
  { key: 'date', title: 'Дата', kind: 'date' },
  { key: 'client', title: 'Клиент' },
  { key: 'agent', title: 'Агент' },
  { key: 'territory', title: 'Территория' },
];

const facingRows = () =>
  db.brands.map((b, i) => ({ id: b.id, brand: b.name, own: i < 3 ? 'Наш' : 'Конкурент', facings: 120 + i * 33, share: [28, 21, 14, 22, 15][i] ?? 10, change: [2, -1, 3, -2, 0][i] ?? 0 }));
const skuRows = () =>
  db.products.slice(0, 30).map((p, i) => ({ id: p.id, product: p.name, brand: p.brand, mml: p.mml ? 'Да' : '—', checked: 24, present: 8 + ((i * 7) % 17), pct: Math.round(((8 + ((i * 7) % 17)) / 24) * 100) }));
const priceRows = () =>
  db.products.slice(0, 25).map((p, i) => ({ id: p.id, product: p.name, ourPrice: p.price, shelfMin: Math.round(p.price * 1.05), shelfAvg: Math.round(p.price * (1.12 + (i % 5) / 100)), shelfMax: Math.round(p.price * 1.3), competitor: Math.round(p.price * (0.95 + (i % 7) / 50)) }));

function AuditDailyPage() {
  const audits = db.audits;
  return (
    <ListPage
      def={{
        title: 'Дневной отчёт аудита',
        note: (
          <div className="grid-kpi">
            <Kpi label="Проверено точек" value={audits.length} />
            <Kpi label="Среднее присутствие SKU" value="71%" progress={71} />
            <Kpi label="Доля полки (наши бренды)" value="63%" progress={63} />
            <Kpi label="Фото" value={audits.reduce((s, a) => s + a.photos, 0)} />
          </div>
        ),
        collection: 'audits',
        dateField: 'date',
        columns: [...auditCols, { key: 'sku', title: 'SKU' }, { key: 'facing', title: 'Facing' }, { key: 'poll', title: 'Опрос' }, { key: 'photos', title: 'Фото', kind: 'number', total: true }],
        filters: [{ key: 'agent', label: 'Агент' }, { key: 'territory', label: 'Территория' }],
      }}
    />
  );
}

const mockAuditPages: Record<string, () => ReactNode> = {
  '/plans/results': () => (
    <ListPage
      def={{
        title: 'Результаты планов',
        sub: 'Декабрь 2026 · прогноз = факт / прошедшие дни × дней в месяце',
        rows: planResults,
        kpis: (rows) => {
          const plan = rows.reduce((s, r) => s + r.sum, 0);
          const fact = rows.reduce((s, r) => s + r.fact, 0);
          return [
            { label: 'План', value: money(plan) },
            { label: 'Факт', value: money(fact) },
            { label: 'Выполнение', value: `${Math.round((fact / plan) * 100)}%` },
            { label: 'Прогноз', value: money(rows.reduce((s, r) => s + r.forecast, 0)) },
          ];
        },
        columns: [
          { key: 'agent', title: 'Агент' },
          { key: 'sum', title: 'План, сум', kind: 'money', total: true },
          { key: 'fact', title: 'Факт, сум', kind: 'money', total: true },
          { key: 'pct', title: 'Выполнение', render: (r: Row) => pctBar(r.pct) },
          { key: 'forecast', title: 'Прогноз', kind: 'money', total: true },
          { key: 'akb', title: 'План АКБ', kind: 'number' },
          { key: 'akbFact', title: 'Факт АКБ', kind: 'number' },
        ],
        filters: [{ key: 'agent', label: 'Агент' }],
      }}
    />
  ),
  '/plans/outlets': () => (
    <ListPage
      def={{
        title: 'Outlet targeting',
        sub: 'Целевые продажи по торговым точкам',
        rows: () => db.outletTargets.map((o) => ({ ...o, pct: Math.round((o.fact / o.target) * 100) })),
        columns: [
          { key: 'client', title: 'Клиент' },
          { key: 'agent', title: 'Агент' },
          { key: 'territory', title: 'Территория' },
          { key: 'target', title: 'Цель', kind: 'money', total: true },
          { key: 'fact', title: 'Факт', kind: 'money', total: true },
          { key: 'pct', title: 'Выполнение', render: (r: Row) => pctBar(r.pct) },
        ],
        filters: [{ key: 'agent', label: 'Агент' }, { key: 'territory', label: 'Территория' }],
        importExcel: true,
      }}
    />
  ),
  '/plans': () => <PlansSetupPage />,
  '/plans/products': () => (
    <ListPage
      def={{
        title: 'План по товарам',
        rows: () => db.productPlans.map((p) => ({ ...p, pct: Math.round((p.fact / p.target) * 100) })),
        columns: [
          { key: 'product', title: 'Товар' },
          { key: 'category', title: 'Категория' },
          { key: 'month', title: 'Месяц' },
          { key: 'target', title: 'План, шт', kind: 'number', total: true },
          { key: 'fact', title: 'Факт, шт', kind: 'number', total: true },
          { key: 'pct', title: 'Выполнение', render: (r: Row) => pctBar(r.pct) },
        ],
        filters: [{ key: 'category', label: 'Категория' }],
        importExcel: true,
      }}
    />
  ),
  '/audit/daily': () => <AuditDailyPage />,
  '/audit/audits': () => (
    <ListPage
      def={{
        title: 'Проверки',
        collection: 'audits',
        dateField: 'date',
        columns: [...auditCols, { key: 'sku', title: 'Присутствие SKU' }, { key: 'facing', title: 'Доля полки' }, { key: 'photos', title: 'Фото', kind: 'number' }],
        filters: [{ key: 'agent', label: 'Агент' }, { key: 'territory', label: 'Территория' }],
      }}
    />
  ),
  '/audit/facing': () => (
    <ListPage
      def={{
        title: 'Доля полки (facing)',
        rows: facingRows,
        columns: [
          { key: 'brand', title: 'Бренд' },
          { key: 'own', title: 'Наш / конкурент' },
          { key: 'facings', title: 'Фейсингов', kind: 'number', total: true },
          { key: 'share', title: 'Доля', render: (r: Row) => pctBar(r.share) },
          { key: 'change', title: 'Изм. к прошлому периоду, п.п.', kind: 'number' },
        ],
        dateField: 'none',
      }}
    />
  ),
  '/audit/sku': () => (
    <ListPage
      def={{
        title: 'Присутствие SKU',
        rows: skuRows,
        columns: [
          { key: 'product', title: 'Товар' },
          { key: 'brand', title: 'Бренд' },
          { key: 'mml', title: 'ММЛ' },
          { key: 'checked', title: 'Проверено точек', kind: 'number' },
          { key: 'present', title: 'Есть на полке', kind: 'number' },
          { key: 'pct', title: 'Дистрибуция', render: (r: Row) => pctBar(r.pct) },
        ],
        filters: [{ key: 'brand', label: 'Бренд' }, { key: 'mml', label: 'ММЛ' }],
        dateField: 'none',
      }}
    />
  ),
  '/audit/prices': () => (
    <ListPage
      def={{
        title: 'Анализ цен на полке',
        rows: priceRows,
        columns: [
          { key: 'product', title: 'Товар' },
          { key: 'ourPrice', title: 'Наша цена продажи', kind: 'money' },
          { key: 'shelfMin', title: 'Полка мин.', kind: 'money' },
          { key: 'shelfAvg', title: 'Полка сред.', kind: 'money' },
          { key: 'shelfMax', title: 'Полка макс.', kind: 'money' },
          { key: 'competitor', title: 'Конкурент сред.', kind: 'money' },
        ],
        dateField: 'none',
      }}
    />
  ),
  '/audit/merch': () => (
    <ListPage
      def={{
        title: 'Мерчандайзинг',
        sub: 'Соответствие стандарту выкладки по фото',
        collection: 'photoReports',
        dateField: 'date',
        columns: [
          { key: 'date', title: 'Дата', kind: 'date' },
          { key: 'client', title: 'Клиент' },
          { key: 'agent', title: 'Агент' },
          { key: 'category', title: 'Категория фото' },
          { key: 'photos', title: 'Фото', kind: 'number' },
          { key: 'rating', title: 'Оценка' },
        ],
        filters: [{ key: 'agent', label: 'Агент' }, { key: 'category', label: 'Категория фото' }],
        detail: (r, close) => <PhotoReportDetail r={r} onClose={close} />,
      }}
    />
  ),
  '/audit/polls': () => (
    <ListPage
      def={{
        title: 'Опросы',
        collection: 'polls',
        columns: [
          { key: 'name', title: 'Опрос' },
          { key: 'from', title: 'С', kind: 'date' },
          { key: 'to', title: 'По', kind: 'date' },
          { key: 'questions', title: 'Вопросов', kind: 'number' },
          { key: 'answers', title: 'Ответов', kind: 'number' },
        ],
        create: {
          title: 'Опрос',
          wide: true,
          fields: [
            { key: 'name', label: 'Название', required: true, span: 2 },
            { key: 'from', label: 'С', type: 'date', required: true },
            { key: 'to', label: 'По', type: 'date', required: true },
            { key: 'agents', label: 'Агенты', type: 'multi', options: () => options('agents') },
            { key: 'categories', label: 'Категории клиентов', type: 'multi', options: () => options('clientCategories') },
            { key: 'q', label: 'Вопросы (по одному в строке; варианты через «;»)', type: 'textarea', span: 'all' },
            { key: 'active', label: 'Активный', type: 'checkbox', default: true },
          ],
        },
        editable: true,
        activeToggle: true,
      }}
    />
  ),
  '/audit/storecheck': () => (
    <ListPage
      def={{
        title: 'Сторчек',
        sub: 'Матрица: точка × бренд — присутствие на полке',
        rows: () =>
          db.audits.map((a, i) => ({ id: a.id, client: a.client, agent: a.agent, date: a.date, ...Object.fromEntries(db.brands.map((b, j) => [b.id, (i + j) % 3 ? 'Да' : 'Нет'])) })),
        columns: [{ key: 'date', title: 'Дата', kind: 'date' }, { key: 'client', title: 'Клиент' }, { key: 'agent', title: 'Агент' }, ...db.brands.map((b) => ({ key: b.id, title: b.name, kind: 'status' as const }))],
        filters: [{ key: 'agent', label: 'Агент' }],
        dateField: 'date',
      }}
    />
  ),
  '/audit/photo-rating': () => (
    <ListPage
      def={{
        title: 'Рейтинг фотоотчётов',
        rows: () =>
          db.agents.slice(0, 15).map((a) => {
            const r = db.photoReports.filter((p) => p.agent === a.name);
            const rated = r.filter((p) => p.rating !== '—');
            return { id: a.id, agent: a.name, reports: r.length, photos: r.reduce((s, p) => s + p.photos, 0), avg: rated.length ? (rated.reduce((s, p) => s + Number(p.rating), 0) / rated.length).toFixed(1) : '—' };
          }),
        columns: [
          { key: 'agent', title: 'Агент' },
          { key: 'reports', title: 'Отчётов', kind: 'number', total: true },
          { key: 'photos', title: 'Фото', kind: 'number', total: true },
          { key: 'avg', title: 'Средняя оценка' },
        ],
        dateField: 'none',
      }}
    />
  ),
  '/audit/settings': () => (
    <ListPage
      def={{
        title: 'Настройки аудита',
        sub: 'Бренды для аудита полки (наши и конкуренты) и порядок отображения в приложении',
        collection: 'auditBrands',
        columns: [
          { key: 'sort', title: '№', kind: 'number' },
          { key: 'name', title: 'Бренд' },
          { key: 'active', title: 'Активный', kind: 'bool' },
        ],
        create: {
          title: 'Бренд для аудита',
          fields: [
            { key: 'name', label: 'Бренд', required: true },
            { key: 'competitor', label: 'Конкурент', type: 'checkbox' },
            { key: 'sort', label: 'Порядок', type: 'number' },
            { key: 'active', label: 'Активный', type: 'checkbox', default: true },
          ],
        },
        editable: true,
        activeToggle: true,
      }}
    />
  ),
};

export const plansAuditPages: Record<string, () => ReactNode> = Object.fromEntries(
  Object.entries(mockAuditPages).map(([path, page]) => [path, () => (isServerMode() && fieldServerPages[path] ? fieldServerPages[path]() : page())]),
);
