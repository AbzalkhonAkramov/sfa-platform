import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp, Columns3 } from 'lucide-react';
import type { Column, Row } from './types';
import { Badge } from './ui';
import { ColumnSettingsModal, useColumnSettings } from './ColumnSettings';
import { date, dateTime, money } from '@/format';

export function cellValue(col: Column, row: Row) {
  const v = row[col.key];
  if (col.render) return col.render(row);
  let out: React.ReactNode;
  switch (col.kind) {
    case 'money':
    case 'number':
      out = <span className={Number(v) < 0 ? 'danger' : ''}>{money(v)}</span>;
      break;
    case 'percent':
      out = v == null || v === '' ? '' : `${v}%`;
      break;
    case 'date':
      out = date(v);
      break;
    case 'datetime':
      out = dateTime(v);
      break;
    case 'status':
      out = v ? <Badge>{String(v)}</Badge> : '';
      break;
    case 'bool':
      out = v === true || v === 'Да' ? <Badge color="green">Да</Badge> : <span className="muted">—</span>;
      break;
    default:
      out = v == null ? '' : String(v);
  }
  if (col.link) return <Link to={col.link(row)}>{out}</Link>;
  return out;
}

const isNum = (c: Column) => c.kind === 'money' || c.kind === 'number' || c.kind === 'percent';

export function DataTable({
  columns,
  rows,
  selectable,
  selected,
  onSelect,
  pageSize = 20,
  onRowClick,
  footer = true,
  managedColumns = false,
}: {
  columns: Column[];
  rows: Row[];
  selectable?: boolean;
  selected?: string[];
  onSelect?: (ids: string[]) => void;
  pageSize?: number;
  onRowClick?: (r: Row) => void;
  footer?: boolean;
  /** колонки уже отфильтрованы/упорядочены снаружи (ListPage + «Настройка столбцов») */
  managedColumns?: boolean;
}) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(pageSize);
  const colApi = useColumnSettings(undefined, columns);
  const [colsOpen, setColsOpen] = useState(false);
  const cols = managedColumns ? columns : colApi.visibleColumns;

  const sorted = useMemo(() => {
    if (!sort) return rows;
    return [...rows].sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * sort.dir;
      return String(x ?? '').localeCompare(String(y ?? ''), 'ru') * sort.dir;
    });
  }, [rows, sort]);
  const pages = Math.max(1, Math.ceil(sorted.length / size));
  const cur = Math.min(page, pages - 1);
  const pageRows = sorted.slice(cur * size, cur * size + size);
  const sel = selected ?? [];
  const allOnPage = pageRows.length > 0 && pageRows.every((r) => sel.includes(r.id));
  const hasTotals = cols.some((c) => c.total);

  const pageButtons = () => {
    const out: number[] = [];
    for (let i = Math.max(0, cur - 2); i <= Math.min(pages - 1, cur + 2); i++) out.push(i);
    return out;
  };

  return (
    <div>
      <div className="table-wrap">
        <table className="tbl">
          <thead>
            <tr>
              {selectable && (
                <th className="w-check">
                  <input
                    type="checkbox"
                    aria-label="Выбрать все на странице"
                    checked={allOnPage}
                    onChange={() =>
                      onSelect?.(allOnPage ? sel.filter((id) => !pageRows.some((r) => r.id === id)) : [...new Set([...sel, ...pageRows.map((r) => r.id)])])
                    }
                  />
                </th>
              )}
              {cols.map((c) => (
                <th
                  key={c.key}
                  className={`sortable ${isNum(c) ? 'r' : ''}`}
                  style={c.width ? { width: c.width } : undefined}
                  onClick={() => setSort((s) => (s?.key === c.key ? (s.dir === 1 ? { key: c.key, dir: -1 } : null) : { key: c.key, dir: 1 }))}
                >
                  {c.title}
                  {sort?.key === c.key && (sort.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pageRows.map((r) => (
              <tr key={r.id} onClick={onRowClick ? () => onRowClick(r) : undefined} style={onRowClick ? { cursor: 'pointer' } : undefined}>
                {selectable && (
                  <td className="w-check" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label="Выбрать строку"
                      checked={sel.includes(r.id)}
                      onChange={() => onSelect?.(sel.includes(r.id) ? sel.filter((x) => x !== r.id) : [...sel, r.id])}
                    />
                  </td>
                )}
                {cols.map((c) => (
                  <td key={c.key} className={isNum(c) ? 'r' : ''}>
                    {cellValue(c, r)}
                  </td>
                ))}
              </tr>
            ))}
            {!pageRows.length && (
              <tr>
                <td colSpan={cols.length + (selectable ? 1 : 0)} className="c muted" style={{ padding: 40 }}>
                  Нет данных
                </td>
              </tr>
            )}
          </tbody>
          {hasTotals && rows.length > 0 && (
            <tfoot>
              <tr>
                {selectable && <td />}
                {cols.map((c, i) => (
                  <td key={c.key} className={isNum(c) ? 'r' : ''}>
                    {c.total ? money(rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0)) : i === 0 ? 'Итого' : ''}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {footer && (
        <div className="tbl-foot">
          <div className="row">
            <span>
              {sorted.length ? `${cur * size + 1}–${Math.min(sorted.length, cur * size + size)} из ${sorted.length}` : '0 записей'}
            </span>
            <select className="select" style={{ width: 80, height: 32 }} value={size} onChange={(e) => (setSize(Number(e.target.value)), setPage(0))} aria-label="Строк на странице">
              {[10, 20, 50, 100].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
            {!managedColumns && (
              <button className="btn sm" type="button" onClick={() => setColsOpen(true)}>
                <Columns3 size={14} /> Колонки
              </button>
            )}
          </div>
          {pages > 1 && (
            <div className="pager">
              <button disabled={cur === 0} onClick={() => setPage(cur - 1)} aria-label="Предыдущая">
                ‹
              </button>
              {pageButtons().map((p) => (
                <button key={p} className={p === cur ? 'cur' : ''} onClick={() => setPage(p)}>
                  {p + 1}
                </button>
              ))}
              <button disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)} aria-label="Следующая">
                ›
              </button>
            </div>
          )}
        </div>
      )}
      {colsOpen && <ColumnSettingsModal columns={columns} api={colApi} onClose={() => setColsOpen(false)} />}
    </div>
  );
}
