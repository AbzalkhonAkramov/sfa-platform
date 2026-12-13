import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ModalHost, openModal } from '@/components/ModalHost';
import { useAuth } from '@/api/auth';
import { CredentialsModal, SupportChatModal, SupportPhoneModal } from './ShellModals';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { type LucideIcon, BarChart3, BookOpen, ChevronDown, CircleHelp, ClipboardCheck, KeyRound, LogOut, MapPin, MessageCircle, Phone, Rocket, Search, Settings, ShoppingCart, Store, Bell, UserCircle, Users, Wallet, Warehouse } from 'lucide-react';
import { ALL_NAV, SIDEBAR, TOP_LINKS, TOP_MENUS, USER_MENU, type NavItem } from '@/nav/menu';
import { useOutside, useToast } from '@/components/ui';
import { db } from '@/mocks/db';
import { dateTime } from '@/format';

const ICONS: Record<string, LucideIcon> = { Rocket, ShoppingCart, Warehouse, Store, Users, ClipboardCheck, Settings, BarChart3, Wallet, MapPin };

/** Hover-open state with a short close delay, so the pointer can travel from trigger to panel (как в SalesDoctor). */
function useHover(delay = 140) {
  const [open, setOpen] = useState(false);
  const t = useRef<number>();
  const enter = () => {
    window.clearTimeout(t.current);
    setOpen(true);
  };
  const leave = () => {
    window.clearTimeout(t.current);
    t.current = window.setTimeout(() => setOpen(false), delay);
  };
  useEffect(() => () => window.clearTimeout(t.current), []);
  return { open, setOpen, enter, leave };
}

const chunk = <T,>(arr: T[], n: number) => {
  const size = Math.ceil(arr.length / n);
  return Array.from({ length: n }, (_, i) => arr.slice(i * size, (i + 1) * size)).filter((c) => c.length);
};

function NavCount({ item }: { item: NavItem }) {
  const n = item.badge?.() ?? 0;
  return n > 0 ? <span className="nav-count">{n}</span> : null;
}

function PopLink({ item, onGo }: { item: NavItem; onGo: () => void }) {
  return (
    <NavLink to={item.path} end onClick={onGo}>
      <span>{item.title}</span>
      <NavCount item={item} />
    </NavLink>
  );
}

// ---------- боковое меню ----------
function RailItem({ section, active }: { section: (typeof SIDEBAR)[number]; active: boolean }) {
  const h = useHover();
  const nav = useNavigate();
  const btn = useRef<HTMLButtonElement>(null);
  const [top, setTop] = useState(0);
  const Icon = ICONS[section.icon];
  const isSettings = section.key === 'settings';
  const cols = chunk(section.items, section.items.length > 6 ? 2 : 1);
  const pending = section.items.reduce((s, i) => s + (i.badge?.() ?? 0), 0);

  const show = () => {
    if (isSettings) return;
    const r = btn.current!.getBoundingClientRect();
    const estimated = Math.ceil(section.items.length / cols.length) * 37 + 16;
    setTop(Math.max(8, Math.min(r.top, window.innerHeight - estimated - 8)));
    h.enter();
  };
  return (
    <div onMouseEnter={show} onMouseLeave={h.leave}>
      <button
        ref={btn}
        className={`rail-item ${h.open ? 'open' : ''} ${active ? 'active' : ''}`}
        onClick={() => (isSettings ? nav('/settings/company') : h.open ? h.setOpen(false) : show())}
        aria-expanded={isSettings ? undefined : h.open}
        aria-haspopup={isSettings ? undefined : 'menu'}
      >
        <Icon size={22} />
        {section.title}
        {pending > 0 && <span className="rail-dot" aria-label={`требует внимания: ${pending}`} />}
      </button>
      {h.open && (
        <div className="nav-pop side" style={{ top, gridTemplateColumns: `repeat(${cols.length}, 240px)` }} role="menu" aria-label={section.title}>
          {cols.map((c, i) => (
            <div key={i} className="nav-col">
              {c.map((it) => (
                <PopLink key={it.path} item={it} onGo={() => h.setOpen(false)} />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- верхнее мега-меню ----------
function TopMenu({ title, icon, items, cols = 1 }: (typeof TOP_MENUS)[number]) {
  const h = useHover();
  const loc = useLocation();
  const Icon = ICONS[icon];
  const active = items.some((i) => loc.pathname === i.path);
  const grouped = items.some((i) => i.group);
  const columns: { title?: string; items: NavItem[] }[] = grouped
    ? [...new Set(items.map((i) => i.group!))].sort((a, b) => Number(a === 'Прочие') - Number(b === 'Прочие')).map((g) => ({ title: g, items: items.filter((i) => i.group === g) }))
    : chunk(items, cols).map((c) => ({ items: c }));
  return (
    <div className="dropdown" onMouseEnter={h.enter} onMouseLeave={h.leave}>
      <button className={`tb ${active || h.open ? 'active' : ''}`} onClick={() => h.setOpen((o) => !o)} aria-expanded={h.open} aria-haspopup="menu">
        <Icon size={16} />
        {title}
        <ChevronDown size={14} />
      </button>
      {h.open && (
        <div className="nav-pop mega" style={{ gridTemplateColumns: `repeat(${columns.length}, ${columns.length > 1 ? 250 : 200}px)` }} role="menu" aria-label={title}>
          {columns.map((c, i) => (
            <div key={i} className="nav-col">
              {c.title && <h6>{c.title}</h6>}
              {c.items.map((it) => (
                <PopLink key={it.path} item={it} onGo={() => h.setOpen(false)} />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Правые иконки: колокольчик, помощь, пользователь — тоже по наведению. */
function HoverPanel({ trigger, label, children, width = 260 }: { trigger: ReactNode; label: string; children: (close: () => void) => ReactNode; width?: number }) {
  const h = useHover();
  return (
    <div className="dropdown" onMouseEnter={h.enter} onMouseLeave={h.leave}>
      <button className={`tb ${h.open ? 'active' : ''}`} onClick={() => h.setOpen((o) => !o)} aria-expanded={h.open} aria-haspopup="menu" aria-label={label}>
        {trigger}
      </button>
      {h.open && (
        <div className="nav-pop mega right" style={{ width, display: 'block' }} role="menu" aria-label={label}>
          {children(() => h.setOpen(false))}
        </div>
      )}
    </div>
  );
}

function PageSearch() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const ref = useOutside<HTMLDivElement>(open, () => setOpen(false));
  const nav = useNavigate();
  const hits = q ? ALL_NAV.filter((n) => n.title.toLowerCase().includes(q.toLowerCase())).slice(0, 12) : [];
  return (
    <div className="dropdown" ref={ref}>
      <div style={{ position: 'relative' }}>
        <Search size={15} style={{ position: 'absolute', left: 10, top: 10, color: '#8b92a1' }} />
        <input
          className="input"
          style={{ height: 34, width: 220, paddingLeft: 30, background: '#1c2230', borderColor: '#2a3142', color: '#fff' }}
          placeholder="Найти страницу"
          value={q}
          onFocus={() => setOpen(true)}
          onChange={(e) => (setQ(e.target.value), setOpen(true))}
          onKeyDown={(e) => e.key === 'Enter' && hits[0] && (nav(hits[0].path), setQ(''), setOpen(false))}
          aria-label="Найти страницу"
        />
      </div>
      {open && hits.length > 0 && (
        <div className="nav-pop mega right" style={{ width: 300, display: 'block' }}>
          {hits.map((h) => (
            <Link key={h.path} to={h.path} onClick={() => (setQ(''), setOpen(false))}>
              {h.title}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function readLang() {
  try {
    return localStorage.getItem('agentify.lang') ?? 'ru';
  } catch {
    return 'ru';
  }
}

export function AppShell({ children }: { children: ReactNode }) {
  const loc = useLocation();
  const toast = useToast();
  const auth = useAuth();
  const navTo = useNavigate();
  const [lang, setLang] = useState(readLang);
  const activeSec = SIDEBAR.find((s) => (s.key === 'settings' ? loc.pathname.startsWith('/settings') : s.items.some((i) => loc.pathname === i.path || loc.pathname.startsWith(i.path + '/'))));
  const notes = db.notifications;

  return (
    <div className="shell">
      <nav className="rail" aria-label="Разделы">
        <Link to="/dashboard" className="rail-logo" aria-label="Agentify — на главную">
          A
        </Link>
        {SIDEBAR.map((s) => (
          <RailItem key={s.key} section={s} active={activeSec?.key === s.key} />
        ))}
      </nav>
      <div className="main">
        <header className="topbar">
          {TOP_LINKS.map((l) => (
            <NavLink key={l.path} to={l.path} end>
              {l.title}
            </NavLink>
          ))}
          {TOP_MENUS.map((m) => (
            <TopMenu key={m.title} {...m} />
          ))}
          <div className="spacer" />
          <PageSearch />

          <HoverPanel
            label={`Уведомления: ${notes.length}`}
            width={340}
            trigger={
              <span style={{ position: 'relative', display: 'flex' }}>
                <Bell size={18} />
                {notes.length > 0 && <span className="nav-count top">{notes.length}</span>}
              </span>
            }
          >
            {(close) => (
              <>
                {notes.map((n) => (
                  <Link key={n.id} to={n.kind === 'Заказы' ? '/orders' : n.kind === 'Касса' ? '/finance/approval' : '/clients/pending'} className="note" onClick={close}>
                    <span className="note-dot" />
                    <span>
                      <strong>{n.kind}</strong>
                      <span className="note-text">{n.text}</span>
                      <span className="note-time">{dateTime(n.date)}</span>
                    </span>
                  </Link>
                ))}
                <div className="nav-sep" />
                <Link to="/notifications" onClick={close}>
                  Центр уведомлений
                </Link>
              </>
            )}
          </HoverPanel>

          <HoverPanel label="Помощь" trigger={<><CircleHelp size={18} /><ChevronDown size={14} /></>}>
            {(close) => (
              <>
                <button onClick={() => (openModal((c) => <SupportPhoneModal onClose={c} />), close())}>
                  <Phone size={15} /> Телефон поддержки
                </button>
                <button onClick={() => (openModal((c) => <SupportChatModal onClose={c} />), close())}>
                  <MessageCircle size={15} /> Чат поддержки
                </button>
                <Link to="/settings/knowledge" onClick={close}>
                  <BookOpen size={15} /> База знаний и видеоуроки
                </Link>
              </>
            )}
          </HoverPanel>

          <HoverPanel label="Меню пользователя" trigger={<><UserCircle size={20} /><ChevronDown size={14} /></>}>
            {(close) => (
              <>
                <h6>{auth.me ? `${auth.me.full_name} · ${auth.me.role_name}` : 'Демо-режим'}</h6>
                <div style={{ padding: '4px 8px 8px' }}>
                  <select
                    className="select"
                    style={{ height: 32, background: 'rgba(255,255,255,.08)', color: '#fff', borderColor: 'rgba(255,255,255,.15)' }}
                    value={lang}
                    aria-label="Язык интерфейса"
                    onChange={(e) => {
                      setLang(e.target.value);
                      try {
                        localStorage.setItem('agentify.lang', e.target.value);
                      } catch {
                        /* недоступно — язык просто не запомнится */
                      }
                      if (e.target.value === 'uz') toast('Узбекский перевод появится на этапе локализации');
                    }}
                  >
                    <option value="ru">Русский</option>
                    <option value="uz">Oʻzbekcha</option>
                  </select>
                </div>
                <button onClick={() => (auth.mode === 'server' ? navTo('/change-password') : openModal((c) => <CredentialsModal onClose={c} />), close())}>
                  <KeyRound size={15} /> Логин и пароль
                </button>
                {USER_MENU.filter((u) => u.path !== '/notifications').map((u) => (
                  <Link key={u.path} to={u.path} onClick={close}>
                    {u.title}
                  </Link>
                ))}
                <div className="nav-sep" />
                <Link to="/login" onClick={(e) => { close(); if (auth.mode === 'server') { e.preventDefault(); auth.logout().then(() => navTo('/login')); } }}>
                  <LogOut size={15} /> Выход
                </Link>
              </>
            )}
          </HoverPanel>
        </header>
        <main className="content">{children}</main>
        <ModalHost />
      </div>
    </div>
  );
}
