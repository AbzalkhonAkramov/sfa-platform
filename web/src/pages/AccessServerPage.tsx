// «Контроль доступа» с сервера: права роли по дереву /api/access/permissions.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PageHeader, useToast } from '@/components/ui';
import { errorText, http } from '@/api/http';

type Node = { code: string; name: string; children: Node[] };
type RoleRow = { code: string; name: string; users: number };

export function AccessServerPage() {
  const toast = useToast();
  const qc = useQueryClient();
  const roles = useQuery({ queryKey: ['access', 'roles'], queryFn: () => http<RoleRow[]>('/access/roles') });
  const tree = useQuery({ queryKey: ['access', 'tree'], queryFn: () => http<Node[]>('/access/permissions') });
  const [role, setRole] = useState('manager');
  const perms = useQuery({ queryKey: ['access', 'role', role], queryFn: () => http<{ permissions: string[] }>(`/access/roles/${role}/permissions`) });
  const [on, setOn] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  useEffect(() => setOn(new Set(perms.data?.permissions ?? [])), [perms.data]);
  const saved = new Set(perms.data?.permissions ?? []);
  const dirty = on.size !== saved.size || [...on].some((c) => !saved.has(c));
  const fixed = role === 'admin';
  const toggle = (codes: string[], v: boolean) =>
    setOn((s) => {
      const n = new Set(s);
      codes.forEach((c) => (v ? n.add(c) : n.delete(c)));
      return n;
    });
  const save = async () => {
    setSaving(true);
    try {
      await http(`/access/roles/${role}/permissions`, { method: 'PUT', json: { permissions: [...on] } });
      await qc.invalidateQueries({ queryKey: ['access', 'role', role] });
      toast('Права сохранены');
    } catch (e) {
      toast(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  if (roles.error || tree.error) return <div className="page"><div className="alert warn">{errorText(roles.error ?? tree.error)}</div></div>;
  return (
    <div className="page">
      <PageHeader title="Контроль доступа" sub="Права роли. Изменения применяются сразу, у администратора — все права.">
        <button className="btn" disabled={!dirty || saving} onClick={() => setOn(new Set(saved))}>
          Отменить изменения
        </button>
        <button className="btn primary" disabled={!dirty || saving || fixed} onClick={save}>
          Сохранить
        </button>
      </PageHeader>
      <div className="settings">
        <nav className="settings-nav" style={{ width: 220 }} aria-label="Роли">
          {(roles.data ?? []).map((r) => (
            <a
              key={r.code}
              href="#"
              className={r.code === role ? 'active' : ''}
              onClick={(e) => {
                e.preventDefault();
                if (dirty && !window.confirm('Есть несохранённые изменения. Перейти без сохранения?')) return;
                setRole(r.code);
              }}
            >
              {r.name} <span className="muted small">· {r.users}</span>
            </a>
          ))}
        </nav>
        <div className="settings-body">
          {fixed && <div className="alert info">У администратора всегда все права.</div>}
          <div className="grid-2">
            {(tree.data ?? []).map((g) => {
              const codes = g.children.map((c) => c.code);
              return (
                <div key={g.code} className="card">
                  <div className="card-head">
                    <h2>{g.name}</h2>
                    <label className="row small">
                      <input type="checkbox" disabled={fixed} checked={codes.every((c) => on.has(c))} onChange={(e) => toggle(codes, e.target.checked)} /> все
                    </label>
                  </div>
                  <div className="card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {g.children.map((c) => (
                      <label key={c.code} className="row">
                        <input type="checkbox" disabled={fixed} checked={on.has(c.code)} onChange={(e) => toggle([c.code], e.target.checked)} /> {c.name}
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
