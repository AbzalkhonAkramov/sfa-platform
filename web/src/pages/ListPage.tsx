import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Columns3, Download, Plus, Search, Upload } from 'lucide-react';
import { ColumnSettingsModal, useColumnSettings } from '@/components/ColumnSettings';
import type { FieldDef, ListDef, Row } from '@/components/types';
import { downloadTemplate, parseCsv, readText, toNumber } from '@/lib/files';
import { errorText } from '@/api/http';
import { DataTable } from '@/components/DataTable';
import { FormModal } from '@/components/Form';
import { Dropdown, Kpi, Modal, MultiSelect, PageHeader, SplitButton, Tabs, useToast } from '@/components/ui';
import { useList, useMutate } from '@/api/client';
import { date, dateTime, downloadCsv, money, localDay } from '@/format';
import { ServerImportModal } from '@/components/ServerImport';
import { isServerMode } from '@/api/auth';

function plain(v: any, kind?: string) {
  if (kind === 'date') return date(v);
  if (kind === 'datetime') return dateTime(v);
  if (typeof v === 'boolean') return v ? 'Да' : 'Нет';
  return v ?? '';
}

export type ImportSpec = {
  /** колонки шаблона (заголовки CSV) */
  headers: string[];
  /** проверка и запись одной строки; вернуть текст ошибки или null */
  apply?: (row: Record<string, string>, dryRun: boolean) => string | null;
  /** вызывается после записи всех корректных строк (например, собрать строки в документы) */
  finish?: () => string | void;
  begin?: () => void;
  /** серверный импорт: тип набора (/api/import/{server}); в серверном режиме заменяет разбор в браузере */
  server?: string;
};

/** Импорт из CSV: шаблон → загрузка → предпросмотр и ошибки по строкам → импорт корректных строк. */
export function ImportModal({ title, onClose, spec, onDone }: { title: string; onClose: () => void; spec?: ImportSpec; onDone?: (r: { file: string; ok: number; err: number }) => void }) {
  const toast = useToast();
  const [file, setFile] = useState<string>('');
  const [parsed, setParsed] = useState<{ headers: string[]; rows: Record<string, string>[] } | null>(null);
  const [err, setErr] = useState('');
  if (spec?.server && isServerMode()) return <ServerImportModal kind={spec.server} title={title} onClose={onClose} onDone={onDone} />;
  const headers = spec?.headers ?? [];
  const check = parsed ? parsed.rows.map((r, i) => ({ i, r, error: spec?.apply ? spec.apply(r, true) : 'Импорт для этого раздела выполняется на сервере' })) : [];
  const ok = check.filter((c) => !c.error);
  const missing = parsed ? headers.filter((h) => !parsed.headers.includes(h)) : [];

  const onFile = async (f?: File) => {
    setErr('');
    setParsed(null);
    if (!f) return;
    setFile(f.name);
    if (!/\.csv$/i.test(f.name)) return setErr('Сейчас поддерживается CSV. Сохраните файл Excel как «CSV (разделитель — точка с запятой)».');
    try {
      setParsed(parseCsv(await readText(f)));
    } catch {
      setErr('Не удалось прочитать файл');
    }
  };
  const run = () => {
    spec!.begin?.();
    ok.forEach((c) => spec!.apply!(c.r, false));
    const extra = spec!.finish?.();
    onDone?.({ file, ok: ok.length, err: check.length - ok.length });
    toast(`Импортировано строк: ${ok.length}${check.length - ok.length ? `, пропущено с ошибками: ${check.length - ok.length}` : ''}${extra ? `. ${extra}` : ''}`);
    onClose();
  };
  return (
    <Modal
      wide
      title={`Импорт: ${title}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
          <button className="btn primary" disabled={!ok.length || missing.length > 0} onClick={run}>
            Импортировать {ok.length ? `(${ok.length})` : ''}
          </button>
        </>
      }
    >
      <div className="alert info">Скачайте шаблон, заполните и загрузите CSV. Система покажет ошибки по строкам и импортирует только корректные строки.</div>
      <div className="row">
        <button className="btn" onClick={() => downloadTemplate(title, headers)} disabled={!headers.length}>
          <Download size={16} /> Скачать шаблон
        </button>
        <label className="btn">
          <Upload size={16} /> {file || 'Выбрать файл'}
          <input type="file" accept=".csv,.xlsx,.xls" hidden onChange={(e) => onFile(e.target.files?.[0])} />
        </label>
      </div>
      {headers.length > 0 && <div className="small muted">Колонки: {headers.join('; ')}</div>}
      {err && <div className="alert warn">{err}</div>}
      {missing.length > 0 && <div className="alert warn">В файле нет колонок: {missing.join(', ')}</div>}
      {parsed && !missing.length && (
        <>
          <div className="row small">
            <span className="badge green">Корректных: {ok.length}</span>
            <span className={`badge ${check.length - ok.length ? 'red' : 'gray'}`}>С ошибками: {check.length - ok.length}</span>
          </div>
          <div className="table-wrap" style={{ maxHeight: 300, border: '1px solid var(--line)', borderRadius: 8 }}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>Строка</th>
                  {parsed.headers.slice(0, 6).map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                  <th>Проверка</th>
                </tr>
              </thead>
              <tbody>
                {check.slice(0, 50).map((c) => (
                  <tr key={c.i}>
                    <td>{c.i + 2}</td>
                    {parsed.headers.slice(0, 6).map((h) => (
                      <td key={h}>{c.r[h]}</td>
                    ))}
                    <td className={c.error ? 'danger' : ''}>{c.error ?? 'OK'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Modal>
  );
}

/** Импорт по полям формы создания: заголовки = подписи полей. */
export function importSpecFromFields(fields: FieldDef[], create: (v: Record<string, any>) => void): ImportSpec {
  const usable = fields.filter((f) => !['title', 'file', 'map', 'weekdays', 'color'].includes(f.type ?? 'text'));
  return {
    headers: usable.map((f) => f.label),
    apply: (row, dry) => {
      const v: Record<string, any> = {};
      for (const f of usable) {
        const raw = (row[f.label] ?? '').trim();
        if (f.required && !raw) return `Не заполнено: ${f.label}`;
        if (!raw) continue;
        if (f.type === 'number' || f.type === 'money') {
          const n = toNumber(raw);
          if (isNaN(n)) return `Не число: ${f.label}`;
          v[f.key] = n;
        } else if (f.type === 'checkbox') v[f.key] = /^(да|1|true|yes)$/i.test(raw);
        else if (f.type === 'select') {
          const opts = typeof f.options === 'function' ? f.options() : f.options ?? [];
          if (opts.length && !opts.includes(raw)) return `«${raw}» нет в справочнике «${f.label}»`;
          v[f.key] = raw;
        } else if (f.type === 'multi') v[f.key] = raw.split(',').map((x) => x.trim());
        else v[f.key] = raw;
      }
      if (!dry) create(v);
      return null;
    },
  };
}

export function ListPage({ def }: { def: ListDef }) {
  const nav = useNavigate();
  const toast = useToast();
  const q = useList(def.collection ?? '__none');
  const m = useMutate(def.collection ?? '__none');
  const source: Row[] = useMemo(() => (def.rows ? def.rows() : q.data ?? []), [def, q.data]);

  const [filters, setFilters] = useState<Record<string, string[]>>({});
  const [applied, setApplied] = useState<Record<string, string[]>>({});
  const [search, setSearch] = useState('');
  const colApi = useColumnSettings(def.tableId ?? def.collection ?? def.title, def.columns);
  const [colsOpen, setColsOpen] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [tab, setTab] = useState(def.tabs?.[0]?.title ?? (def.activeToggle ? 'Активные' : ''));
  const [selected, setSelected] = useState<string[]>([]);
  const [form, setForm] = useState<Row | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const [confirm, setConfirm] = useState<{ label: string; run: () => void } | null>(null);
  const [detailRow, setDetailRow] = useState<Row | null>(null);
  const [bulkForm, setBulkForm] = useState<NonNullable<ListDef['bulk']>[number] | null>(null);

  const filterOptions = (key: string, given?: string[] | (() => string[])) => {
    if (given) return typeof given === 'function' ? given() : given;
    // поле-список (все агенты клиента, все дни визита) даёт по значению на каждый элемент
    return [...new Set(source.flatMap((r) => (Array.isArray(r[key]) ? r[key] : [r[key]])).filter((v) => v !== '' && v != null).map(String))].sort((a, b) => a.localeCompare(b, 'ru'));
  };

  const rows = useMemo(() => {
    let r = source;
    if (def.activeToggle) r = r.filter((x) => (tab === 'Неактивные' ? x.active === false : x.active !== false));
    const t = def.tabs?.find((x) => x.title === tab);
    if (t) r = r.filter(t.filter);
    for (const [k, vals] of Object.entries(applied)) if (vals.length) r = r.filter((x) => (Array.isArray(x[k]) ? x[k].some((v: unknown) => vals.includes(String(v))) : vals.includes(String(x[k]))));
    if (def.dateField && def.dateField !== 'none' && (from || to)) {
      r = r.filter((x) => {
        const d = localDay(x[def.dateField!]);
        return (!from || d >= from) && (!to || d <= to);
      });
    }
    if (search) {
      const s = search.toLowerCase();
      const keys = colApi.searchKeys.length ? colApi.searchKeys : def.columns.map((c) => c.key);
      r = r.filter((x) => keys.some((k) => x[k] != null && String(x[k]).toLowerCase().includes(s)));
    }
    return r;
  }, [source, applied, search, tab, from, to, def, colApi.searchKeys.join()]);

  const createDef = def.create && 'title' in def.create ? def.create : null;
  const createHref = def.create && 'href' in def.create ? def.create.href : null;

  const exportExcel = () =>
    downloadCsv(
      def.title,
      colApi.visibleColumns.map((c) => c.title),
      rows.map((r) => colApi.visibleColumns.map((c) => plain(r[c.key], c.kind))),
    );

  const runBulk = (b: NonNullable<ListDef['bulk']>[number]) => {
    if (b.form) return setBulkForm(b);
    const go = async () => {
      try {
        if (b.remove) await m.remove.mutateAsync(selected);
        else if (b.patch) await m.bulk.mutateAsync({ ids: selected, patch: typeof b.patch === 'function' ? b.patch(selected) : b.patch });
        b.onRun?.(selected, rows.filter((r) => selected.includes(r.id)));
        toast(`${b.label}: ${selected.length} шт.`);
        setSelected([]);
      } catch (e) {
        toast(errorText(e));
      }
    };
    if (b.confirm || b.remove) setConfirm({ label: b.confirm ?? `Удалить выбранные записи (${selected.length})?`, run: go });
    else go();
  };

  // «сумма» в счётчике — по первой денежной колонке с итогом (не по количеству)
  const sumCol = def.columns.find((c) => c.total && c.kind === 'money');
  return (
    <div className="page">
      <PageHeader title={def.title} sub={def.sub}>
        {def.extraButtons?.map((b) =>
          b.items ? (
            <Dropdown key={b.label} label={b.label} items={b.items.map((i) => ({ label: i.label, onClick: () => (i.onClick ? i.onClick(rows, selected) : i.href ? nav(i.href) : toast(i.label)) }))} right />
          ) : (
            <button key={b.label} className="btn" onClick={() => (b.onClick ? b.onClick(rows, selected) : b.href ? nav(b.href) : toast(b.label))}>
              {b.label}
            </button>
          ),
        )}
        {def.importExcel && (
          <button className="btn" onClick={() => setImporting(true)}>
            <Upload size={16} /> Импорт
          </button>
        )}
        <button className="btn" onClick={exportExcel}>
          <Download size={16} /> Excel
        </button>
        {createDef && (
          <button className="btn primary" onClick={() => setForm('new')}>
            <Plus size={16} /> {def.createLabel ?? 'Добавить'}
          </button>
        )}
        {createHref && def.createMenu && (
          <SplitButton icon={<Plus size={16} />} label={def.createLabel ?? (def.create as any).label ?? 'Добавить'} onClick={() => nav(createHref)} items={def.createMenu.map((i) => ({ label: i.label, onClick: () => nav(i.href) }))} />
        )}
        {createHref && !def.createMenu && (
          <Link className="btn primary" to={createHref}>
            <Plus size={16} /> {def.createLabel ?? (def.create as any).label ?? 'Добавить'}
          </Link>
        )}
      </PageHeader>

      {def.note}

      {def.kpis && (
        <div className="grid-kpi">
          {def.kpis(rows).map((k) => (
            <Kpi key={k.label} {...k} />
          ))}
        </div>
      )}

      {(def.filters?.length || def.dateField) && (
        <div className="card">
          <div className="filters">
            {def.dateField && (
              <>
                <label className="field">
                  Период с
                  <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label className="field">
                  по
                  <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
                </label>
              </>
            )}
            {def.filters?.map((f) => (
              <div key={f.key} className="field">
                {f.label}
                <MultiSelect label="Все" single={f.type === 'single'} options={filterOptions(f.key, f.options)} value={filters[f.key] ?? []} onChange={(v) => setFilters((s) => ({ ...s, [f.key]: v }))} />
              </div>
            ))}
            <div className="actions">
              <button className="btn primary" onClick={() => setApplied(filters)}>
                Применить
              </button>
              <button
                className="btn"
                onClick={() => {
                  setFilters({});
                  setApplied({});
                  setFrom('');
                  setTo('');
                }}
              >
                Сбросить
              </button>
            </div>
          </div>
        </div>
      )}

      {selected.length > 0 && def.bulk && (
        <div className="bulkbar">
          <strong>Выбрано: {selected.length}</strong>
          {def.selectionSummary && <span>{def.selectionSummary(rows.filter((r) => selected.includes(r.id)))}</span>}
          {def.bulk.map((b) => (
            <button key={b.label} className="btn sm" onClick={() => runBulk(b)}>
              {b.label}
            </button>
          ))}
          <button className="btn sm ghost" onClick={() => setSelected([])}>
            Снять выделение
          </button>
        </div>
      )}

      <div className="card">
        {(def.tabs || def.activeToggle) && (
          <div style={{ padding: '0 12px' }}>
            <Tabs tabs={def.activeToggle ? ['Активные', 'Неактивные'] : def.tabs!.map((t) => t.title)} value={tab} onChange={setTab} />
          </div>
        )}
        {def.search !== false && (
          <div className="toolbar">
            <div style={{ position: 'relative', flex: '1 1 260px', maxWidth: 360 }}>
              <Search size={16} style={{ position: 'absolute', left: 10, top: 11, color: '#8b92a1' }} />
              <input className="input" style={{ paddingLeft: 32 }} placeholder="Быстрый поиск" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Быстрый поиск" />
            </div>
            <button className="btn" onClick={() => setColsOpen(true)} aria-label="Настройка столбцов" title="Настройка столбцов">
              <Columns3 size={16} /> Столбцы · {colApi.visibleColumns.length}/{def.columns.length}
            </button>
            <span className="muted small">
              Найдено: {rows.length}
              {sumCol && ` · сумма ${money(rows.reduce((s, r) => s + (Number(r[sumCol.key]) || 0), 0))}`}
            </span>
          </div>
        )}
        <DataTable
          managedColumns
          columns={colApi.visibleColumns}
          rows={rows}
          selectable={!!def.bulk}
          selected={selected}
          onSelect={setSelected}
          pageSize={def.pageSize}
          onRowClick={def.rowLink ? (r) => nav(def.rowLink!(r)) : def.detail ? (r) => setDetailRow(r) : def.editable && createDef ? (r) => setForm(r) : undefined}
        />
      </div>

      {colsOpen && <ColumnSettingsModal columns={def.columns} api={colApi} onClose={() => setColsOpen(false)} />}

      {form && createDef && (
        <FormModal
          def={{ ...createDef, title: form === 'new' ? createDef.title : `${createDef.title}: изменить` }}
          initial={form === 'new' ? undefined : form}
          onClose={() => setForm(null)}
          onSave={async (v, more) => {
            try {
              if (form === 'new') {
                const row = await m.create.mutateAsync({ ...v, createdAt: new Date().toISOString() });
                def.afterCreate?.(row);
              } else await m.update.mutateAsync({ id: form.id, patch: v });
              toast('Сохранено');
              if (!more) setForm(null);
            } catch (e) {
              toast(errorText(e));
            }
          }}
        />
      )}
      {importing && (
        <ImportModal
          title={def.title}
          onClose={() => setImporting(false)}
          spec={def.importServer && isServerMode() ? { headers: [], server: def.importServer } : def.importSpec ?? (createDef ? importSpecFromFields(createDef.fields ?? createDef.tabs!.flatMap((t) => t.fields), (v) => m.create.mutate({ active: true, ...v, createdAt: new Date().toISOString() })) : { headers: def.columns.map((c) => c.title) })}
        />
      )}
      {detailRow && def.detail?.(detailRow, () => setDetailRow(null))}
      {bulkForm && (
        <FormModal
          def={{ title: `${bulkForm.label}: ${selected.length} шт.`, fields: bulkForm.form! }}
          onClose={() => setBulkForm(null)}
          onSave={async (v) => {
            const patch = bulkForm.patchFrom ? bulkForm.patchFrom(v) : v;
            try {
              if (Object.keys(patch).length) await m.bulk.mutateAsync({ ids: selected, patch });
              bulkForm.onRun?.(selected, rows.filter((r) => selected.includes(r.id)), v);
              toast(`${bulkForm.label}: ${selected.length} шт.`);
              setBulkForm(null);
              setSelected([]);
            } catch (e) {
              toast(errorText(e));
            }
          }}
        />
      )}
      {confirm && (
        <Modal
          title="Подтверждение"
          onClose={() => setConfirm(null)}
          footer={
            <>
              <button className="btn" onClick={() => setConfirm(null)}>
                Отмена
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  confirm.run();
                  setConfirm(null);
                }}
              >
                Да
              </button>
            </>
          }
        >
          {confirm.label}
        </Modal>
      )}
    </div>
  );
}
