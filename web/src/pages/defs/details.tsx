import { api } from '@/api/client';
// Карточки транзакций: оплата, рейс, визит, фотоотчёт, отказ.
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Check, Printer, Truck, X } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { cashTransfer, paymentsApi } from '@/api/finance';
import type { Row } from '@/components/types';
import { DataTable } from '@/components/DataTable';
import { Badge, Kpi, Modal, useToast } from '@/components/ui';
import { MapView } from '@/components/MapView';
import { db, newId } from '@/mocks/db';
import { dateTime, money } from '@/format';
import { openPrint } from '@/lib/print';
import { isServerMode } from '@/api/auth';
import { errorText } from '@/api/http';
import { printOrderIds, tripsApi } from '@/api/orders';

const Back = ({ to }: { to: string }) => {
  const nav = useNavigate();
  return (
    <button className="icon-btn" style={{ border: '1px solid var(--line)', background: '#fff' }} onClick={() => nav(to)} aria-label="Назад">
      <ArrowLeft size={18} />
    </button>
  );
};

const Kv = ({ items }: { items: [string, ReactNode][] }) => (
  <div className="kv">
    {items.map(([k, v]) => [
      <div key={k + 'k'}>{k}</div>,
      <div key={k + 'v'}>{v ?? '—'}</div>,
    ])}
  </div>
);

const clientLink = (name: string) => {
  const c = db.clients.find((x) => x.name === name);
  return c ? <Link to={`/clients/${c.id}`}>{name}</Link> : name;
};
const orderLink = (code?: string) => {
  const o = code ? db.orders.find((x) => x.code === code) : undefined;
  return o ? <Link to={`/orders/${o.id}`}>{code}</Link> : code || '—';
};

// ---------- оплата ----------
const payHistory = (p: Row): Row[] =>
  p.history ?? [
    { at: p.createdAt ?? p.date, action: 'Создана', by: `${p.collector} (${p.collectorRole})` },
    // подтверждение остаётся в истории и после аннулирования (по отметке времени, а не по текущему статусу)
    ...((p.confirmedAt || p.status === 'Подтверждена') && p.collectorRole !== 'Кассир' ? [{ at: p.confirmedAt ?? p.date, action: 'Подтверждена кассиром', by: p.confirmedBy || 'Кассир' }] : []),
    ...(p.status === 'Отклонена' ? [{ at: p.date, action: 'Отклонена', by: 'Кассир' }] : []),
    ...(p.status === 'Аннулирована' ? [{ at: p.cancelledAt ?? p.date, action: 'Аннулирована', by: '' }] : []),
  ];

export function PaymentViewPage() {
  const { id } = useParams();
  const toast = useToast();
  const qc = useQueryClient();
  const [, force] = useState(0);
  const [ask, setAsk] = useState<'confirm' | 'reject' | 'cancel' | null>(null);
  const server = isServerMode();
  const loaded = useQuery({ queryKey: ['payments', 'one', id], queryFn: () => paymentsApi.get(id!), enabled: server && !!id });
  const p = db.payments.find((x) => x.id === id);
  if (server && loaded.isLoading) return <div className="empty">Загрузка…</div>;
  if (!p) return <div className="empty">{loaded.error ? errorText(loaded.error) : 'Оплата не найдена'}</div>;
  const client = db.clients.find((c) => c.name === p.client);
  // сервер: касса оплаты или первая активная — кассир может перенести в другую правкой оплаты
  const confirmBox = p.cashbox || db.cashboxes.find((c) => c.active !== false)?.name;
  const act = async (kind: 'confirm' | 'reject' | 'cancel') => {
    if (server) {
      try {
        const r = await paymentsApi.action(p.id, kind, kind === 'confirm' ? confirmBox : undefined);
        qc.invalidateQueries({ queryKey: ['payments'] });
        qc.invalidateQueries({ queryKey: ['cashboxes'] });
        // баланс клиента изменился на сервере — обновить кэш клиентов (карточка читает его синхронно)
        await api.list('clients').catch(() => undefined);
        qc.invalidateQueries({ queryKey: ['clients'] });
        toast(`Оплата ${r.code}: ${String(r.status).toLowerCase()}`);
      } catch (e) {
        toast(errorText(e));
      }
      setAsk(null);
      force((x) => x + 1);
      return;
    }
    const status = kind === 'confirm' ? 'Подтверждена' : kind === 'reject' ? 'Отклонена' : 'Аннулирована';
    const at = new Date().toISOString();
    p.history = [...payHistory(p), { at, action: status, by: 'Администратор' }];
    Object.assign(p, { status, updatedAt: at, ...(kind === 'confirm' ? { confirmedAt: at } : {}) });
    qc.invalidateQueries({ queryKey: ['payments'] });
    toast(`Оплата ${p.code}: ${status.toLowerCase()}`);
    setAsk(null);
    force((x) => x + 1);
  };
  const TEXT = {
    confirm: ['Подтвердить получение денег?', `${money(p.amount)} сум поступят в кассу «${server ? confirmBox ?? '—' : p.cashbox || 'Основная касса'}», долг клиента уменьшится.`],
    reject: ['Отклонить оплату?', 'Деньги не поступят в кассу, долг клиента не изменится. Сотрудник увидит отказ в приложении.'],
    cancel: ['Аннулировать оплату?', 'Оплата будет сторнирована: сумма уйдёт из кассы, долг клиента вернётся. Запись останется в истории.'],
  } as const;
  return (
    <div className="page">
      <div className="page-head">
        <div className="row">
          <Back to="/finance/payments" />
          <h1>
            Оплата <span className="muted">#{p.code}</span>
          </h1>
          <Badge>{p.status}</Badge>
        </div>
        <div className="row">
          <button className="btn" onClick={() => openPrint('receipt', [p.id])}>
            <Printer size={16} /> Квитанция
          </button>
          {p.status === 'Не подтверждена' && (
            <>
              <button className="btn danger" onClick={() => setAsk('reject')}>
                <X size={16} /> Отклонить
              </button>
              <button className="btn primary" onClick={() => setAsk('confirm')}>
                <Check size={16} /> Подтвердить
              </button>
            </>
          )}
          {p.status === 'Подтверждена' && (
            <button className="btn" onClick={() => setAsk('cancel')}>
              Аннулировать
            </button>
          )}
        </div>
      </div>
      <div className="grid-kpi">
        <Kpi label="Сумма" value={`${money(p.amount)} сум`} />
        <Kpi label="Баланс клиента" value={money(client?.balance ?? 0)} color={(client?.balance ?? 0) < 0 ? 'var(--danger)' : 'var(--ok)'} />
        <Kpi label="Способ" value={p.method} />
      </div>
      <div className="grid-2">
        <div className="card">
          <Kv
            items={[
              ['Дата оплаты', dateTime(p.date)],
              ['Запись создана', dateTime(p.createdAt ?? p.date)],
              ['Клиент', clientLink(p.client)],
              ['Заказ', orderLink(p.order)],
              ['Тип', p.kind ?? 'Оплата'],
              ['Направление торговли', p.direction],
              ['Касса', p.cashbox || '—'],
              ['Принял', `${p.collector} (${p.collectorRole})`],
              ['Агент', p.agent ?? '—'],
              ['Клиент подтвердил в боте', p.clientConfirmed ?? '—'],
              ['Комментарий', p.comment || '—'],
            ]}
          />
        </div>
        <div className="card">
          <div className="card-head">
            <h2>История</h2>
          </div>
          <DataTable
            footer={false}
            columns={[
              { key: 'at', title: 'Когда', kind: 'datetime' },
              { key: 'action', title: 'Действие' },
              { key: 'by', title: 'Кто' },
            ]}
            rows={payHistory(p).map((h, i) => ({ ...h, id: String(i) }))}
          />
        </div>
      </div>
      {ask && (
        <Modal
          title={TEXT[ask][0]}
          onClose={() => setAsk(null)}
          footer={
            <>
              <button className="btn" onClick={() => setAsk(null)}>
                Отмена
              </button>
              <button className={`btn ${ask === 'confirm' ? 'primary' : 'danger'}`} onClick={() => act(ask)}>
                {ask === 'confirm' ? 'Подтвердить' : ask === 'reject' ? 'Отклонить' : 'Аннулировать'}
              </button>
            </>
          }
        >
          {TEXT[ask][1]}
        </Modal>
      )}
    </div>
  );
}

// ---------- рейс ----------
const TRIP_NEXT: Record<string, string> = { Загружается: 'В пути', 'В пути': 'Завершён' };

export function TripViewPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [, force] = useState(0);
  const [adding, setAdding] = useState(false);
  const t = db.trips.find((x) => x.id === id);
  if (!t) return <div className="empty">Рейс не найден</div>;
  const orders = db.orders.filter((o) => o.tripId === t.id).sort((a, b) => (a.tripSeq ?? 0) - (b.tripSeq ?? 0));
  const recalc = () => {
    const mine = db.orders.filter((o) => o.tripId === t.id);
    Object.assign(t, { orders: mine.length, sum: mine.reduce((s, o) => s + o.total, 0) });
    qc.invalidateQueries({ queryKey: ['trips'] });
    force((x) => x + 1);
  };
  const server = isServerMode();
  // на сервере в рейс попадают только отгруженные заказы
  const free = db.orders.filter((o) => !o.tripId && (server ? ['Отгружен', 'Доставлен'] : ['Новый', 'Отгружен']).includes(o.status));
  const serverSet = async (ids: string[], msg: string) => {
    try {
      await tripsApi.setOrders(t.id, ids);
      qc.invalidateQueries({ queryKey: ['orders'] });
      recalc();
      toast(msg);
    } catch (e) {
      toast(errorText(e));
    }
  };
  const print = (kind: 'load-sheet' | 'expeditor-sheet', extra: Record<string, any> = {}) => printOrderIds(kind, orders.map((o) => o.id), extra);
  const points = orders
    .map((o) => {
      const c = db.clients.find((x) => x.id === o.clientId);
      return c ? { id: o.id, lat: c.lat, lng: c.lng, label: `${o.tripSeq}. ${o.client}`, sub: `${o.code} · ${money(o.total)} сум`, color: o.status === 'Доставлен' ? '#12a150' : '#3b4fd9' } : null;
    })
    .filter(Boolean) as { id: string; lat: number; lng: number; label: string; sub: string; color: string }[];
  const delivered = orders.filter((o) => o.status === 'Доставлен').length;
  return (
    <div className="page">
      <div className="page-head">
        <div className="row">
          <Back to="/orders/trips" />
          <h1>
            Рейс <span className="muted">#{t.code}</span>
          </h1>
          <Badge>{t.status}</Badge>
        </div>
        <div className="row">
          <button className="btn" onClick={() => print('load-sheet', { title: `Загрузочный лист: рейс ${t.code}` })} disabled={!orders.length}>
            <Printer size={16} /> Загрузочный лист
          </button>
          <button className="btn" onClick={() => print('expeditor-sheet')} disabled={!orders.length}>
            <Printer size={16} /> Лист экспедитора
          </button>
          {t.status === 'Загружается' && (
            <button className="btn" onClick={() => setAdding(true)}>
              Добавить заказы
            </button>
          )}
          {TRIP_NEXT[t.status] && (
            <button
              className="btn primary"
              onClick={async () => {
                if (server) {
                  try {
                    await tripsApi.update(t.id, { status: TRIP_NEXT[t.status] });
                    recalc();
                    toast(`Рейс ${t.code}: ${TRIP_NEXT[t.status]}`);
                  } catch (e) {
                    toast(errorText(e));
                  }
                  return;
                }
                t.status = TRIP_NEXT[t.status];
                recalc();
                toast(`Рейс ${t.code}: ${t.status}`);
              }}
            >
              <Truck size={16} /> {t.status === 'Загружается' ? 'Отправить в путь' : 'Завершить рейс'}
            </button>
          )}
        </div>
      </div>
      <div className="grid-kpi">
        <Kpi label="Заказов" value={orders.length} />
        <Kpi label="Доставлено" value={`${delivered} / ${orders.length}`} progress={orders.length ? (delivered / orders.length) * 100 : 0} />
        <Kpi label="Сумма" value={`${money(orders.reduce((s, o) => s + o.total, 0))} сум`} />
      </div>
      <div className="grid-2">
        <div className="card">
          <Kv
            items={[
              ['Дата', dateTime(t.date)],
              ['Автомобиль', t.vehicle],
              ['Экспедитор', t.expeditor],
              ['Статус', t.status],
            ]}
          />
        </div>
        <div className="card">{points.length ? <MapView points={points} height={260} /> : <div className="empty">Нет точек доставки</div>}</div>
      </div>
      <div className="card">
        <div className="card-head">
          <h2>Заказы в рейсе</h2>
        </div>
        <DataTable
          onRowClick={(r) => nav(`/orders/${r.id}`)}
          columns={[
            { key: 'tripSeq', title: '№', kind: 'number' },
            { key: 'code', title: 'Заказ' },
            { key: 'client', title: 'Клиент' },
            { key: 'address', title: 'Адрес' },
            { key: 'total', title: 'Сумма', kind: 'money', total: true },
            { key: 'paymentMethod', title: 'Оплата' },
            { key: 'status', title: 'Статус', kind: 'status' },
            {
              key: 'x',
              title: '',
              render: (r) =>
                t.status === 'Загружается' ? (
                  <button
                    className="btn sm ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (server) return serverSet(orders.filter((x) => x.id !== r.id).map((x) => x.id), 'Заказ убран из рейса');
                      const o = db.orders.find((x) => x.id === r.id)!;
                      Object.assign(o, { tripId: undefined, tripCode: undefined, tripSeq: undefined });
                      recalc();
                    }}
                  >
                    Убрать
                  </button>
                ) : null,
            },
          ]}
          rows={orders}
          pageSize={50}
        />
      </div>
      {adding && <AddOrdersModal free={free} onClose={() => setAdding(false)} onAdd={(ids) => {
        if (server) {
          setAdding(false);
          return void serverSet([...orders.map((o) => o.id), ...ids], `Добавлено заказов: ${ids.length}`);
        }
        let seq = orders.length;
        db.orders.filter((o) => ids.includes(o.id)).forEach((o) => Object.assign(o, { tripId: t.id, tripCode: t.code, tripSeq: ++seq, expeditor: t.expeditor }));
        setAdding(false);
        recalc();
        toast(`Добавлено заказов: ${ids.length}`);
      }} />}
    </div>
  );
}

function AddOrdersModal({ free, onClose, onAdd }: { free: Row[]; onClose: () => void; onAdd: (ids: string[]) => void }) {
  const [sel, setSel] = useState<string[]>([]);
  return (
    <Modal
      wide
      title="Добавить заказы в рейс"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
          <button className="btn primary" disabled={!sel.length} onClick={() => onAdd(sel)}>
            Добавить ({sel.length})
          </button>
        </>
      }
    >
      <DataTable
        selectable
        selected={sel}
        onSelect={setSel}
        pageSize={10}
        columns={[
          { key: 'code', title: 'Заказ' },
          { key: 'client', title: 'Клиент' },
          { key: 'territory', title: 'Территория' },
          { key: 'total', title: 'Сумма', kind: 'money' },
          { key: 'status', title: 'Статус', kind: 'status' },
        ]}
        rows={free}
      />
    </Modal>
  );
}

// ---------- модальные карточки для списков ----------
const Photos = ({ n }: { n: number }) =>
  n ? (
    <div className="photo-grid">
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="photo-ph" role="img" aria-label={`Фото ${i + 1}`}>
          Фото {i + 1}
        </div>
      ))}
    </div>
  ) : (
    <div className="small muted">Фото не прикреплены</div>
  );

export function VisitDetail({ v, onClose }: { v: Row; onClose: () => void }) {
  const nav = useNavigate();
  const c = db.clients.find((x) => x.name === v.client);
  const orders = db.orders.filter((o) => o.client === v.client && String(o.orderedAt).slice(0, 10) === String(v.date).slice(0, 10));
  return (
    <Modal wide title={`Визит: ${v.client}`} onClose={onClose}>
      <div className="grid-2">
        <Kv
          items={[
            ['Дата', dateTime(v.date)],
            ['Агент', v.agent],
            ['Клиент', clientLink(v.client)],
            ['Территория', v.territory],
            ['Начало — конец', `${v.start} — ${v.end}`],
            ['Длительность', `${v.duration} мин`],
            ['Расстояние до точки', `${v.distance} м`],
            ['В геозоне', <Badge>{v.inZone}</Badge>],
            ['Результат', <Badge>{v.result}</Badge>],
          ]}
        />
        {c ? <MapView points={[{ id: c.id, lat: c.lat, lng: c.lng, label: c.name, color: v.inZone === 'Да' ? '#3b4fd9' : '#b42318' }]} height={240} /> : null}
      </div>
      {orders.length > 0 && (
        <>
          <strong>Заказы за этот визит</strong>
          <DataTable footer={false} onRowClick={(r) => nav(`/orders/${r.id}`)} columns={[{ key: 'code', title: 'Заказ' }, { key: 'total', title: 'Сумма', kind: 'money' }, { key: 'status', title: 'Статус', kind: 'status' }]} rows={orders} />
        </>
      )}
      <strong>Фото ({v.photos})</strong>
      <Photos n={v.photos} />
    </Modal>
  );
}

export function PhotoReportDetail({ r, onClose }: { r: Row; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [rating, setRating] = useState(r.rating === '—' ? '' : r.rating);
  const [comment, setComment] = useState(r.comment ?? '');
  return (
    <Modal
      wide
      title={`Фотоотчёт: ${r.client}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Закрыть
          </button>
          <button
            className="btn primary"
            onClick={() => {
              const real = db.photoReports.find((x) => x.id === r.id);
              if (real) Object.assign(real, { rating: rating || '—', comment, ratedBy: 'Администратор', ratedAt: new Date().toISOString() });
              qc.invalidateQueries({ queryKey: ['photoReports'] });
              toast('Оценка сохранена');
              onClose();
            }}
          >
            Сохранить оценку
          </button>
        </>
      }
    >
      <Kv items={[['Дата', dateTime(r.date)], ['Агент', r.agent], ['Клиент', clientLink(r.client)], ['Категория', r.category]]} />
      <Photos n={r.photos} />
      <div className="row">
        <span>Оценка:</span>
        {['1', '2', '3', '4', '5'].map((x) => (
          <button key={x} className={`chip ${rating === x ? 'on' : ''}`} onClick={() => setRating(x)} aria-pressed={rating === x}>
            {x}
          </button>
        ))}
      </div>
      <label className="field">
        Комментарий агенту
        <textarea className="input" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
      </label>
    </Modal>
  );
}

export function RejectDetail({ r, onClose }: { r: Row; onClose: () => void }) {
  const nav = useNavigate();
  const c = db.clients.find((x) => x.name === r.client);
  return (
    <Modal
      title={`Отказ: ${r.client}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Закрыть
          </button>
          {c && (
            <button className="btn primary" onClick={() => nav(`/orders/new?client=${c.id}`)}>
              Создать заказ клиенту
            </button>
          )}
        </>
      }
    >
      <Kv items={[['Дата', dateTime(r.date)], ['Клиент', clientLink(r.client)], ['Агент', r.agent], ['Причина', r.reason], ['Комментарий', r.comment || '—']]} />
      <Photos n={r.photo === 'Есть' ? 1 : 0} />
    </Modal>
  );
}

/** Перевод денег между кассами: расход из одной, приход в другую. */
export function CashTransferModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const boxes = db.cashboxes.filter((c) => c.active !== false);
  const [from, setFrom] = useState(boxes[0]?.id ?? '');
  const [to, setTo] = useState(boxes[1]?.id ?? '');
  const [amount, setAmount] = useState('');
  const [comment, setComment] = useState('');
  const src = boxes.find((b) => b.id === from);
  const sum = Number(amount.replace(/\s/g, '')) || 0;
  const err = from === to ? 'Выберите разные кассы' : sum <= 0 ? '' : sum > (src?.balance ?? 0) ? 'Недостаточно денег в кассе-источнике' : '';
  return (
    <Modal
      title="Перевод между кассами"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
          <button
            className="btn primary"
            disabled={!!err || sum <= 0}
            onClick={async () => {
              const dst = boxes.find((b) => b.id === to)!;
              if (isServerMode()) {
                try {
                  await cashTransfer(src!.name, dst.name, sum, comment);
                  qc.invalidateQueries({ queryKey: ['cashboxes'] });
                  qc.invalidateQueries({ queryKey: ['cashTransfers'] });
                  toast(`Переведено ${money(sum)} сум: ${src!.name} → ${dst.name}`);
                  onClose();
                } catch (e) {
                  toast(errorText(e));
                }
                return;
              }
              src!.balance -= sum;
              dst.balance += sum;
              db.cashTransfers = [{ id: newId('ct'), date: new Date().toISOString(), from: src!.name, to: dst.name, amount: sum, comment }, ...(db.cashTransfers ?? [])];
              qc.invalidateQueries({ queryKey: ['cashboxes'] });
              toast(`Переведено ${money(sum)} сум: ${src!.name} → ${dst.name}`);
              onClose();
            }}
          >
            Перевести
          </button>
        </>
      }
    >
      <div className="grid-2">
        <label className="field">
          Из кассы
          <select className="select" value={from} onChange={(e) => setFrom(e.target.value)}>
            {boxes.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} · {money(b.balance)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          В кассу
          <select className="select" value={to} onChange={(e) => setTo(e.target.value)}>
            {boxes.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Сумма, сум
          <input className="input" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d\s]/g, ''))} />
        </label>
        <label className="field">
          Комментарий
          <input className="input" value={comment} onChange={(e) => setComment(e.target.value)} />
        </label>
      </div>
      {err && <div className="alert warn">{err}</div>}
    </Modal>
  );
}

export const detailPages: Record<string, () => ReactNode> = {
  '/finance/payments/:id': () => <PaymentViewPage />,
  '/orders/trips/:id': () => <TripViewPage />,
};
