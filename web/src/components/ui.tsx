import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, X } from 'lucide-react';

// ---------- status badge ----------
const STATUS_COLORS: Record<string, string> = {
  'На одобрении': 'orange', Новый: 'blue', Новая: 'blue', Отгружен: 'amber', Доставлен: 'green', Возврат: 'purple', Отменён: 'gray', Отклонён: 'red',
  Подтверждён: 'green', Подтверждена: 'green', 'Не подтверждена': 'orange', 'На подтверждении': 'orange', Черновик: 'gray',
  Активный: 'green', Неактивный: 'gray', 'В работе': 'amber', Выполнена: 'green', Просрочена: 'red',
  Установлено: 'green', 'На складе': 'gray', 'В ремонте': 'orange', OK: 'green', Ошибка: 'red',
  Загружается: 'amber', 'В пути': 'blue', Завершён: 'green', Да: 'green', Нет: 'red', 'Ждёт проверки': 'orange',
};
export function Badge({ children, color }: { children: ReactNode; color?: string }) {
  const c = color ?? STATUS_COLORS[String(children)] ?? '';
  return <span className={`badge ${c}`}>{children}</span>;
}

export function PageHeader({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {children && <div className="row">{children}</div>}
    </div>
  );
}

export function Kpi({ label, value, sub, progress, color }: { label: string; value: ReactNode; sub?: ReactNode; progress?: number; color?: string }) {
  return (
    <div className="kpi" style={color ? { borderTop: `3px solid ${color}` } : undefined}>
      <div className="k-label">{label}</div>
      <div className="k-value">{value}</div>
      {progress != null && (
        <div className="bar">
          <div style={{ width: `${Math.min(100, Math.max(0, progress))}%` }} />
        </div>
      )}
      {sub && <div className="k-sub">{sub}</div>}
    </div>
  );
}

export function Tabs({ tabs, value, onChange }: { tabs: string[]; value: string; onChange: (t: string) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t} role="tab" aria-selected={t === value} className={t === value ? 'on' : ''} onClick={() => onChange(t)}>
          {t}
        </button>
      ))}
    </div>
  );
}

export function Seg({ items, value, onChange }: { items: string[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="seg">
      {items.map((i) => (
        <button key={i} className={i === value ? 'on' : ''} onClick={() => onChange(i)}>
          {i}
        </button>
      ))}
    </div>
  );
}

// ---------- click outside ----------
export function useOutside<T extends HTMLElement>(open: boolean, close: () => void) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && close();
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open, close]);
  return ref;
}

export type MenuItem = { label: string; onClick?: () => void; href?: string; sep?: boolean; icon?: ReactNode };
export function Dropdown({ label, items, primary, right, icon }: { label: ReactNode; items: MenuItem[]; primary?: boolean; right?: boolean; icon?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useOutside<HTMLDivElement>(open, () => setOpen(false));
  return (
    <div className="dropdown" ref={ref}>
      <button type="button" className={`btn ${primary ? 'primary' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {icon}
        {label}
        <ChevronDown size={16} />
      </button>
      {open && (
        <div className={`dropdown-menu ${right ? 'right' : ''}`} role="menu">
          {items.map((it, i) =>
            it.sep ? (
              <div key={i} className="sep" />
            ) : it.href ? (
              <a key={i} href={it.href} role="menuitem" onClick={() => setOpen(false)}>
                {it.icon}
                {it.label}
              </a>
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  it.onClick?.();
                }}
              >
                {it.icon}
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

// ---------- multiselect ----------
export function MultiSelect({ label, options, value, onChange, single }: { label: string; options: string[]; value: string[]; onChange: (v: string[]) => void; single?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useOutside<HTMLDivElement>(open, () => setOpen(false));
  const shown = options.filter((o) => o.toLowerCase().includes(q.toLowerCase()));
  const toggle = (o: string) => {
    if (single) {
      onChange(value[0] === o ? [] : [o]);
      setOpen(false);
    } else onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o]);
  };
  return (
    <div className="ms" ref={ref}>
      <button type="button" className="ms-btn" onClick={() => setOpen((o) => !o)} aria-label={label}>
        {value.length ? <span>{value.join(', ')}</span> : <span className="ph">{label}</span>}
        <ChevronDown size={16} color="#8b92a1" />
      </button>
      {open && (
        <div className="ms-pop">
          {options.length > 7 && (
            <input className="input" style={{ height: 32, marginBottom: 4 }} placeholder="Поиск" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          )}
          {!single && (
            <div className="ms-tools">
              <button type="button" className="btn sm ghost" onClick={() => onChange(options)}>
                Выбрать все
              </button>
              <button type="button" className="btn sm ghost" onClick={() => onChange([])}>
                Убрать все
              </button>
            </div>
          )}
          {shown.map((o) => (
            <label key={o}>
              <input type={single ? 'radio' : 'checkbox'} checked={value.includes(o)} onChange={() => toggle(o)} />
              {o}
            </label>
          ))}
          {!shown.length && <div className="muted small" style={{ padding: 8 }}>Ничего не найдено</div>}
        </div>
      )}
    </div>
  );
}

// ---------- modal ----------
export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" aria-label="Закрыть" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// ---------- toast ----------
const ToastCtx = createContext<(msg: string) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(''), 2600);
    return () => clearTimeout(t);
  }, [msg]);
  return (
    <ToastCtx.Provider value={setMsg}>
      {children}
      {msg && <div className="toast" role="status">{msg}</div>}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

export function Empty({ children = 'Нет данных' }: { children?: ReactNode }) {
  return <div className="empty">{children}</div>;
}

// ---------- меню, привязанное к кнопке (не обрезается прокруткой таблицы) ----------
export function PopMenu({ trigger, items, label, className = '' }: { trigger: ReactNode; items: MenuItem[]; label: string; className?: string }) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pos) return;
    const close = (e: Event) => {
      if (e.type === 'mousedown' && (menu.current?.contains(e.target as Node) || btn.current?.contains(e.target as Node))) return;
      setPos(null);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setPos(null);
    document.addEventListener('mousedown', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', esc);
    };
  }, [pos]);
  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (pos) return setPos(null);
    const r = btn.current!.getBoundingClientRect();
    const h = items.length * 36 + 12;
    setPos({ left: Math.min(r.left, window.innerWidth - 230), top: r.bottom + h > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4 });
  };
  return (
    <>
      <button ref={btn} type="button" className={className} onClick={toggle} aria-haspopup="menu" aria-expanded={!!pos} aria-label={label}>
        {trigger}
      </button>
      {pos && (
        <div ref={menu} className="dropdown-menu" role="menu" style={{ position: 'fixed', left: pos.left, top: pos.top, minWidth: 220 }} onClick={(e) => e.stopPropagation()}>
          {items.map((it, i) =>
            it.sep ? (
              <div key={i} className="sep" />
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                onClick={() => {
                  setPos(null);
                  it.onClick?.();
                }}
              >
                {it.icon}
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </>
  );
}

/** Кнопка с основным действием и стрелкой с дополнительными (как «Добавить заказ ▾»). */
export function SplitButton({ label, onClick, items, icon }: { label: ReactNode; onClick: () => void; items: MenuItem[]; icon?: ReactNode }) {
  return (
    <div className="split">
      <button type="button" className="btn primary" onClick={onClick}>
        {icon}
        {label}
      </button>
      <PopMenu className="btn primary split-caret" label="Другие варианты" trigger={<ChevronDown size={16} />} items={items} />
    </div>
  );
}
