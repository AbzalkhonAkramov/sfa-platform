// Серверные страницы раздела «Планы»: установка плана, выполнение (по месяцам / по дням), Outlet, план по товарам.
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Minus, Pencil, Plus } from 'lucide-react';
import { Modal, MultiSelect, PageHeader, Seg, Tabs, useToast } from '@/components/ui';
import { ImportModal } from '@/pages/ListPage';
import { useAuth } from '@/api/auth';
import { errorText } from '@/api/http';
import { db, type Row } from '@/mocks/db';
import { downloadCsv, money } from '@/format';
import { toNumber } from '@/lib/files';
import {
  METRICS,
  MONTHS,
  WEEK,
  agentName,
  categoryName,
  plansApi,
  type Basis,
  type Metric,
  type Metrics,
  type PlanFilter,
  type ResultRow,
  type TargetRow,
} from '@/api/plans';

const METRIC_TITLE: Record<Metric, string> = { sum: 'Сумма', qty: 'Количество', volume: 'Объем', akb: 'АКБ', orders: 'Кол-во заказов' };
const fmt = (v: number | null | undefined, digits = 0) =>
  v === null || v === undefined ? '' : new Intl.NumberFormat('ru-RU', { maximumFractionDigits: digits }).format(v);
const pctText = (p: number | null | undefined) => (p === null || p === undefined ? '—' : `${Math.round(p)}%`);
const pctColor = (p: number | null | undefined) =>
  p === null || p === undefined ? 'transparent' : p >= 100 ? '#12b76a' : p >= 70 ? '#0ba5ec' : p >= 40 ? '#f79009' : '#f04438';

// ---------- общие фильтры ----------
function now() {
  const d = new Date();
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

function usePlanFilter(): [PlanFilter, (p: Partial<PlanFilter>) => void] {
  const [f, setF] = useState<PlanFilter>({ ...now(), basis: 'shipped', shelfReturns: false, categoryIds: [] });
  return [f, (p) => setF((x) => ({ ...x, ...p }))];
}

const supervisors = () => ((db.supervisors ?? []) as Row[]).filter((s) => s.active !== false);
const categories = () => (db.productCategories ?? []) as Row[];

function MonthPicker({ f, set }: { f: PlanFilter; set: (p: Partial<PlanFilter>) => void }) {
  const y = now().year;
  return (
    <>
      <select className="input" style={{ width: 96 }} value={f.year} onChange={(e) => set({ year: Number(e.target.value) })} aria-label="Год">
        {[y - 2, y - 1, y, y + 1].map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
      <select className="input" style={{ width: 130 }} value={f.month} onChange={(e) => set({ month: Number(e.target.value) })} aria-label="Месяц">
        {MONTHS.map((m, i) => (
          <option key={m} value={i + 1}>
            {m}
          </option>
        ))}
      </select>
    </>
  );
}

function FilterBar({ f, set, category = true, supervisor = true, basis = true }: { f: PlanFilter; set: (p: Partial<PlanFilter>) => void; category?: boolean; supervisor?: boolean; basis?: boolean }) {
  const cats = categories();
  const sups = supervisors();
  return (
    <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
      <label className="check">
        <input type="checkbox" checked={f.shelfReturns} onChange={(e) => set({ shelfReturns: e.target.checked })} /> Учитывать возврат с полки
      </label>
      {category && (
        <MultiSelect
          label="Категория товара"
          options={cats.map((c) => c.name)}
          value={cats.filter((c) => f.categoryIds?.includes(c.id)).map((c) => c.name)}
          onChange={(v) => set({ categoryIds: cats.filter((c) => v.includes(c.name)).map((c) => c.id) })}
        />
      )}
      {supervisor && (
        <select className="input" style={{ width: 200 }} value={f.supervisorId ?? ''} onChange={(e) => set({ supervisorId: e.target.value || undefined })} aria-label="Супервайзер">
          <option value="">Супервайзер: все</option>
          {sups.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      )}
      <MonthPicker f={f} set={set} />
      {basis && (
        <select className="input" style={{ width: 150 }} value={f.basis} onChange={(e) => set({ basis: e.target.value as Basis })} aria-label="База факта">
          <option value="shipped">Дата отгрузки</option>
          <option value="ordered">Дата заявки</option>
        </select>
      )}
    </div>
  );
}

function DaysChips({ d }: { d?: { work_days: number; worked: number; left: number } }) {
  if (!d) return null;
  return (
    <div className="row" style={{ gap: 8 }}>
      <span className="chip">Кол-во рабочих дней: <b>{d.work_days}</b></span>
      <span className="chip" style={{ color: '#dc6803' }}>Отработано: <b>{d.worked}</b></span>
      <span className="chip">Осталось: <b>{d.left}</b></span>
    </div>
  );
}

function PctCell({ p }: { p: number | null | undefined }) {
  return (
    <td className="r" style={{ background: pctColor(p), color: p === null || p === undefined ? undefined : '#fff', fontWeight: 600 }}>
      {pctText(p)}
    </td>
  );
}

function Loading({ q }: { q: { isLoading: boolean; error: unknown } }) {
  if (q.isLoading) return <div className="card card-pad muted">Загрузка…</div>;
  if (q.error) return <div className="alert warn">{errorText(q.error)}</div>;
  return null;
}

// ---------- установка плана ----------
type Grid = Record<string, Record<Metric, string>>;
const gridKey = (r: { agent_id: string | null; category_id: string | null }) => (r.agent_id ? `a:${r.agent_id}` : `c:${r.category_id}`);
const toGrid = (rows: TargetRow[]): Grid =>
  Object.fromEntries(
    rows.filter((r) => !(r.agent_id && r.category_id)).map((r) => [gridKey(r), Object.fromEntries(METRICS.map((k) => [k, r[k] === null || r[k] === undefined ? '' : String(r[k])])) as Record<Metric, string>]),
  );

function PlansSetupPage() {
  const toast = useToast();
  const qc = useQueryClient();
  const { can } = useAuth();
  const editable = can('team.kpi');
  const [f, set] = usePlanFilter();
  const [grid, setGrid] = useState<Grid | null>(null);
  const [recOpen, setRecOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const q = useQuery({
    queryKey: ['plans-targets', f.year, f.month],
    queryFn: async () => {
      const rows = await plansApi.targets(f.year, f.month);
      setGrid(null);
      return rows;
    },
  });
  const saved = useMemo(() => toGrid(q.data ?? []), [q.data]);
  // строки «агент × категория» на этой странице не редактируются, но при сохранении не теряются
  const agentCat = (q.data ?? []).filter((r) => r.agent_id && r.category_id);
  const data = grid ?? saved;
  const dirty = grid !== null;
  const agents = ((db.agents ?? []) as Row[]).filter(
    (a) => (a.active !== false || data[`a:${a.id}`]) && (!f.supervisorId || a.supervisor === agentName(f.supervisorId)),
  );
  const cats = categories();
  const val = (k: string, m: Metric) => data[k]?.[m] ?? '';
  const put = (k: string, m: Metric, v: string) => setGrid({ ...data, [k]: { ...(data[k] ?? {}), [m]: v } as Record<Metric, string> });
  const fill = (rows: TargetRow[], note: string) => {
    setGrid({ ...data, ...toGrid(rows) });
    toast(note);
  };
  const save = async () => {
    setSaving(true);
    try {
      const rows: TargetRow[] = Object.entries(data).map(([k, v]) => ({
        agent_id: k.startsWith('a:') ? k.slice(2) : null,
        category_id: k.startsWith('c:') ? k.slice(2) : null,
        ...Object.fromEntries(METRICS.map((m) => [m, v[m] === '' || v[m] === undefined ? null : toNumber(v[m])])),
      }));
      if (rows.some((r) => METRICS.some((m) => r[m] !== null && (isNaN(r[m] as number) || (r[m] as number) < 0))))
        throw new Error('Значения плана должны быть неотрицательными числами');
      await plansApi.saveTargets(f.year, f.month, [...rows, ...agentCat]);
      await qc.invalidateQueries({ queryKey: ['plans-targets', f.year, f.month] });
      toast(`План на ${MONTHS[f.month - 1].toLowerCase()} ${f.year} сохранён`);
    } catch (e) {
      toast(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  const exportCsv = () =>
    downloadCsv(`План ${MONTHS[f.month - 1]} ${f.year}`, ['Агент / категория', ...METRICS.map((m) => METRIC_TITLE[m])], [
      ...agents.map((a) => [a.name, ...METRICS.map((m) => val(`a:${a.id}`, m))]),
      ...cats.map((c) => [c.name, ...METRICS.map((m) => val(`c:${c.id}`, m))]),
    ]);
  const input = (k: string, m: Metric, label: string) => (
    <td className="r" key={m}>
      <input
        className="input"
        inputMode="decimal"
        disabled={!editable}
        style={{ width: m === 'sum' ? 150 : 110, height: 30, textAlign: 'right' }}
        value={val(k, m)}
        onChange={(e) => put(k, m, e.target.value)}
        aria-label={`${label}: ${METRIC_TITLE[m]}`}
      />
    </td>
  );
  const prev = f.month === 1 ? { year: f.year - 1, month: 12 } : { year: f.year, month: f.month - 1 };
  return (
    <div className="page">
      <PageHeader title="Установка плана" sub="План на месяц по агентам и по категориям товаров. Факт и прогноз — в «Результатах».">
        {editable && (
          <>
            <button className="btn" onClick={() => setRecOpen(true)}>
              Рекомендации
            </button>
            <button
              className="btn"
              onClick={async () => {
                try {
                  fill(await plansApi.targets(prev.year, prev.month), `Скопировано из «${MONTHS[prev.month - 1]} ${prev.year}». Проверьте и сохраните.`);
                } catch (e) {
                  toast(errorText(e));
                }
              }}
            >
              Скопировать с прошлого месяца
            </button>
            <button className="btn" onClick={() => setImporting(true)}>
              Импорт
            </button>
          </>
        )}
        <button className="btn" onClick={exportCsv}>
          Excel
        </button>
        {editable && (
          <button className="btn primary" disabled={!dirty || saving} onClick={save}>
            {saving ? 'Сохранение…' : 'Сохранить'}
          </button>
        )}
      </PageHeader>
      <FilterBar f={f} set={(p) => (dirty && (p.year || p.month) && !confirm('Несохранённые изменения будут потеряны. Продолжить?') ? undefined : set(p))} category={false} basis={false} />
      {dirty && <div className="alert info">Есть несохранённые изменения.</div>}
      <Loading q={q} />
      {q.data && (
        <div className="card">
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Агент</th>
                  {METRICS.map((m) => (
                    <th key={m} className="r">
                      {METRIC_TITLE[m]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {agents.map((a) => (
                  <tr key={a.id}>
                    <td>{a.name}</td>
                    {METRICS.map((m) => input(`a:${a.id}`, m, a.name))}
                  </tr>
                ))}
                <tr style={{ background: "var(--line-2)" }}>
                  <td>
                    <b>Итого по агентам</b>
                  </td>
                  {METRICS.map((m) => (
                    <td key={m} className="r">
                      <b>{fmt(agents.reduce((s, a) => s + (Number(toNumber(val(`a:${a.id}`, m))) || 0), 0))}</b>
                    </td>
                  ))}
                </tr>
                <tr>
                  <th colSpan={METRICS.length + 1} style={{ textAlign: 'left' }}>
                    Категории товаров (план по компании)
                  </th>
                </tr>
                {cats.map((c) => (
                  <tr key={c.id}>
                    <td>{c.name}</td>
                    {METRICS.map((m) => input(`c:${c.id}`, m, c.name))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {recOpen && <RecommendModal f={f} onClose={() => setRecOpen(false)} onApply={(rows) => fill(rows, 'Рекомендация подставлена. Проверьте и сохраните.')} />}
      {importing && (
        <ImportModal
          title={`План: ${MONTHS[f.month - 1]} ${f.year}`}
          onClose={() => setImporting(false)}
          spec={{
            headers: ['Агент / категория', ...METRICS.map((m) => METRIC_TITLE[m])],
            apply: (row, dry) => {
              const name = row['Агент / категория'];
              const a = ((db.agents ?? []) as Row[]).find((x) => x.name === name);
              const c = categories().find((x) => x.name === name);
              if (!a && !c) return `«${name}» — нет такого агента или категории`;
              const vals = METRICS.map((m) => [m, row[METRIC_TITLE[m]] ?? ''] as const);
              if (vals.some(([, v]) => v !== '' && (isNaN(toNumber(v)) || toNumber(v) < 0))) return 'Значения должны быть неотрицательными числами';
              if (!dry) {
                const k = a ? `a:${a.id}` : `c:${c!.id}`;
                setGrid((g) => {
                  const cur = g ?? saved;
                  return { ...cur, [k]: Object.fromEntries(vals.map(([m, v]) => [m, v === '' ? '' : String(toNumber(v))])) as Record<Metric, string> };
                });
              }
              return null;
            },
          }}
        />
      )}
    </div>
  );
}

function RecommendModal({ f, onClose, onApply }: { f: PlanFilter; onClose: () => void; onApply: (rows: TargetRow[]) => void }) {
  const toast = useToast();
  const [history, setHistory] = useState('Последний месяц');
  const [growth, setGrowth] = useState('0');
  const [busy, setBusy] = useState(false);
  const months = history === 'Последний месяц' ? 1 : history === '3 месяца' ? 3 : 6;
  return (
    <Modal
      title="Рекомендация плана по истории продаж"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Закрыть
          </button>
          <button
            className="btn primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const rows = await plansApi.recommend(f, months, toNumber(growth) || 0);
                if (!rows.length) toast('За выбранный период продаж нет — рекомендовать нечего');
                else {
                  onApply(rows);
                  onClose();
                }
              } catch (e) {
                toast(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Получить рекомендацию
          </button>
        </>
      }
    >
      <div className="grid-form">
        <label className="field">
          <span>История</span>
          <Seg items={['Последний месяц', '3 месяца', '6 месяцев']} value={history} onChange={setHistory} />
        </label>
        <label className="field">
          <span>Рост к истории, %</span>
          <input className="input" inputMode="decimal" value={growth} onChange={(e) => setGrowth(e.target.value)} />
        </label>
      </div>
      <p className="small muted">План = средний месячный факт за период × (1 + рост). Считается по дате {f.basis === 'shipped' ? 'отгрузки' : 'заявки'}; ничего не сохраняется, пока вы не нажмёте «Сохранить».</p>
    </Modal>
  );
}

// ---------- выполнение плана ----------
function Donut({ pct, color }: { pct: number; color: string }) {
  const r = 46;
  const c = 2 * Math.PI * r;
  return (
    <svg width={120} height={120} viewBox="0 0 120 120" aria-hidden>
      <circle cx={60} cy={60} r={r} fill="none" stroke="rgba(255,255,255,.25)" strokeWidth={12} />
      <circle cx={60} cy={60} r={r} fill="none" stroke={color} strokeWidth={12} strokeDasharray={`${(Math.min(100, pct) / 100) * c} ${c}`} transform="rotate(-90 60 60)" strokeLinecap="round" />
      <text x={60} y={66} textAnchor="middle" fontSize={20} fontWeight={600} fill="#fff">
        {Math.round(pct)}%
      </text>
    </svg>
  );
}

function CategoryCards({ rows, mode }: { rows: (ResultRow & { category_id: string })[]; mode: string }) {
  const planned = rows.filter((r) => r.plan.sum);
  if (!planned.length) return <div className="alert info">Плана по категориям на этот месяц нет — задайте его в «Установке плана».</div>;
  return (
    <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 6 }}>
      {planned.map((r) => {
        const p = (mode === 'Прогноз' ? r.forecast_pct : r.pct) ?? 0;
        return (
          <div key={r.category_id} style={{ minWidth: 170, background: pctColor(p), color: '#fff', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
            <b style={{ textAlign: 'center', minHeight: 36 }}>{categoryName(r.category_id)}</b>
            <Donut pct={p} color="#fff" />
            <div className="small" style={{ alignSelf: 'stretch' }}>
              Факт: {money(r.fact.sum)} сум.
              <br />
              План: {money(r.plan.sum)} сум.
              <br />
              Прогноз: {pctText(r.forecast_pct)} ({money(r.forecast)} сум.)
            </div>
          </div>
        );
      })}
    </div>
  );
}

function MonthlyResults({ f }: { f: PlanFilter }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState('Факт');
  const [catFilter, setCatFilter] = useState('all');
  const q = useQuery({ queryKey: ['plans-results', f], queryFn: () => plansApi.results(f) });
  const r = q.data;
  const cell = (x: ResultRow, sub = false) => (
    <>
      <td className="r">{money(x.plan.sum)}</td>
      <td className="r">{money(x.fact.sum)}</td>
      <PctCell p={x.pct} />
      <td className="r">{money(x.forecast)}</td>
      <PctCell p={x.forecast_pct} />
      <td className="r">{fmt(x.fact.qty, 2)}</td>
      <td className="r">{fmt(x.fact.volume, 2)}</td>
      <td className="r">
        {fmt(x.fact.akb)}
        {!sub && x.plan.akb ? <span className="muted"> / {fmt(x.plan.akb)}</span> : null}
      </td>
      <td className="r">
        {fmt(x.fact.orders)}
        {!sub && x.plan.orders ? <span className="muted"> / {fmt(x.plan.orders)}</span> : null}
      </td>
    </>
  );
  const exportCsv = () =>
    r &&
    downloadCsv(`Выполнение плана ${MONTHS[f.month - 1]} ${f.year}`, ['Агент', 'Категория', 'План', 'Факт', '%', 'Прогноз', '% (прог.)', 'Количество', 'Объем', 'АКБ', 'Кол-во заказов'], [
      ...r.agents.flatMap((a) => [
        [agentName(a.agent_id), '', a.plan.sum, a.fact.sum, a.pct, a.forecast, a.forecast_pct, a.fact.qty, a.fact.volume, a.fact.akb, a.fact.orders],
        ...a.categories.map((c) => [agentName(a.agent_id), categoryName(c.category_id), c.plan.sum, c.fact.sum, c.pct, c.forecast, c.forecast_pct, c.fact.qty, c.fact.volume, c.fact.akb, c.fact.orders]),
      ]),
      ['Все агенты', '', r.total.plan.sum, r.total.fact.sum, r.total.pct, r.total.forecast, r.total.forecast_pct, r.total.fact.qty, r.total.fact.volume, r.total.fact.akb, r.total.fact.orders],
    ]);
  const catsOf = (a: (typeof r & {})['agents'][number]) =>
    a.categories.filter((c) => catFilter === 'all' || (catFilter === 'with' ? c.plan.sum : !c.plan.sum));
  return (
    <>
      <Loading q={q} />
      {r && (
        <>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <DaysChips d={r} />
            <Seg items={['Факт', 'Прогноз']} value={mode} onChange={setMode} />
          </div>
          <CategoryCards rows={r.categories} mode={mode} />
          <div className="card">
            <div className="toolbar">
              <button className="btn" onClick={() => setOpen(open.size ? new Set() : new Set(r.agents.map((a) => a.agent_id)))}>
                {open.size ? 'Свернуть все' : 'Развернуть все'}
              </button>
              <button className="btn" onClick={exportCsv}>
                Excel
              </button>
              <select className="input" style={{ width: 200 }} value={catFilter} onChange={(e) => setCatFilter(e.target.value)} aria-label="Категории в разбивке">
                <option value="all">Все категории</option>
                <option value="with">Категория с планом</option>
                <option value="without">Категория без плана</option>
              </select>
            </div>
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Агент</th>
                    <th className="r">План</th>
                    <th className="r">Факт</th>
                    <th className="r">%</th>
                    <th className="r">Прогноз</th>
                    <th className="r">% (Прог.)</th>
                    <th className="r">Количество</th>
                    <th className="r">Объем</th>
                    <th className="r">АКБ</th>
                    <th className="r">Кол-во заказов</th>
                  </tr>
                </thead>
                <tbody>
                  {r.agents.map((a) => (
                    <Fragment key={a.agent_id}>
                      <tr>
                        <td>
                          <button
                            className="icon-btn"
                            style={{ width: 22, height: 22, marginRight: 6 }}
                            aria-label={open.has(a.agent_id) ? 'Свернуть' : 'Развернуть'}
                            onClick={() => {
                              const n = new Set(open);
                              n.has(a.agent_id) ? n.delete(a.agent_id) : n.add(a.agent_id);
                              setOpen(n);
                            }}
                          >
                            {open.has(a.agent_id) ? <Minus size={14} /> : <Plus size={14} />}
                          </button>
                          {agentName(a.agent_id)}
                        </td>
                        {cell(a)}
                      </tr>
                      {open.has(a.agent_id) &&
                        catsOf(a).map((c) => (
                          <tr key={c.category_id} className="muted">
                            <td style={{ paddingLeft: 40 }}>{categoryName(c.category_id)}</td>
                            {cell(c, true)}
                          </tr>
                        ))}
                    </Fragment>
                  ))}
                  <tr style={{ background: "var(--line-2)" }}>
                    <td>
                      <b>Все агенты</b>
                    </td>
                    {cell(r.total)}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </>
  );
}

function DailyResults({ f }: { f: PlanFilter }) {
  const [metric, setMetric] = useState('Сумма');
  const [showForecast, setShowForecast] = useState(false);
  const [showPlan, setShowPlan] = useState(false);
  const [hideNoPlan, setHideNoPlan] = useState(false);
  const [asc, setAsc] = useState(false);
  const m: Metric = metric === 'Сумма' ? 'sum' : metric === 'Количество' ? 'qty' : metric === 'Объем' ? 'volume' : 'akb';
  const q = useQuery({ queryKey: ['plans-daily', f], queryFn: async () => ({ res: await plansApi.results(f), daily: await plansApi.daily(f) }) });
  if (!q.data) return <Loading q={q} />;
  const { res, daily } = q.data;
  const today = new Date();
  const isCur = today.getFullYear() === f.year && today.getMonth() + 1 === f.month;
  const isPast = new Date(f.year, f.month, 0) < new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Array.from({ length: daily.days_in_month }, (_, i) => i + 1);
  const dayPassed = (d: number) => isPast || (isCur && d <= today.getDate());
  const byAgent = new Map(daily.agents.map((a) => [a.agent_id, a.days]));
  const planTotal = res.agents.reduce((s, a) => s + (Number(a.plan[m]) || 0), 0);
  const rows = res.agents
    .map((a) => {
      const plan = Number(a.plan[m]) || 0;
      const fact = Number(a.fact[m]) || 0;
      const forecast = res.worked ? (fact / res.worked) * res.work_days : 0;
      return { a, plan, fact, forecast, pct: plan ? (fact / plan) * 100 : null, fpct: plan ? (forecast / plan) * 100 : null, need: plan && res.left ? Math.max(0, (plan - fact) / res.left) : null };
    })
    .filter((x) => !hideNoPlan || x.plan)
    .sort((x, y) => (asc ? (x.pct ?? -1) - (y.pct ?? -1) : 0));
  return (
    <>
      <DaysChips d={res} />
      <div className="card">
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 12 }}>
          <Seg items={['Сумма', 'Количество', 'Объем', 'АКБ']} value={metric} onChange={setMetric} />
          <label className="check">
            <input type="checkbox" checked={showForecast} onChange={(e) => setShowForecast(e.target.checked)} /> Показать прогноз по дням
          </label>
          <label className="check">
            <input type="checkbox" checked={showPlan} onChange={(e) => setShowPlan(e.target.checked)} /> Показать план по дням
          </label>
          <label className="check">
            <input type="checkbox" checked={hideNoPlan} onChange={(e) => setHideNoPlan(e.target.checked)} /> Скрыть агентов, у которых нет плана
          </label>
          <label className="check">
            <input type="checkbox" checked={asc} onChange={(e) => setAsc(e.target.checked)} /> Результаты по возрастанию
          </label>
          <button
            className="btn"
            onClick={() =>
              downloadCsv(`План по дням ${MONTHS[f.month - 1]} ${f.year} (${metric})`, ['Агент', 'Доля', 'План', 'Факт', '%', 'Прогноз', '% (прог.)', 'Необходимо в день', ...days.map(String)], rows.map((x) => [agentName(x.a.agent_id), planTotal ? Math.round((x.plan / planTotal) * 100) : '', x.plan, x.fact, x.pct === null ? '' : Math.round(x.pct), Math.round(x.forecast), x.fpct === null ? '' : Math.round(x.fpct), x.need === null ? '' : Math.round(x.need), ...days.map((d) => byAgent.get(x.a.agent_id)?.[String(d)]?.[m] ?? '')]))
            }
          >
            Excel
          </button>
        </div>
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Агент</th>
                <th className="r">Доля</th>
                <th className="r">План</th>
                <th className="r">Факт</th>
                <th className="r">%</th>
                <th className="r">Прогноз</th>
                <th className="r">% (Прог.)</th>
                <th className="r">Необходимо выполнить в день</th>
                {days.map((d) => (
                  <th key={d} className="r" style={{ background: daily.sundays.includes(d) ? '#f04438' : dayPassed(d) ? '#12b76a' : undefined, color: daily.sundays.includes(d) || dayPassed(d) ? '#fff' : undefined }}>
                    {d}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => {
                const dd = byAgent.get(x.a.agent_id) ?? {};
                const perDayPlan = x.plan && res.work_days ? x.plan / res.work_days : 0;
                const perDayFc = res.worked ? x.fact / res.worked : 0;
                return (
                  <tr key={x.a.agent_id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{agentName(x.a.agent_id)}</td>
                    <td className="r">{planTotal ? `${Math.round((x.plan / planTotal) * 100)}%` : ''}</td>
                    <td className="r">{fmt(x.plan)}</td>
                    <td className="r">{fmt(x.fact, 2)}</td>
                    <PctCell p={x.pct} />
                    <td className="r">{fmt(x.forecast)}</td>
                    <PctCell p={x.fpct} />
                    <td className="r">{fmt(x.need)}</td>
                    {days.map((d) => {
                      const v = dd[String(d)]?.[m];
                      const sunday = daily.sundays.includes(d);
                      return (
                        <td key={d} className="r" style={{ whiteSpace: 'nowrap' }}>
                          {v ? fmt(v) : '-'}
                          {showPlan && !sunday && perDayPlan ? <div className="small muted">п: {fmt(perDayPlan)}</div> : null}
                          {showForecast && !sunday && !dayPassed(d) && perDayFc ? <div className="small muted">пр: {fmt(perDayFc)}</div> : null}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function PlanResultsPage() {
  const [tab, setTab] = useState('По месяцам');
  const [f, set] = usePlanFilter();
  return (
    <div className="page">
      <PageHeader title="Выполнение плана" sub="Факт — по заказам за месяц; прогноз = факт / отработанные дни × рабочие дни (воскресенье — выходной)." />
      <Tabs tabs={['По месяцам', 'По дням']} value={tab} onChange={setTab} />
      <FilterBar f={f} set={set} />
      {tab === 'По месяцам' ? <MonthlyResults f={f} /> : <DailyResults f={f} />}
    </div>
  );
}

// ---------- Outlet ----------
function OutletPage() {
  const [f, set] = usePlanFilter();
  const [metric, setMetric] = useState('Сумма');
  const m = metric === 'Сумма' ? 'sum' : metric === 'Количество' ? 'qty' : 'volume';
  const q = useQuery({ queryKey: ['plans-outlet', f], queryFn: () => plansApi.outlet(f) });
  const o = q.data;
  const dows = ['1', '2', '3', '4', '5', '6', '7'];
  const tot = (fn: (a: NonNullable<typeof o>['agents'][number]) => number) => (o ? o.agents.reduce((s, a) => s + fn(a), 0) : 0);
  return (
    <div className="page">
      <PageHeader title="Outlet" sub="По дням недели: прогноз продаж на месяц и АКБ / ОКБ — клиенты маршрута агента с продажей / все клиенты маршрута на этот день." />
      <FilterBar f={f} set={set} category={false} />
      <Loading q={q} />
      {o && (
        <>
          <DaysChips d={o} />
          <div className="card">
            <div className="toolbar">
              <Seg items={['Сумма', 'Количество', 'Объем']} value={metric} onChange={setMetric} />
              <button
                className="btn"
                onClick={() =>
                  downloadCsv(`Outlet ${MONTHS[f.month - 1]} ${f.year}`, ['Агент', ...WEEK.map((w) => `Прогноз ${w}`), 'Прогноз TOTAL', ...WEEK.map((w) => `АКБ/ОКБ ${w}`), 'АКБ/ОКБ TOTAL'], o.agents.map((a) => [agentName(a.agent_id), ...dows.map((d) => Math.round(a.week[d].forecast[m])), Math.round(dows.reduce((s, d) => s + Number(a.week[d].forecast[m]), 0)), ...dows.map((d) => `${a.week[d].akb}/${a.week[d].okb}`), `${a.akb}/${a.okb}`]))
                }
              >
                Excel
              </button>
            </div>
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th rowSpan={2}>Агент</th>
                    <th colSpan={8} style={{ textAlign: 'center' }}>
                      Прогноз продаж
                    </th>
                    <th colSpan={8} style={{ textAlign: 'center' }}>
                      АКБ / ОКБ
                    </th>
                  </tr>
                  <tr>
                    {[...WEEK, 'TOTAL', ...WEEK, 'TOTAL'].map((w, i) => (
                      <th key={i} className="r">
                        {w}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {o.agents
                    .slice()
                    .sort((a, b) => agentName(a.agent_id).localeCompare(agentName(b.agent_id)))
                    .map((a) => (
                      <tr key={a.agent_id}>
                        <td style={{ whiteSpace: 'nowrap' }}>{agentName(a.agent_id)}</td>
                        {dows.map((d) => (
                          <td key={d} className="r">
                            {fmt(Number(a.week[d].forecast[m]))}
                          </td>
                        ))}
                        <td className="r">
                          <b>{fmt(dows.reduce((s, d) => s + Number(a.week[d].forecast[m]), 0))}</b>
                        </td>
                        {dows.map((d) => (
                          <td key={d} className="r">
                            {a.week[d].akb} / {a.week[d].okb}
                          </td>
                        ))}
                        <td className="r">
                          <b>
                            {a.akb} / {a.okb}
                          </b>
                        </td>
                      </tr>
                    ))}
                  <tr style={{ background: "var(--line-2)" }}>
                    <td>
                      <b>Итого</b>
                    </td>
                    {dows.map((d) => (
                      <td key={d} className="r">
                        {fmt(tot((a) => Number(a.week[d].forecast[m])))}
                      </td>
                    ))}
                    <td className="r">
                      <b>{fmt(tot((a) => dows.reduce((s, d) => s + Number(a.week[d].forecast[m]), 0)))}</b>
                    </td>
                    {dows.map((d) => (
                      <td key={d} className="r">
                        {tot((a) => a.week[d].akb)} / {tot((a) => a.week[d].okb)}
                      </td>
                    ))}
                    <td className="r">
                      <b>
                        {tot((a) => a.akb)} / {tot((a) => a.okb)}
                      </b>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ---------- план по товарам ----------
type PCell = { qty: string; sum: string };
const PAGE = 100;

function ProductPlanPage() {
  const toast = useToast();
  const qc = useQueryClient();
  const { can } = useAuth();
  const [f, set] = usePlanFilter();
  const [shown, setShown] = useState('Сумма');
  const [agentNames, setAgentNames] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [onlyPlan, setOnlyPlan] = useState(true);
  const [edit, setEdit] = useState<Record<string, PCell> | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [saving, setSaving] = useState(false);
  const field: 'qty' | 'sum' = shown === 'Сумма' ? 'sum' : 'qty';
  const q = useQuery({ queryKey: ['plans-products', f.year, f.month, f.basis, f.shelfReturns], queryFn: () => plansApi.products(f) });
  const rows = q.data ?? [];
  const cell = useMemo(() => new Map(rows.map((r) => [`${r.agent_id}|${r.product_id}`, r])), [rows]);
  const allAgents = ((db.agents ?? []) as Row[]).filter((a) => a.active !== false || rows.some((r) => r.agent_id === a.id));
  const agents = allAgents.filter((a) => (!agentNames.length || agentNames.includes(a.name)) && (!f.supervisorId || a.supervisor === agentName(f.supervisorId)));
  const catNames = new Set(categories().filter((c) => f.categoryIds?.includes(c.id)).map((c) => c.name));
  const s = search.trim().toLowerCase();
  const products = ((db.products ?? []) as Row[]).filter(
    (p) =>
      (!catNames.size || catNames.has(p.category)) &&
      (!s || String(p.name).toLowerCase().includes(s) || String(p.code ?? '').includes(s)) &&
      (edit ? p.active !== false : !onlyPlan || agents.some((a) => cell.get(`${a.id}|${p.id}`)?.[field === 'qty' ? 'plan_qty' : 'plan_sum'])),
  );
  const planOf = (aid: string, pid: string) => {
    if (edit) return edit[`${aid}|${pid}`]?.[field] ?? '';
    const v = cell.get(`${aid}|${pid}`)?.[field === 'qty' ? 'plan_qty' : 'plan_sum'];
    return v === null || v === undefined ? '' : fmt(v);
  };
  const factOf = (aid: string, pid: string) => cell.get(`${aid}|${pid}`)?.[field === 'qty' ? 'fact_qty' : 'fact_sum'] ?? 0;
  const startEdit = () =>
    setEdit(
      Object.fromEntries(
        rows.filter((r) => r.plan_qty !== null || r.plan_sum !== null).map((r) => [`${r.agent_id}|${r.product_id}`, { qty: r.plan_qty === null ? '' : String(r.plan_qty), sum: r.plan_sum === null ? '' : String(r.plan_sum) }]),
      ),
    );
  const save = async () => {
    if (!edit) return;
    setSaving(true);
    try {
      const out = Object.entries(edit)
        .map(([k, v]) => {
          const [agent_id, product_id] = k.split('|');
          return { agent_id, product_id, qty: v.qty === '' ? null : toNumber(v.qty), sum: v.sum === '' ? null : toNumber(v.sum) };
        })
        .filter((r) => r.qty !== null || r.sum !== null);
      if (out.some((r) => [r.qty, r.sum].some((v) => v !== null && (isNaN(v) || v < 0)))) throw new Error('План должен быть неотрицательным числом');
      await plansApi.saveProducts(f.year, f.month, out);
      await qc.invalidateQueries({ queryKey: ['plans-products'] });
      setEdit(null);
      toast('План по товарам сохранён');
    } catch (e) {
      toast(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  // график: план и факт по агентам (по выбранным товарам)
  const chart = agents.map((a) => ({
    name: a.name,
    plan: products.reduce((t, p) => t + (Number(cell.get(`${a.id}|${p.id}`)?.[field === 'qty' ? 'plan_qty' : 'plan_sum']) || 0), 0),
    fact: products.reduce((t, p) => t + (Number(factOf(a.id, p.id)) || 0), 0),
  }));
  const maxV = Math.max(1, ...chart.flatMap((c) => [c.plan, c.fact]));
  const short = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : fmt(v));
  return (
    <div className="page">
      <PageHeader title="План по товарам" sub="План агента по каждому товару на месяц и факт продаж.">
        <button
          className="btn"
          onClick={() =>
            downloadCsv(`План по товарам ${MONTHS[f.month - 1]} ${f.year} (${shown})`, ['Товар', ...agents.flatMap((a) => [`${a.name}: план`, `${a.name}: факт`])], products.map((p) => [p.name, ...agents.flatMap((a) => [planOf(a.id, p.id), factOf(a.id, p.id)])]))
          }
        >
          Экспорт
        </button>
        {can('team.kpi') &&
          (edit ? (
            <>
              <button className="btn" onClick={() => setEdit(null)}>
                Отмена
              </button>
              <button className="btn primary" disabled={saving} onClick={save}>
                {saving ? 'Сохранение…' : 'Сохранить'}
              </button>
            </>
          ) : (
            <button className="btn primary" onClick={startEdit} disabled={!q.data}>
              <Pencil size={14} /> Изменить план
            </button>
          ))}
      </PageHeader>
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
        <MonthPicker f={f} set={(p) => (edit ? toast('Сначала сохраните или отмените изменения') : set(p))} />
        <Seg items={['Сумма', 'Количество']} value={shown} onChange={setShown} />
        <select className="input" style={{ width: 200 }} value={f.supervisorId ?? ''} onChange={(e) => set({ supervisorId: e.target.value || undefined })} aria-label="Супервайзер">
          <option value="">Супервайзеры: все</option>
          {supervisors().map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <MultiSelect label="Агенты" options={allAgents.map((a) => a.name)} value={agentNames} onChange={setAgentNames} />
        <MultiSelect
          label="Категория"
          options={categories().map((c) => c.name)}
          value={categories().filter((c) => f.categoryIds?.includes(c.id)).map((c) => c.name)}
          onChange={(v) => set({ categoryIds: categories().filter((c) => v.includes(c.name)).map((c) => c.id) })}
        />
        <input className="input" style={{ width: 200 }} placeholder="Товары: поиск" value={search} onChange={(e) => setSearch(e.target.value)} />
        {!edit && (
          <label className="check">
            <input type="checkbox" checked={onlyPlan} onChange={(e) => setOnlyPlan(e.target.checked)} /> Только с планом
          </label>
        )}
      </div>
      <Loading q={q} />
      {q.data && (
        <>
          <div className="card card-pad" style={{ overflowX: 'auto' }}>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 18, height: 200, minWidth: agents.length * 90 }}>
              {chart.map((c) => (
                <div key={c.name} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 80 }}>
                  <div style={{ display: 'flex', alignItems: 'flex-end', gap: 4, height: 160 }}>
                    {[
                      ['fact', c.fact, '#12b76a'],
                      ['plan', c.plan, '#f79009'],
                    ].map(([k, v, color]) => (
                      <div key={k as string} title={`${k === 'plan' ? 'План' : 'Факт'}: ${fmt(v as number)}`} style={{ width: 30, height: `${((v as number) / maxV) * 150}px`, background: color as string, borderRadius: 3, color: '#fff', fontSize: 10, textAlign: 'center' }}>
                        {(v as number) > 0 ? short(v as number) : ''}
                      </div>
                    ))}
                  </div>
                  <div className="small muted" style={{ textAlign: 'center', fontSize: 10, height: 28, overflow: 'hidden' }}>
                    {c.name}
                  </div>
                </div>
              ))}
            </div>
            <div className="small muted">
              <span style={{ color: '#12b76a' }}>■</span> Факт &nbsp; <span style={{ color: '#f79009' }}>■</span> План
            </div>
          </div>
          <div className="card">
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th rowSpan={2}>Продукты</th>
                    {agents.map((a) => (
                      <th key={a.id} colSpan={2} style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                        {a.name}
                      </th>
                    ))}
                  </tr>
                  <tr>
                    {agents.map((a) => (
                      <Fragment key={a.id}>
                        <th className="r">План</th>
                        <th className="r">Факт</th>
                      </Fragment>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {products.slice(0, limit).map((p) => (
                    <tr key={p.id}>
                      <td style={{ minWidth: 220 }}>{p.name}</td>
                      {agents.map((a) => {
                        const k = `${a.id}|${p.id}`;
                        return (
                          <Fragment key={a.id}>
                            <td className="r">
                              {edit ? (
                                <input
                                  className="input"
                                  inputMode="decimal"
                                  style={{ width: 90, height: 28, textAlign: 'right' }}
                                  value={edit[k]?.[field] ?? ''}
                                  onChange={(e) => setEdit({ ...edit, [k]: { ...(edit[k] ?? { qty: '', sum: '' }), [field]: e.target.value } })}
                                  aria-label={`${p.name}, ${a.name}: план`}
                                />
                              ) : (
                                planOf(a.id, p.id)
                              )}
                            </td>
                            <td className="r muted">{fmt(Number(factOf(a.id, p.id)) || null)}</td>
                          </Fragment>
                        );
                      })}
                    </tr>
                  ))}
                  {!products.length && (
                    <tr>
                      <td colSpan={agents.length * 2 + 1} className="muted">
                        {onlyPlan && !edit ? 'Плана по товарам на этот месяц нет. Нажмите «Изменить план», чтобы задать.' : 'Товары не найдены'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {products.length > limit && (
              <div className="toolbar">
                <button className="btn" onClick={() => setLimit(limit + PAGE)}>
                  Показать ещё ({products.length - limit})
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export const plansServerPages: Record<string, () => ReactNode> = {
  '/plans': () => <PlansSetupPage />,
  '/plans/results': () => <PlanResultsPage />,
  '/plans/outlets': () => <OutletPage />,
  '/plans/products': () => <ProductPlanPage />,
};

export type { Metrics };
