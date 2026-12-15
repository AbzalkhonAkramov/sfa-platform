// Серверный режим: закрытие периодов по разделам (/api/period-closing).
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MultiSelect, PageHeader, useToast } from '@/components/ui';
import { http, errorText } from '@/api/http';
import { useAuth } from '@/api/auth';
import { dateTime } from '@/format';

type Item = { area: string; title: string; closed_through: string | null; exempt_roles: string[]; updated_at: string | null };
type RoleRow = { code: string; name: string };

export function ServerClosingPage() {
  const toast = useToast();
  const qc = useQueryClient();
  const { can } = useAuth();
  const editable = can('settings.closing');
  const q = useQuery({ queryKey: ['period-closing'], queryFn: () => http<Item[]>('/period-closing') });
  const roles = useQuery({ queryKey: ['access', 'roles'], queryFn: () => http<RoleRow[]>('/access/roles'), enabled: editable });
  const [v, setV] = useState<Item[]>([]);
  const [all, setAll] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.data) setV(q.data);
  }, [q.data]);
  const roleName = (c: string) => roles.data?.find((r) => r.code === c)?.name ?? c;
  const roleCode = (n: string) => roles.data?.find((r) => r.name === n)?.code ?? n;
  const set = (area: string, patch: Partial<Item>) => setV((s) => s.map((x) => (x.area === area ? { ...x, ...patch } : x)));
  const dirty = JSON.stringify(v) !== JSON.stringify(q.data ?? []);
  const save = async () => {
    setBusy(true);
    try {
      const out = await http<Item[]>('/period-closing', {
        method: 'PUT',
        json: { items: v.map((x) => ({ area: x.area, closed_through: x.closed_through || null, exempt_roles: x.exempt_roles })) },
      });
      qc.setQueryData(['period-closing'], out);
      toast('Закрытие периодов сохранено');
    } catch (e) {
      toast(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="page">
      <PageHeader
        title="Закрытие периодов"
        sub="Документы с датой по указанный день включительно нельзя создавать, менять, проводить и отменять. Роли из последней колонки — исключение."
      />
      {q.error && <div className="alert warn">{errorText(q.error)}</div>}
      {!editable && <div className="alert info">Только просмотр: менять закрытие может роль с правом «Закрытие периодов».</div>}
      <div className="card">
        <table className="tbl">
          <thead>
            <tr>
              <th>Раздел</th>
              <th>Закрыто по (включительно)</th>
              <th>Не действует для ролей</th>
              <th>Изменено</th>
            </tr>
          </thead>
          <tbody>
            {editable && (
              <tr>
                <td style={{ fontWeight: 700 }}>Все разделы сразу</td>
                <td>
                  <input
                    className="input"
                    type="date"
                    style={{ maxWidth: 200 }}
                    value={all}
                    aria-label="Дата закрытия для всех разделов"
                    onChange={(e) => {
                      setAll(e.target.value);
                      setV((s) => s.map((x) => ({ ...x, closed_through: e.target.value || null })));
                    }}
                  />
                </td>
                <td colSpan={2} className="small muted">
                  Подставит дату во все строки ниже
                </td>
              </tr>
            )}
            {v.map((x) => (
              <tr key={x.area}>
                <td>{x.title}</td>
                <td>
                  <div className="row">
                    <input
                      className="input"
                      type="date"
                      style={{ maxWidth: 200 }}
                      value={x.closed_through ?? ''}
                      disabled={!editable}
                      aria-label={`Дата закрытия: ${x.title}`}
                      onChange={(e) => set(x.area, { closed_through: e.target.value || null })}
                    />
                    {editable && x.closed_through && (
                      <button className="btn sm ghost" onClick={() => set(x.area, { closed_through: null })}>
                        Открыть
                      </button>
                    )}
                  </div>
                </td>
                <td style={{ minWidth: 240 }}>
                  {editable ? (
                    <MultiSelect
                      label="Нет исключений"
                      options={(roles.data ?? []).map((r) => r.name)}
                      value={x.exempt_roles.map(roleName)}
                      onChange={(names) => set(x.area, { exempt_roles: names.map(roleCode) })}
                    />
                  ) : (
                    <span className="small">{x.exempt_roles.length ? x.exempt_roles.join(', ') : '—'}</span>
                  )}
                </td>
                <td className="small muted">{x.updated_at ? dateTime(x.updated_at) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editable && (
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" disabled={!dirty || busy} onClick={() => (setV(q.data ?? []), setAll(''))}>
            Отменить изменения
          </button>
          <button className="btn primary" disabled={!dirty || busy} onClick={save}>
            Сохранить
          </button>
        </div>
      )}
    </div>
  );
}
