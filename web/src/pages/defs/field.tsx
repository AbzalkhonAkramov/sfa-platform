// Серверные страницы полевого модуля: визиты, план/факт, фотоотчёты.
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Star } from 'lucide-react';
import type { Column, Row } from '@/components/types';
import { DataTable } from '@/components/DataTable';
import { MapView } from '@/components/MapView';
import { Badge, Modal, MultiSelect, PageHeader, useToast } from '@/components/ui';
import { dateTime } from "@/format";
import { db } from '@/mocks/db';
import { useAuth } from '@/api/auth';
import { errorText } from '@/api/http';
import { RESULT, fieldApi, loadVisitRows, loadVisitSummary, loadVisitsByTerritory, photoRow } from '@/api/field';
import { ServerReport } from './warehouse';

const STATUS: Record<string, string> = {
  pending_approval: 'На одобрении',
  new: 'Новый',
  shipped: 'Отгружен',
  delivered: 'Доставлен',
  returned: 'Возврат',
  cancelled: 'Отменён',
  rejected: 'Отклонён',
};

function Stars({ value, onChange }: { value: number | null; onChange?: (v: number | null) => void }) {
  return (
    <span style={{ display: 'inline-flex', gap: 2 }}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          className="icon-btn"
          style={{ width: 24, height: 24, padding: 0, cursor: onChange ? 'pointer' : 'default' }}
          aria-label={`Оценка ${n}`}
          disabled={!onChange}
          onClick={() => onChange?.(value === n ? null : n)}
        >
          <Star size={16} fill={value && n <= value ? '#f5a524' : 'none'} color={value && n <= value ? '#f5a524' : '#98a2b3'} />
        </button>
      ))}
    </span>
  );
}

/** Карточка фото с увеличением и оценкой. */
function PhotoLightbox({ p, onClose, onRated }: { p: Row; onClose: () => void; onRated?: () => void }) {
  const toast = useToast();
  const { can } = useAuth();
  const [rating, setRating] = useState<number | null>(p.rating ?? null);
  return (
    <Modal wide title={`Фото: ${p.client}`} onClose={onClose}>
      <img src={p.url} alt={`Фото ${p.client}`} style={{ width: '100%', maxHeight: '65vh', objectFit: 'contain', background: '#111', borderRadius: 8 }} />
      <div className="row" style={{ justifyContent: 'space-between', marginTop: 10 }}>
        <span className="small muted">
          {dateTime(p.date)} · {p.agent} · {p.category}
          {p.comment ? ` · ${p.comment}` : ''}
        </span>
        <Stars
          value={rating}
          onChange={
            can('field.photo_rating')
              ? async (v) => {
                  try {
                    await fieldApi.rate(p.id, v);
                    setRating(v);
                    onRated?.();
                    toast(v ? `Оценка ${v}` : 'Оценка снята');
                  } catch (e) {
                    toast(errorText(e));
                  }
                }
              : undefined
          }
        />
      </div>
    </Modal>
  );
}

/** Визит: время, геозона, карта, заказы и фото. */
export function ServerVisitModal({ id, onClose }: { id: string; onClose: () => void }) {
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['visit', id], queryFn: () => fieldApi.visit(id) });
  const [photo, setPhoto] = useState<Row | null>(null);
  const v = q.data;
  const c = v ? (db.clients ?? []).find((x: Row) => x.id === v.client_id) : undefined;
  const pts = [
    ...(c?.lat && c?.lng ? [{ id: 'c', lat: Number(c.lat), lng: Number(c.lng), label: c.name, color: '#3b4fd9' }] : []),
    ...(v?.start_lat && v?.start_lng
      ? [{ id: 'v', lat: v.start_lat, lng: v.start_lng, label: 'Начало визита', color: v.in_zone === false ? '#b42318' : '#12b76a' }]
      : []),
  ];
  return (
    <Modal wide title={`Визит: ${c?.name ?? ''}`} onClose={onClose}>
      {q.error && <div className="alert warn">{errorText(q.error)}</div>}
      {!v ? (
        <div className="muted">Загрузка…</div>
      ) : (
        <>
          <div className="grid-2">
            <div className="kv">
              <div>Агент</div>
              <div>{(db.agents ?? []).find((a: Row) => a.id === v.agent_id)?.name ?? '—'}</div>
              <div>Клиент</div>
              <div>{c ? <Link to={`/clients/${c.id}`}>{c.name}</Link> : '—'}</div>
              <div>Начало — конец</div>
              <div>
                {dateTime(v.started_at)} — {new Date(v.ended_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}
              </div>
              <div>Длительность</div>
              <div>{v.duration_min} мин</div>
              <div>До точки</div>
              <div>{v.distance_m == null ? 'нет координат' : `${v.distance_m} м (геозона ${v.geofence_m} м)`}</div>
              <div>В геозоне</div>
              <div>{v.in_zone == null ? '—' : <Badge>{v.in_zone ? 'Да' : 'Нет'}</Badge>}</div>
              <div>Результат</div>
              <div>
                <Badge>{RESULT[v.result]}</Badge>
                {v.reject_reason_id ? ` · ${(db.rejectReasons ?? []).find((r: Row) => r.id === v.reject_reason_id)?.name ?? ''}` : ''}
              </div>
              {v.comment && (
                <>
                  <div>Комментарий</div>
                  <div>{v.comment}</div>
                </>
              )}
            </div>
            {pts.length > 0 ? <MapView points={pts} height={240} zoom={15} /> : <div className="muted small">Координат нет</div>}
          </div>
          {v.order_list.length > 0 && (
            <>
              <strong>Заказы за визит</strong>
              <DataTable
                footer={false}
                onRowClick={(r) => nav(`/orders/${r.id}`)}
                columns={[
                  { key: 'number', title: 'Заказ' },
                  { key: 'status', title: 'Статус', kind: 'status' },
                  { key: 'total', title: 'Сумма', kind: 'money' },
                ]}
                rows={v.order_list.map((o) => ({ ...o, status: STATUS[o.status] ?? o.status, total: Number(o.total) }))}
              />
            </>
          )}
          <strong>Фото ({v.photo_list.length})</strong>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 8 }}>
            {v.photo_list.map((p) => (
              <button key={p.id} type="button" style={{ padding: 0, border: 0, background: 'none', cursor: 'zoom-in' }} onClick={() => setPhoto(photoRow(p))}>
                <img src={p.url} alt="Фото визита" loading="lazy" style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 8 }} />
              </button>
            ))}
          </div>
          {photo && <PhotoLightbox p={photo} onClose={() => setPhoto(null)} />}
        </>
      )}
    </Modal>
  );
}

function DailyVisitsPage() {
  return (
    <ServerReport
      period
      load={loadVisitRows}
      def={{
        title: 'Дневное посещение',
        sub: 'Визиты агентов из приложения',
        columns: [
          { key: 'date', title: 'Дата', kind: 'datetime' },
          { key: 'agent', title: 'Агент' },
          { key: 'client', title: 'Клиент' },
          { key: 'territory', title: 'Территория' },
          { key: 'start', title: 'Начало' },
          { key: 'end', title: 'Конец' },
          { key: 'duration', title: 'Мин', kind: 'number' },
          { key: 'distance', title: 'До точки, м', kind: 'number' },
          { key: 'inZone', title: 'В геозоне', kind: 'status' },
          { key: 'result', title: 'Результат', kind: 'status' },
          { key: 'reason', title: 'Причина отказа', hidden: true },
          { key: 'orderSum', title: 'Сумма заказов', kind: 'money', total: true },
          { key: 'photos', title: 'Фото', kind: 'number', total: true },
        ],
        filters: [
          { key: 'agent', label: 'Агент' },
          { key: 'result', label: 'Результат' },
          { key: 'inZone', label: 'В геозоне' },
        ],
        detail: (r, close) => <ServerVisitModal id={r.id} onClose={close} />,
      }}
    />
  );
}

export function PhotosPage({ title }: { title: string }) {
  const qc = useQueryClient();
  const today = new Date().toLocaleDateString('sv-SE');
  const [from, setFrom] = useState(new Date(Date.now() - 6 * 864e5).toLocaleDateString('sv-SE'));
  const [to, setTo] = useState(today);
  const [agents, setAgents] = useState<string[]>([]);
  const [cats, setCats] = useState<string[]>([]);
  const [rated, setRated] = useState<string[]>([]);
  const [open, setOpen] = useState<Row | null>(null);
  const q = useQuery({ queryKey: ['photos', from, to], queryFn: () => fieldApi.photos(from, to) });
  const rows = useMemo(() => (q.data ?? []).map(photoRow), [q.data]);
  const shown = rows.filter(
    (r) =>
      (!agents.length || agents.includes(r.agent)) &&
      (!cats.length || cats.includes(r.category)) &&
      (!rated.length || rated.includes(r.rating ? 'С оценкой' : 'Без оценки')),
  );
  const uniq = (k: string) => [...new Set(rows.map((r) => r[k] as string))].sort();
  return (
    <div className="page">
      <PageHeader title={title} sub="Фото из приложения агента. Нажмите на фото, чтобы увеличить и оценить." />
      <div className="card">
        <div className="filters">
          <label className="field">
            С
            <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="field">
            По
            <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <div className="field">
            Агент
            <MultiSelect label="Агент" options={uniq('agent')} value={agents} onChange={setAgents} />
          </div>
          <div className="field">
            Категория
            <MultiSelect label="Категория" options={uniq('category')} value={cats} onChange={setCats} />
          </div>
          <div className="field">
            Оценка
            <MultiSelect label="Оценка" options={['С оценкой', 'Без оценки']} value={rated} onChange={setRated} />
          </div>
          <span className="small muted">{q.isFetching ? 'Загрузка…' : `Фото: ${shown.length}`}</span>
        </div>
      </div>
      {q.error && <div className="alert warn">{errorText(q.error)}</div>}
      <div className="card card-pad">
        {shown.length === 0 ? (
          <div className="muted" style={{ textAlign: 'center', padding: 24 }}>
            Нет фото за период
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 12 }}>
            {shown.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setOpen(p)}
                style={{ padding: 0, border: '1px solid var(--line)', borderRadius: 10, background: '#fff', overflow: 'hidden', textAlign: 'left', cursor: 'zoom-in' }}
              >
                <img src={p.url} alt={`Фото ${p.client}`} loading="lazy" style={{ width: '100%', aspectRatio: '4/3', objectFit: 'cover', display: 'block' }} />
                <div style={{ padding: '6px 8px' }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{p.client}</div>
                  <div className="small muted">
                    {dateTime(p.date)} · {p.category}
                  </div>
                  <div className="small muted">{p.agent}</div>
                  {p.rating ? <Stars value={p.rating} /> : null}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
      {open && <PhotoLightbox p={open} onClose={() => setOpen(null)} onRated={() => qc.invalidateQueries({ queryKey: ['photos'] })} />}
    </div>
  );
}

const planCols: Column[] = [
  { key: 'name', title: 'Агент' },
  { key: 'plan', title: 'План', kind: 'number', total: true },
  { key: 'fact', title: 'Факт (точек)', kind: 'number', total: true },
  { key: 'pct', title: 'Выполнение', kind: 'percent' },
  { key: 'visits', title: 'Визитов', kind: 'number', total: true, hidden: true },
  { key: 'orders', title: 'С заказом', kind: 'number', total: true },
  { key: 'rejects', title: 'Отказы', kind: 'number', total: true },
  { key: 'noOrder', title: 'Без заказа', kind: 'number', total: true, hidden: true },
  { key: 'inZone', title: 'В геозоне', kind: 'number', total: true },
  { key: 'outZone', title: 'Вне геозоны', kind: 'number', total: true },
  { key: 'orderSum', title: 'Сумма заказов', kind: 'money', total: true, hidden: true },
  { key: 'photos', title: 'Фото', kind: 'number', total: true, hidden: true },
];

export const fieldServerPages: Record<string, () => ReactNode> = {
  '/reports/daily-visits': () => <DailyVisitsPage />,
  '/reports/visits': () => (
    <ServerReport period load={loadVisitSummary} def={{ title: 'Отчёт по визитам', sub: 'План — клиенты по дням посещения за период; факт — посещённые точки', columns: planCols }} />
  ),
  '/reports/working-time': () => (
    <ServerReport
      period
      load={loadVisitSummary}
      def={{
        title: 'Итоги визитов (рабочее время)',
        columns: [
          { key: 'name', title: 'Агент' },
          { key: 'first', title: 'Первый визит' },
          { key: 'last', title: 'Последний визит' },
          { key: 'visits', title: 'Визитов', kind: 'number', total: true },
          { key: 'minutes', title: 'В точках, мин', kind: 'number', total: true },
          { key: 'avg', title: 'Средний визит, мин', kind: 'number' },
        ],
        sub: 'Первый и последний визит — за весь период',
      }}
    />
  ),
  '/reports/u-visits': () => (
    <ServerReport
      period
      load={loadVisitsByTerritory}
      def={{
        title: 'Универсальный: посещения',
        columns: [
          { key: 'name', title: 'Территория' },
          { key: 'visits', title: 'Визитов', kind: 'number', total: true },
          { key: 'orders', title: 'С заказом', kind: 'number', total: true },
          { key: 'inZone', title: 'В геозоне', kind: 'number', total: true },
        ],
      }}
    />
  ),
  '/reports/photos': () => <PhotosPage title="Фотоотчёты" />,
  '/audit/photo-rating': () => <PhotosPage title="Рейтинг фотоотчётов" />,
};

