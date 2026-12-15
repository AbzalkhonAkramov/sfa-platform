import { useState, type ReactNode } from 'react';
import type { Column, FieldDef, ListDef, Row } from '@/components/types';
import { ListPage } from '@/pages/ListPage';
import { FieldGrid } from '@/components/Form';
import { Modal, PageHeader, Seg, useToast } from '@/components/ui';
import { DataTable } from '@/components/DataTable';
import { db } from '@/mocks/db';
import { options } from '@/api/client';
import { money } from '@/format';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isServerMode } from '@/api/auth';
import { errorText } from '@/api/http';
import { SERVER_CFG_SECTIONS, diff, flatten, mobileApi } from '@/api/mobile';

// ---------- конфигурация мобильного приложения агента (13 разделов, ТЗ §13.2) ----------
const CONFIG_SECTIONS: { title: string; fields: FieldDef[] }[] = [
  {
    title: 'Заказ',
    fields: [
      { key: 'canOrder', label: 'Может создавать заказы', type: 'checkbox', default: true },
      { key: 'canReturn', label: 'Возврат с полки', type: 'checkbox', default: true },
      { key: 'canExchange', label: 'Обмен', type: 'checkbox', default: true },
      { key: 'editPrice', label: 'Может менять цену', type: 'checkbox' },
      { key: 'manualDiscount', label: 'Ручная скидка', type: 'checkbox' },
      { key: 'maxDiscount', label: 'Макс. ручная скидка, %', type: 'number', default: 0 },
      { key: 'orderWithoutStock', label: 'Заказ сверх остатка', type: 'checkbox' },
      { key: 'shipDateRequired', label: 'Дата отгрузки обязательна', type: 'checkbox' },
      { key: 'commentRequired', label: 'Комментарий обязателен', type: 'checkbox' },
    ],
  },
  {
    title: 'Визит',
    fields: [
      { key: 'geofence', label: 'Радиус геозоны, м', type: 'number', default: 150 },
      { key: 'blockOutside', label: 'Запрещать визит вне геозоны', type: 'checkbox' },
      { key: 'onlyPlanned', label: 'Только плановые точки дня', type: 'checkbox' },
      { key: 'sequential', label: 'Строгий порядок маршрута', type: 'checkbox' },
      { key: 'minVisit', label: 'Мин. длительность визита, мин', type: 'number', default: 0 },
      { key: 'rejectRequired', label: 'Причина отказа обязательна', type: 'checkbox', default: true },
    ],
  },
  {
    title: 'Фотоотчёт',
    fields: [
      { key: 'photoRequired', label: 'Фото обязательно в визите', type: 'checkbox' },
      { key: 'minPhotos', label: 'Мин. количество фото', type: 'number', default: 0 },
      { key: 'galleryAllowed', label: 'Разрешить фото из галереи', type: 'checkbox' },
      { key: 'photoCategories', label: 'Категории', type: 'multi', options: () => options('photoCategories') },
    ],
  },
  {
    title: 'Оплата',
    fields: [
      { key: 'canCollect', label: 'Может принимать оплату', type: 'checkbox', default: true },
      { key: 'methods', label: 'Способы оплаты', type: 'multi', options: () => options('paymentMethods') },
      { key: 'printReceipt', label: 'Печать квитанции', type: 'checkbox' },
    ],
  },
  {
    title: 'Клиенты',
    fields: [
      { key: 'canAddClient', label: 'Может добавлять клиентов', type: 'checkbox', default: true },
      { key: 'canEditClient', label: 'Может редактировать клиентов', type: 'checkbox' },
      { key: 'updateLocation', label: 'Может обновлять координаты', type: 'checkbox' },
      { key: 'seeDebt', label: 'Видит долг клиента', type: 'checkbox', default: true },
      { key: 'seeAllClients', label: 'Видит всех клиентов (не только своих)', type: 'checkbox' },
    ],
  },
  {
    title: 'Товары и цены',
    fields: [
      { key: 'seeStock', label: 'Видит остатки склада', type: 'checkbox', default: true },
      { key: 'seeCost', label: 'Видит себестоимость', type: 'checkbox' },
      { key: 'priceTypes', label: 'Доступные типы цен', type: 'multi', options: () => options('priceTypes') },
      { key: 'categories', label: 'Доступные категории', type: 'multi', options: () => options('productCategories') },
    ],
  },
  {
    title: 'Бонусы и скидки',
    fields: [
      { key: 'autoBonus', label: 'Автобонусы', type: 'checkbox', default: true },
      { key: 'manualBonus', label: 'Ручной выбор бонуса', type: 'checkbox' },
      { key: 'showBonusButton', label: 'Кнопка «Бонусы» в заказе', type: 'checkbox', default: true },
    ],
  },
  {
    title: 'Van-selling',
    fields: [
      { key: 'vanSelling', label: 'Работает как ван-селлер', type: 'checkbox' },
      { key: 'vanWarehouse', label: 'Склад машины', type: 'select', options: () => db.warehouses.filter((w) => w.kind === 'Van-selling').map((w) => w.name) },
      { key: 'printInvoice', label: 'Печать накладной на месте', type: 'checkbox' },
      { key: 'requestLoad', label: 'Может запрашивать загрузку', type: 'checkbox', default: true },
    ],
  },
  {
    title: 'Аудит',
    fields: [
      { key: 'shelfAudit', label: 'Аудит полки (SKU, facing)', type: 'checkbox' },
      { key: 'priceAudit', label: 'Мониторинг цен', type: 'checkbox' },
      { key: 'polls', label: 'Опросы', type: 'checkbox' },
      { key: 'clientStock', label: 'Ввод остатков в точке', type: 'checkbox' },
    ],
  },
  {
    title: 'Оборудование и тара',
    fields: [
      { key: 'equipmentCheck', label: 'Проверка оборудования (QR)', type: 'checkbox' },
      { key: 'tara', label: 'Учёт тары', type: 'checkbox' },
    ],
  },
  {
    title: 'GPS',
    fields: [
      { key: 'gpsInterval', label: 'Интервал трека, сек', type: 'number', default: 60 },
      { key: 'workFrom', label: 'Рабочее время с', default: '08:00' },
      { key: 'workTo', label: 'Рабочее время до', default: '19:00' },
      { key: 'blockMock', label: 'Блокировать фиктивный GPS', type: 'checkbox', default: true },
    ],
  },
  {
    title: 'Синхронизация',
    fields: [
      { key: 'autoSync', label: 'Автосинхронизация', type: 'checkbox', default: true },
      { key: 'syncInterval', label: 'Интервал, мин', type: 'number', default: 15 },
      { key: 'maxOffline', label: 'Макс. часов без синхронизации', type: 'number', default: 24 },
      { key: 'wifiPhotos', label: 'Фото только по Wi-Fi', type: 'checkbox' },
    ],
  },
  {
    title: 'Прочее',
    fields: [
      { key: 'tasks', label: 'Задачи', type: 'checkbox', default: true },
      { key: 'knowledge', label: 'База знаний', type: 'checkbox', default: true },
      { key: 'reports', label: 'Отчёты в приложении', type: 'checkbox', default: true },
      { key: 'language', label: 'Язык по умолчанию', type: 'select', options: ['Русский', 'Oʻzbekcha'], default: 'Русский' },
    ],
  },
];

function AppConfigModal({ agent, onClose }: { agent: string; onClose: () => void }) {
  const toast = useToast();
  const [sec, setSec] = useState(0);
  const [v, setV] = useState<Record<string, any>>(() => ({
    ...Object.fromEntries(CONFIG_SECTIONS.flatMap((s) => s.fields).filter((f) => f.default !== undefined).map((f) => [f.key, f.default])),
    ...(db.agents.find((a) => a.name === agent)?.appConfig ?? {}),
  }));
  return (
    <Modal
      wide
      title={`Настройки приложения · ${agent}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
          <button
            className="btn primary"
            onClick={() => {
              const a = db.agents.find((x) => x.name === agent);
              if (a) a.appConfig = { ...v, savedAt: new Date().toISOString() };
              toast('Настройки сохранены, применятся при синхронизации');
              onClose();
            }}
          >
            Сохранить
          </button>
        </>
      }
    >
      <div className="settings">
        <nav className="settings-nav" style={{ width: 200, position: 'static' }}>
          {CONFIG_SECTIONS.map((s, i) => (
            <a key={s.title} href="#" className={i === sec ? 'active' : ''} onClick={(e) => (e.preventDefault(), setSec(i))}>
              {s.title}
            </a>
          ))}
        </nav>
        <div className="settings-body">
          <FieldGrid fields={CONFIG_SECTIONS[sec].fields} values={v} set={(k, val) => setV((s) => ({ ...s, [k]: val }))} />
        </div>
      </div>
    </Modal>
  );
}

/** Серверные настройки приложения: общие (agentId не задан) или переопределения для агента. */
export function ServerAppConfigModal({ agentId, agent, onClose }: { agentId?: string; agent?: string; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [sec, setSec] = useState(0);
  const [v, setV] = useState<Record<string, any> | null>(null);
  const [saving, setSaving] = useState(false);
  const global = useQuery({ queryKey: ['app-config', null], queryFn: () => mobileApi.config() });
  const own = useQuery({ queryKey: ['app-config', agentId], queryFn: () => mobileApi.config(agentId), enabled: !!agentId });
  const devices = useQuery({ queryKey: ['mobile-devices'], queryFn: mobileApi.devices, enabled: !!agentId });
  const eff = agentId ? own.data?.effective : global.data?.effective;
  const base = agentId ? global.data?.effective : global.data?.defaults;
  if (v === null && eff) setV(flatten(eff));
  const dev = devices.data?.find((d) => d.employee_id === agentId);
  return (
    <Modal
      wide
      title={agentId ? `Настройки приложения · ${agent}` : 'Настройки приложения · все агенты'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
          <button
            className="btn primary"
            disabled={!v || !base || saving}
            onClick={async () => {
              setSaving(true);
              try {
                await mobileApi.save(diff(v!, base!), agentId);
                qc.invalidateQueries({ queryKey: ['app-config'] });
                toast('Настройки сохранены — агенты получат их при следующей синхронизации');
                onClose();
              } catch (e) {
                toast(errorText(e));
              } finally {
                setSaving(false);
              }
            }}
          >
            Сохранить
          </button>
        </>
      }
    >
      <div className="alert info" style={{ marginBottom: 12 }}>
        {agentId
          ? 'Здесь задаются отличия для этого агента; остальные значения берутся из общих настроек.'
          : 'Общие настройки для всех агентов. Для отдельного агента их можно переопределить в его строке.'}
        {dev && (
          <div className="small" style={{ marginTop: 6 }}>
            Устройство: {dev.device ?? '—'}, версия {dev.app_version ?? '—'}, последняя синхронизация{' '}
            {new Date(dev.last_sync_at).toLocaleString('ru-RU')}, не отправлено документов: {dev.pending}
          </div>
        )}
      </div>
      {!v ? (
        <div className="muted">Загрузка…</div>
      ) : (
        <div className="settings">
          <nav className="settings-nav" style={{ width: 200, position: 'static' }}>
            {SERVER_CFG_SECTIONS.map((s, i) => (
              <a key={s.title} href="#" className={i === sec ? 'active' : ''} onClick={(e) => (e.preventDefault(), setSec(i))}>
                {s.title}
              </a>
            ))}
          </nav>
          <div className="settings-body">
            <FieldGrid fields={SERVER_CFG_SECTIONS[sec].fields} values={v} set={(k, val) => setV((s) => ({ ...s, [k]: val }))} />
          </div>
        </div>
      )}
    </Modal>
  );
}

function AgentsPage() {
  const [cfg, setCfg] = useState<string | null>(null);
  const [cfgRow, setCfgRow] = useState<Row | null>(null);
  const [globalCfg, setGlobalCfg] = useState(false);
  const server = isServerMode();
  const def: ListDef = {
    title: 'Агенты',
    collection: 'agents',
    columns: [
      { key: 'code', title: 'Код' },
      { key: 'name', title: 'Ф.И.О.' },
      { key: 'kind', title: 'Тип' },
      { key: 'login', title: 'Логин' },
      { key: 'phone', title: 'Телефон' },
      { key: 'direction', title: 'Направление' },
      { key: 'supervisor', title: 'Супервайзер' },
      { key: 'lastSync', title: 'Последняя синхронизация', kind: 'datetime' },
      { key: 'device', title: 'Устройство', hidden: true },
      { key: 'appVersion', title: 'Версия', hidden: true },
      { key: 'cfg', title: '', render: (r) => <button className="btn sm" onClick={(e) => (e.stopPropagation(), server ? setCfgRow(r) : setCfg(r.name))}>Приложение</button> },
    ],
    filters: [{ key: 'kind', label: 'Тип' }, { key: 'direction', label: 'Направление' }, { key: 'supervisor', label: 'Супервайзер' }],
    create: {
      title: 'Агент',
      wide: true,
      fields: [
        { key: 'name', label: 'Ф.И.О.', required: true },
        { key: 'kind', label: 'Тип', type: 'select', options: ['Торговый представитель', 'Van-selling'], required: true },
        { key: 'login', label: 'Логин', required: true },
        { key: 'phone', label: 'Телефон', type: 'phone' },
        { key: 'direction', label: 'Направление торговли', type: 'select', options: () => options('tradeDirections'), required: true },
        { key: 'supervisor', label: 'Супервайзер', type: 'select', options: () => options('supervisors') },
        { key: 'priceTypesList', label: 'Типы цен', type: 'multi', options: () => options('priceTypes') },
        { key: 'debtLimit', label: 'Лимит долга агента', type: 'money' },
        { key: 'active', label: 'Активный', type: 'checkbox', default: true },
      ],
    },
    createLabel: 'Добавить агента',
    extraButtons: server ? [{ label: 'Настройки приложения', onClick: () => setGlobalCfg(true) }] : undefined,
    editable: true,
    activeToggle: true,
    bulk: [
      { label: 'Сменить супервайзера', form: [{ key: 'supervisor', label: 'Супервайзер', type: 'select', options: () => options('supervisors'), required: true }] },
      { label: 'Сменить направление', form: [{ key: 'direction', label: 'Направление торговли', type: 'select', options: () => options('tradeDirections'), required: true }] },
      { label: 'Сбросить устройство (новый вход)', patch: { device: '', appVersion: '', lastSync: '' }, confirm: 'Сбросить привязку к телефону? Агент войдёт заново по логину и коду из Telegram; несинхронизированные данные на старом телефоне будут потеряны.' },
      { label: 'Деактивировать', patch: { active: false } },
    ],
  };
  return (
    <>
      <ListPage def={def} />
      {cfg && <AppConfigModal agent={cfg} onClose={() => setCfg(null)} />}
      {cfgRow && <ServerAppConfigModal agentId={cfgRow.id} agent={cfgRow.name} onClose={() => setCfgRow(null)} />}
      {globalCfg && <ServerAppConfigModal onClose={() => setGlobalCfg(false)} />}
    </>
  );
}

// ---------- KPI ----------
const kpiRows = (role: string) => {
  const people = role === 'Агент' ? db.agents.slice(0, 15) : role === 'Супервайзер' ? db.supervisors : db.expeditors;
  return people.map((p, i) => {
    const plan = 100_000_000 + i * 7_000_000;
    const fact = Math.round(plan * (0.45 + ((i * 37) % 60) / 100));
    return { id: p.id, name: p.name, plan, fact, pct: Math.round((fact / plan) * 100), akb: 60 + ((i * 13) % 80), visits: 180 + ((i * 29) % 120), inZone: 70 + ((i * 7) % 30), score: Math.min(100, Math.round((fact / plan) * 90)) };
  });
};
const kpiCols: Column[] = [
  { key: 'name', title: 'Сотрудник' },
  { key: 'plan', title: 'План', kind: 'money', total: true },
  { key: 'fact', title: 'Факт', kind: 'money', total: true },
  { key: 'pct', title: 'Выполнение', render: (r) => (
      <div style={{ minWidth: 120 }}>
        <div className="bar"><div style={{ width: `${Math.min(100, r.pct)}%`, background: r.pct >= 100 ? 'var(--ok)' : r.pct < 70 ? 'var(--danger)' : undefined }} /></div>
        <span className="small">{r.pct}%</span>
      </div>
    ) },
  { key: 'akb', title: 'АКБ', kind: 'number' },
  { key: 'visits', title: 'Визитов', kind: 'number' },
  { key: 'inZone', title: 'В геозоне', kind: 'percent' },
  { key: 'score', title: 'Итог KPI', kind: 'percent' },
];
const KPI_STORE: Record<string, { weights: number[]; plans: Record<string, string> }> = {};
function KpiSetupPage({ role }: { role: string }) {
  const toast = useToast();
  const [month, setMonth] = useState('Декабрь 2026');
  const metrics = role === 'Агент' ? ['Сумма продаж', 'АКБ', 'Визиты', 'Фотоотчёты', 'MML'] : role === 'Супервайзер' ? ['План группы', 'Визиты в геозоне', 'Аудиты'] : ['Доставлено вовремя', 'Сбор денег', 'Возвраты'];
  const people = role === 'Агент' ? db.agents.slice(0, 15) : role === 'Супервайзер' ? db.supervisors : db.expeditors;
  const key = `${role}|${month}`;
  const saved = KPI_STORE[key];
  const defWeights = metrics.map((_, i) => Math.round(100 / metrics.length) + (i === 0 ? 100 % metrics.length : 0));
  const [weights, setWeights] = useState<number[]>(saved?.weights ?? defWeights);
  const [plans, setPlans] = useState<Record<string, string>>(saved?.plans ?? {});
  const switchMonth = (m: string) => {
    const x = KPI_STORE[`${role}|${m}`];
    setMonth(m);
    setWeights(x?.weights ?? defWeights);
    setPlans(x?.plans ?? {});
  };
  const sumW = weights.reduce((a, b) => a + b, 0);
  return (
    <div className="page">
      <PageHeader title={`KPI установка (${role.toLowerCase()})`} sub="Вес показателя × выполнение = итоговый KPI">
        <Seg items={['Ноябрь 2026', 'Декабрь 2026', 'Январь 2027']} value={month} onChange={switchMonth} />
        <button
          className="btn primary"
          disabled={sumW !== 100}
          title={sumW !== 100 ? 'Сумма весов должна быть 100%' : ''}
          onClick={() => {
            KPI_STORE[key] = { weights, plans };
            toast(`KPI на ${month.toLowerCase()} сохранены`);
          }}
        >
          Сохранить
        </button>
      </PageHeader>
      {sumW !== 100 && <div className="alert warn">Сумма весов: {sumW}%. Должно быть 100%.</div>}
      <div className="card table-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Сотрудник</th>
              {metrics.map((m) => (
                <th key={m} className="r">
                  {m}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr style={{ background: 'var(--head)' }}>
              <td><strong>Вес, %</strong></td>
              {metrics.map((m, i) => (
                <td key={m} className="r">
                  <input className="input" type="number" style={{ width: 80, height: 30, textAlign: 'right' }} value={weights[i] ?? 0} onChange={(e) => setWeights((w) => w.map((x, j) => (j === i ? Number(e.target.value) || 0 : x)))} aria-label={`Вес ${m}`} />
                </td>
              ))}
            </tr>
            {people.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                {metrics.map((m) => (
                  <td key={m} className="r">
                    <input className="input" type="number" style={{ width: 120, height: 30, textAlign: 'right' }} placeholder="план" value={plans[`${p.id}|${m}`] ?? ''} onChange={(e) => setPlans((s) => ({ ...s, [`${p.id}|${m}`]: e.target.value }))} aria-label={`${p.name}: ${m}`} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function BalancePage() {
  const rows = db.employeeBalances;
  return (
    <div className="page">
      <PageHeader title="Баланс сотрудников" sub="Деньги, принятые агентами и экспедиторами, но ещё не сданные в кассу (не подтверждённые кассиром)" />
      <div className="card">
        <DataTable
          columns={[
            { key: 'name', title: 'Сотрудник' },
            { key: 'role', title: 'Роль' },
            { key: 'unconfirmed', title: 'На руках (не подтверждено)', kind: 'money', total: true },
            { key: 'debt', title: 'Долг сотрудника', kind: 'money', total: true },
            { key: 'total', title: 'Итого', render: (r: Row) => money(r.unconfirmed + r.debt) },
          ]}
          rows={rows}
        />
      </div>
    </div>
  );
}

const personDef = (title: string, coll: string, extraCols: Column[], extraFields: FieldDef[]): ListDef => ({
  title,
  collection: coll,
  columns: [{ key: 'code', title: 'Код' }, { key: 'name', title: 'Ф.И.О.' }, { key: 'phone', title: 'Телефон' }, ...extraCols],
  create: { title, fields: [{ key: 'name', label: 'Ф.И.О.', required: true }, { key: 'phone', label: 'Телефон', type: 'phone' }, { key: 'login', label: 'Логин' }, ...extraFields, { key: 'active', label: 'Активный', type: 'checkbox', default: true }] },
  editable: true,
  activeToggle: true,
});

export const teamPages: Record<string, () => ReactNode> = {
  '/team/agents': () => <AgentsPage />,
  '/team/supervisors': () => <ListPage def={personDef('Супервайзеры', 'supervisors', [{ key: 'login', title: 'Логин' }, { key: 'agents', title: 'Агентов', kind: 'number' }], [{ key: 'agentsList', label: 'Агенты', type: 'multi', options: () => options('agents') }])} />,
  '/team/expeditors': () => <ListPage def={personDef('Экспедиторы', 'expeditors', [{ key: 'vehicle', title: 'Автомобиль' }], [{ key: 'vehicle', label: 'Автомобиль (гос. номер)' }, { key: 'warehouse', label: 'Склад', type: 'select', options: () => options('warehouses') }])} />,
  '/team/teams': () => (
    <ListPage
      def={{
        title: 'Торговые команды',
        sub: 'Группа агентов под одним супервайзером; используется в фильтрах, планах и KPI',
        collection: 'teams',
        columns: [
          { key: 'name', title: 'Команда' },
          { key: 'supervisor', title: 'Супервайзер' },
          { key: 'direction', title: 'Направление' },
          { key: 'agents', title: 'Агентов', kind: 'number', total: true },
        ],
        create: {
          title: 'Торговая команда',
          fields: [
            { key: 'name', label: 'Название', required: true },
            { key: 'supervisor', label: 'Супервайзер', type: 'select', options: () => options('supervisors'), required: true },
            { key: 'direction', label: 'Направление торговли', type: 'select', options: () => options('tradeDirections') },
            { key: 'agentsList', label: 'Агенты', type: 'multi', options: () => options('agents'), span: 2 },
            { key: 'active', label: 'Активный', type: 'checkbox', default: true },
          ],
        },
        editable: true,
        activeToggle: true,
      }}
    />
  ),
  '/team/balance': () => <BalancePage />,
  '/team/kpi/agents': () => <ListPage def={{ title: 'KPI агентов', rows: () => kpiRows('Агент'), columns: kpiCols, dateField: 'none' }} />,
  '/team/kpi/supervisors': () => <ListPage def={{ title: 'KPI супервайзеров', rows: () => kpiRows('Супервайзер'), columns: kpiCols, dateField: 'none' }} />,
  '/team/kpi/expeditors': () => <ListPage def={{ title: 'KPI экспедиторов', rows: () => kpiRows('Экспедитор'), columns: kpiCols.filter((c) => c.key !== 'akb'), dateField: 'none' }} />,
  '/team/kpi/setup/agents': () => <KpiSetupPage role="Агент" />,
  '/team/kpi/setup/supervisors': () => <KpiSetupPage role="Супервайзер" />,
  '/team/kpi/setup/expeditors': () => <KpiSetupPage role="Экспедитор" />,
  '/team/limits': () => (
    <ListPage
      def={{
        title: 'Распределение товаров',
        sub: 'Лимит дефицитного товара на агента в месяц',
        collection: 'limits',
        columns: [
          { key: 'agent', title: 'Агент' },
          { key: 'product', title: 'Товар' },
          { key: 'limit', title: 'Лимит, шт', kind: 'number', total: true },
          { key: 'used', title: 'Использовано', kind: 'number', total: true },
          { key: 'left', title: 'Осталось', render: (r) => money(r.limit - r.used) },
        ],
        filters: [{ key: 'agent', label: 'Агент' }],
        create: {
          title: 'Лимит',
          fields: [
            { key: 'agent', label: 'Агент', type: 'select', options: () => options('agents'), required: true },
            { key: 'product', label: 'Товар', type: 'select', options: () => options('products'), required: true },
            { key: 'limit', label: 'Лимит, шт', type: 'number', required: true },
          ],
        },
        editable: true,
      }}
    />
  ),
  '/team/tasks': () => (
    <ListPage
      def={{
        title: 'Задачи',
        collection: 'tasks',
        dateField: 'createdAt',
        columns: [
          { key: 'title', title: 'Задача' },
          { key: 'type', title: 'Тип' },
          { key: 'client', title: 'Клиент' },
          { key: 'assigner', title: 'Поставил' },
          { key: 'assignee', title: 'Исполнитель' },
          { key: 'createdAt', title: 'Создана', kind: 'date' },
          { key: 'due', title: 'Срок', kind: 'date' },
          { key: 'status', title: 'Статус', kind: 'status' },
        ],
        filters: [{ key: 'status', label: 'Статус' }, { key: 'assignee', label: 'Исполнитель' }, { key: 'type', label: 'Тип' }],
        create: {
          title: 'Задача',
          fields: [
            { key: 'title', label: 'Задача', required: true, span: 2 },
            { key: 'type', label: 'Тип', type: 'select', options: () => options('taskTypes') },
            { key: 'assignee', label: 'Исполнитель', type: 'select', options: () => options('agents'), required: true },
            { key: 'client', label: 'Клиент', type: 'select', options: () => options('clients') },
            { key: 'due', label: 'Срок', type: 'date', required: true },
            { key: 'status', label: 'Статус', type: 'select', options: ['Новая', 'В работе', 'Выполнена'], default: 'Новая' },
            { key: 'assignerComment', label: 'Комментарий', type: 'textarea', span: 'all' },
          ],
        },
        editable: true,
      }}
    />
  ),
};
