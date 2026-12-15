import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/api/auth';
import { errorText, http } from '@/api/http';

function Frame({ children, onSubmit }: { children: React.ReactNode; onSubmit: (e: FormEvent) => void }) {
  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--nav)', padding: 16 }}>
      <form className="card card-pad" style={{ width: 380, maxWidth: '100%', display: 'flex', flexDirection: 'column', gap: 14 }} onSubmit={onSubmit}>
        <div className="row">
          <span className="rail-logo" style={{ margin: 0 }}>A</span>
          <h1 style={{ fontSize: 22 }}>Agentify</h1>
        </div>
        {children}
      </form>
    </div>
  );
}

export function LoginPage() {
  const { mode, me, login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const [l, setL] = useState('');
  const [p, setP] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const to = (loc.state as { from?: string } | null)?.from ?? '/dashboard';
  if (mode === 'server' && me) return <Navigate to={me.must_change_password ? '/change-password' : to} replace />;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (mode !== 'server') return nav('/dashboard');
    setBusy(true);
    setErr('');
    try {
      const m = await login(l, p);
      nav(m.must_change_password ? '/change-password' : to, { replace: true });
    } catch (x) {
      setErr(errorText(x));
      setP('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Frame onSubmit={submit}>
      <label className="field">
        Логин
        <input className="input" autoComplete="username" required value={l} onChange={(e) => setL(e.target.value)} autoFocus />
      </label>
      <label className="field">
        Пароль
        <input className="input" type="password" autoComplete="current-password" required value={p} onChange={(e) => setP(e.target.value)} />
      </label>
      {err && (
        <div className="alert warn" role="alert">
          {err}
        </div>
      )}
      <button className="btn primary" type="submit" disabled={busy || mode === 'loading'}>
        {busy ? 'Вход…' : 'Войти'}
      </button>
      {mode === 'demo' && <span className="small muted">Демо-режим: сервер не запущен, вход без проверки, данные вымышленные.</span>}
    </Frame>
  );
}

export function ChangePasswordPage() {
  const { me, reloadMe, logout } = useAuth();
  const nav = useNavigate();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [rep, setRep] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!me) return <Navigate to="/login" replace />;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== rep) return setErr('Пароли не совпадают');
    setBusy(true);
    setErr('');
    try {
      await http('/auth/change-password', { method: 'POST', json: { current_password: cur, new_password: next } });
      await reloadMe();
      nav('/dashboard', { replace: true });
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Frame onSubmit={submit}>
      <div>
        <strong>Смените пароль</strong>
        <div className="small muted">{me.must_change_password ? 'Вы вошли по временному паролю. Придумайте свой: не короче 8 символов, буквы и цифры.' : 'Не короче 8 символов, буквы и цифры.'}</div>
      </div>
      <input hidden autoComplete="username" value={me.login} readOnly />
      <label className="field">
        Текущий (временный) пароль
        <input className="input" type="password" autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} />
      </label>
      <label className="field">
        Новый пароль
        <input className="input" type="password" autoComplete="new-password" required minLength={8} value={next} onChange={(e) => setNext(e.target.value)} />
      </label>
      <label className="field">
        Повторите новый пароль
        <input className="input" type="password" autoComplete="new-password" required value={rep} onChange={(e) => setRep(e.target.value)} />
      </label>
      {err && (
        <div className="alert warn" role="alert">
          {err}
        </div>
      )}
      <button className="btn primary" type="submit" disabled={busy}>
        Сохранить и войти
      </button>
      <button className="btn ghost" type="button" onClick={() => logout().then(() => nav('/login'))}>
        Выйти
      </button>
    </Frame>
  );
}

/** Пропускает в кабинет только после входа (в режиме сервера). */
export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { mode, me } = useAuth();
  const loc = useLocation();
  if (mode === 'loading') return <div className="empty" style={{ padding: 48 }}>Загрузка…</div>;
  if (mode === 'server' && !me) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  if (mode === 'server' && me?.must_change_password) return <Navigate to="/change-password" replace />;
  return <>{children}</>;
}
