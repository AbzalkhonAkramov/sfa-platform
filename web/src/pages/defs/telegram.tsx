// Серверный режим: панель Telegram-бота на странице «Интеграции».
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DataTable } from '@/components/DataTable';
import { Badge, Kpi, MultiSelect, useToast } from '@/components/ui';
import { TelegramLinkModal } from '@/components/TelegramLink';
import { db, type Row } from '@/mocks/db';
import { errorText } from '@/api/http';
import { TG_EVENT, TG_STATUS, tgApi, type PartyType } from '@/api/telegram';

const EMP_COLLS = ['agents', 'supervisors', 'expeditors', 'merchandisers', 'cashiers', 'storekeepers'];

function partyName(type: PartyType | null, id: string | null): string {
  if (!type || !id) return '—';
  if (type === 'client') return (db.clients ?? []).find((c: Row) => c.id === id)?.name ?? '—';
  for (const k of EMP_COLLS) {
    const e = (db[k] ?? []).find((x: Row) => x.id === id);
    if (e) return e.name;
  }
  return '—';
}

export function ServerTelegramPanel() {
  const toast = useToast();
  const qc = useQueryClient();
  const st = useQuery({ queryKey: ['tg-status'], queryFn: tgApi.status, refetchInterval: 15000 });
  const msgs = useQuery({ queryKey: ['tg-messages'], queryFn: tgApi.messages, refetchInterval: 15000, enabled: !!st.data });
  const staff = useQuery({ queryKey: ['tg-bindings', 'employee'], queryFn: () => tgApi.bindings('employee'), enabled: !!st.data });
  const [pick, setPick] = useState<string[]>([]);
  const [open, setOpen] = useState<{ id: string; name: string } | null>(null);
  const employees = useMemo(() => EMP_COLLS.flatMap((k) => (db[k] ?? []) as Row[]).filter((e) => e.active !== false), [st.data]);
  const s = st.data;
  const retry = async (id: string) => {
    try {
      await tgApi.retry(id);
      qc.invalidateQueries({ queryKey: ['tg-messages'] });
      qc.invalidateQueries({ queryKey: ['tg-status'] });
      toast('Сообщение снова в очереди');
    } catch (e) {
      toast(errorText(e));
    }
  };
  const staffRows = (staff.data ?? []).map((b) => ({ id: b.id, name: partyName('employee', b.party_id), partyId: b.party_id, chat: [b.first_name, b.username && `@${b.username}`].filter(Boolean).join(' · '), date: b.created_at }));
  return (
    <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <strong>Telegram-бот</strong>
        {s && <Badge color={s.configured ? 'green' : 'gray'}>{s.configured ? (s.username ? `@${s.username}` : 'Подключён') : 'Не настроен'}</Badge>}
      </div>
      {st.error && <div className="alert warn">{errorText(st.error)}</div>}
      {s && !s.configured && (
        <div className="alert info">
          Бот не настроен. Создайте бота у @BotFather, пропишите токен в <code>TELEGRAM_BOT_TOKEN</code> в файле <code>backend/.env</code> на сервере и запустите сервис бота
          (<code>docker compose --profile bot up -d</code>). Токен хранится только на сервере.
        </div>
      )}
      {s?.configured && (
        <>
          <div className="grid-kpi">
            <Kpi label="Клиентов подключено" value={s.bindings.client} />
            <Kpi label="Сотрудников подключено" value={s.bindings.employee} />
            <Kpi label="Отправлено за сутки" value={s.sent_24h} sub={s.pending ? `в очереди: ${s.pending}` : 'очередь пуста'} />
            <Kpi label="Ошибки отправки" value={<span className={s.failed ? 'danger' : ''}>{s.failed}</span>} />
          </div>
          {s.pending > 20 && <div className="alert warn">Сообщения копятся в очереди — проверьте, что сервис бота запущен.</div>}
          <div className="small muted">Клиентов подключают из карточки клиента (кнопка «Telegram»). Сотрудников — здесь:</div>
          <div className="row">
            <div style={{ minWidth: 300 }}>
              <MultiSelect single label="Сотрудник" options={employees.map((e) => e.name)} value={pick} onChange={setPick} />
            </div>
            <button
              className="btn primary"
              disabled={!pick.length}
              onClick={() => {
                const e = employees.find((x) => x.name === pick[0]);
                if (e) setOpen({ id: e.id, name: e.name });
              }}
            >
              Подключить сотрудника
            </button>
          </div>
          {staffRows.length > 0 && (
            <DataTable
              footer={false}
              onRowClick={(r) => setOpen({ id: r.partyId, name: r.name })}
              columns={[
                { key: 'name', title: 'Сотрудник' },
                { key: 'chat', title: 'Чат' },
                { key: 'date', title: 'Подключён', kind: 'datetime' },
              ]}
              rows={staffRows}
            />
          )}
          <strong>Журнал уведомлений</strong>
          <DataTable
            columns={[
              { key: 'date', title: 'Создано', kind: 'datetime' },
              { key: 'event', title: 'Событие' },
              { key: 'to', title: 'Кому' },
              { key: 'status', title: 'Статус', kind: 'status' },
              { key: 'error', title: 'Ошибка' },
              {
                key: 'act',
                title: '',
                render: (r) =>
                  r.raw === 'failed' ? (
                    <button className="btn sm" onClick={(e) => (e.stopPropagation(), retry(r.id))}>
                      Повторить
                    </button>
                  ) : null,
              },
            ]}
            rows={(msgs.data ?? []).map((m) => ({
              id: m.id,
              date: m.created_at,
              event: TG_EVENT[m.event] ?? m.event,
              to: partyName(m.party_type, m.party_id),
              status: TG_STATUS[m.status],
              raw: m.status,
              error: m.error ?? '',
            }))}
          />
        </>
      )}
      {open && <TelegramLinkModal partyType="employee" partyId={open.id} name={open.name} onClose={() => setOpen(null)} />}
    </div>
  );
}
