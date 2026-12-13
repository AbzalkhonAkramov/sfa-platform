import { useMemo, useState } from 'react';
import { GripVertical, Search } from 'lucide-react';
import type { Column } from './types';
import { Modal } from './ui';

/** Настройка столбцов таблицы: какие видны, в каком порядке и по каким ищет «Быстрый поиск». Хранится в браузере. */
export type ColumnState = { order: string[]; visible: string[]; search: string[] };

const isSearchable = (c: Column) => !c.kind || c.kind === 'text' || c.kind === 'money' || c.kind === 'number';
export const defaultColumnState = (columns: Column[]): ColumnState => ({
  order: columns.map((c) => c.key),
  visible: columns.filter((c) => !c.hidden).map((c) => c.key),
  search: columns.filter((c) => !c.hidden && isSearchable(c)).map((c) => c.key),
});

const KEY = (id: string) => `agentify.cols.${id}`;
function load(id: string | undefined, columns: Column[]): ColumnState {
  const def = defaultColumnState(columns);
  if (!id) return def;
  try {
    const raw = localStorage.getItem(KEY(id));
    if (!raw) return def;
    const s = JSON.parse(raw) as ColumnState;
    const keys = new Set(columns.map((c) => c.key));
    const order = [...s.order.filter((k) => keys.has(k)), ...def.order.filter((k) => !s.order.includes(k))];
    return { order, visible: s.visible.filter((k) => keys.has(k)), search: s.search.filter((k) => keys.has(k)) };
  } catch {
    return def;
  }
}

export function useColumnSettings(id: string | undefined, columns: Column[]) {
  const [state, setState] = useState<ColumnState>(() => load(id, columns));
  const save = (s: ColumnState) => {
    setState(s);
    if (!id) return;
    try {
      localStorage.setItem(KEY(id), JSON.stringify(s));
    } catch {
      /* хранилище недоступно — настройка действует до перезагрузки */
    }
  };
  const byKey = useMemo(() => new Map(columns.map((c) => [c.key, c])), [columns]);
  const visibleColumns = state.order.filter((k) => state.visible.includes(k)).map((k) => byKey.get(k)!).filter(Boolean);
  return { state, save, reset: () => save(defaultColumnState(columns)), visibleColumns, searchKeys: state.search.filter((k) => state.visible.includes(k)) };
}

export type ColumnSettingsApi = ReturnType<typeof useColumnSettings>;

export function ColumnSettingsModal({ columns, api, onClose }: { columns: Column[]; api: ColumnSettingsApi; onClose: () => void }) {
  const { state, save, reset } = api;
  const [q, setQ] = useState('');
  const [drag, setDrag] = useState<string | null>(null);
  const title = (k: string) => columns.find((c) => c.key === k)?.title ?? k;
  const available = [...columns].sort((a, b) => a.title.localeCompare(b.title, 'ru')).filter((c) => c.title.toLowerCase().includes(q.toLowerCase()));
  const visibleOrdered = state.order.filter((k) => state.visible.includes(k));

  const toggleVisible = (k: string) => {
    const on = state.visible.includes(k);
    const c = columns.find((x) => x.key === k)!;
    save({
      ...state,
      visible: on ? state.visible.filter((x) => x !== k) : [...state.visible, k],
      // новая колонка встаёт в конец видимых и сразу участвует в поиске, если это текст/число
      order: on ? state.order : [...state.order.filter((x) => x !== k), k],
      search: on ? state.search.filter((x) => x !== k) : isSearchable(c) ? [...state.search, k] : state.search,
    });
  };
  const toggleSearch = (k: string) => save({ ...state, search: state.search.includes(k) ? state.search.filter((x) => x !== k) : [...state.search, k] });
  const move = (from: string, to: string) => {
    if (from === to) return;
    const o = state.order.filter((k) => k !== from);
    o.splice(o.indexOf(to), 0, from);
    save({ ...state, order: o });
  };
  const nudge = (k: string, dir: -1 | 1) => {
    const i = visibleOrdered.indexOf(k);
    const other = visibleOrdered[i + dir];
    if (!other) return;
    const o = [...state.order];
    const a = o.indexOf(k);
    const b = o.indexOf(other);
    [o[a], o[b]] = [o[b], o[a]];
    save({ ...state, order: o });
  };

  return (
    <Modal
      wide
      title="Настройка столбцов"
      onClose={onClose}
      footer={
        <div className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
          <button className="btn" onClick={reset}>
            Сбросить
          </button>
          <button className="btn primary" onClick={onClose}>
            Закрыть
          </button>
        </div>
      }
    >
      <p className="muted small" style={{ margin: '0 0 12px' }}>
        Покажите или скройте столбцы, перетащите их в нужном порядке и отметьте, по каким ищет «Быстрый поиск».
      </p>
      <div className="colset">
        <div className="colset-pane">
          <div className="colset-head">Доступные столбцы · {columns.length}</div>
          <div style={{ position: 'relative', padding: 8 }}>
            <Search size={15} style={{ position: 'absolute', left: 18, top: 18, color: 'var(--muted)' }} />
            <input className="input" style={{ paddingLeft: 30 }} placeholder="Поиск столбца" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск столбца" />
          </div>
          <div className="colset-list">
            {available.map((c) => (
              <label key={c.key} className="colset-row">
                <input type="checkbox" checked={state.visible.includes(c.key)} onChange={() => toggleVisible(c.key)} />
                {c.title}
              </label>
            ))}
          </div>
        </div>
        <div className="colset-pane">
          <div className="colset-head">Видимые столбцы · {visibleOrdered.length}</div>
          <div className="colset-row colset-sub">
            <span style={{ flex: 1 }}>Название</span>
            <span title="Участвует в быстром поиске">Поиск</span>
          </div>
          <div className="colset-list">
            {visibleOrdered.map((k) => (
              <div
                key={k}
                className={`colset-row ${drag === k ? 'dragging' : ''}`}
                draggable
                onDragStart={() => setDrag(k)}
                onDragEnd={() => setDrag(null)}
                onDragOver={(e) => (e.preventDefault(), drag && move(drag, k))}
              >
                <span style={{ flex: 1 }}>{title(k)}</span>
                <button type="button" className="icon-btn colset-grip" aria-label={`Переместить «${title(k)}»: стрелки вверх/вниз`} onKeyDown={(e) => (e.key === 'ArrowUp' ? (e.preventDefault(), nudge(k, -1)) : e.key === 'ArrowDown' ? (e.preventDefault(), nudge(k, 1)) : null)}>
                  <GripVertical size={16} />
                </button>
                <input type="checkbox" checked={state.search.includes(k)} onChange={() => toggleSearch(k)} aria-label={`Искать по «${title(k)}»`} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}
