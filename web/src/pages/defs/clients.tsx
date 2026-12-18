import { useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Send } from 'lucide-react';
import { TelegramLinkModal } from '@/components/TelegramLink';
import { isServerMode } from '@/api/auth';
import type { FormDef, ListDef, Row } from '@/components/types';
import { ListPage } from '@/pages/ListPage';
import { DataTable } from '@/components/DataTable';
import { FormModal } from '@/components/Form';
import { MapView } from '@/components/MapView';
import { Badge, Kpi, MultiSelect, PageHeader, Tabs, useToast } from '@/components/ui';
import { db, newId } from '@/mocks/db';
import { clientMore, exportKml, printClientQr } from './clientTools';
import { options, useMutate } from '@/api/client';
import { money } from '@/format';
import { orderColumns } from './orders';

export const clientForm: FormDef = {
  title: 'Клиент',
  wide: true,
  tabs: [
    {
      title: 'Основное',
      fields: [
        { key: 'territory', label: 'Территория', type: 'select', options: () => options('territories'), required: true },
        { key: 'category', label: 'Категория', type: 'select', options: () => options('clientCategories'), required: true },
        { key: 'name', label: 'Название', required: true },
        { key: 'legalName', label: 'Юридическое название' },
        { key: 'address', label: 'Адрес', span: 2 },
        { key: 'landmark', label: 'Ориентир' },
        { key: 'phone', label: 'Телефон', type: 'phone' },
        { key: 'phone2', label: 'Доп. телефон 1', type: 'phone' },
        { key: 'phone3', label: 'Доп. телефон 2', type: 'phone' },
        { key: 'contact', label: 'Контактное лицо' },
        { key: 'type', label: 'Тип клиента', type: 'select', options: () => options('clientTypes') },
        { key: 'channel', label: 'Канал сбыта', type: 'select', options: () => options('channels') },
        { key: 'clientClass', label: 'Класс клиента', type: 'select', options: () => options('clientClasses') },
        { key: 'soldCategories', label: 'Продаваемые категории', type: 'multi', options: () => options('productCategories') },
        { key: 'tags', label: 'Теги клиента', type: 'multi', options: () => db.tags.filter((t) => t.scope === 'Клиент').map((t) => t.name) },
        { key: 'sort', label: 'Сортировка', type: 'number', default: 500 },
        { key: 'code', label: 'Код' },
        { key: 'active', label: 'Активный', type: 'checkbox', default: true },
        { key: 'note', label: 'Примечание', type: 'textarea', span: 'all' },
        { key: 'location', label: 'Координаты клиента (нажмите на карту)', type: 'map' },
      ],
    },
    {
      title: 'Агенты и визиты',
      fields: [
        { key: 'expeditor', label: 'Экспедитор', type: 'select', options: () => options('expeditors') },
        { key: 'h1', label: 'Агент 1', type: 'title' },
        { key: 'agent', label: 'Агент 1', type: 'select', options: () => options('agents') },
        { key: 'days1', label: 'Дни посещения', type: 'weekdays', span: 2 },
        { key: 'period1', label: 'Периодичность', type: 'select', options: ['Каждую неделю', 'Раз в 2 недели', 'Раз в 4 недели'] },
        { key: 'h2', label: 'Агент 2', type: 'title' },
        { key: 'agent2', label: 'Агент 2', type: 'select', options: () => options('agents') },
        { key: 'days2', label: 'Дни посещения', type: 'weekdays', span: 2 },
        { key: 'h3', label: 'Агент 3', type: 'title' },
        { key: 'agent3', label: 'Агент 3', type: 'select', options: () => options('agents') },
        { key: 'days3', label: 'Дни посещения', type: 'weekdays', span: 2 },
        { key: 'h4', label: 'Аудиторы', type: 'title' },
        { key: 'auditor1', label: 'Аудитор 1', type: 'select', options: () => options('agents') },
        { key: 'auditor2', label: 'Аудитор 2', type: 'select', options: () => options('agents') },
      ],
    },
    {
      title: 'Лимиты',
      fields: [
        { key: 'creditLimit', label: 'Максимальная сумма долга', type: 'money' },
        { key: 'maxOverdue', label: 'Макс. срок просрочки (дней)', type: 'number' },
        { key: 'consignmentDays', label: 'Срок консигнации по умолчанию (дней)', type: 'number' },
        { key: 'maxOrdersDay', label: 'Макс. заказов в день', type: 'number' },
        { key: 'minOrder', label: 'Мин. сумма заказа', type: 'money' },
        { key: 'maxOrder', label: 'Макс. сумма заказа', type: 'money' },
        { key: 'priceType', label: 'Тип цены по умолчанию', type: 'select', options: () => options('priceTypes') },
      ],
    },
    {
      title: 'Реквизиты',
      fields: [
        { key: 'inn', label: 'ИНН' },
        { key: 'pinfl', label: 'ПИНФЛ' },
        { key: 'contractNo', label: 'Номер договора' },
        { key: 'contractDate', label: 'Дата договора', type: 'date' },
        { key: 'account', label: 'Р/С' },
        { key: 'bank', label: 'Банк' },
        { key: 'mfo', label: 'МФО' },
        { key: 'oked', label: 'ОКЭД' },
        { key: 'vatCode', label: 'Рег. код плательщика НДС' },
      ],
    },
  ],
};

const clientsDef: ListDef = {
  title: 'Клиенты',
  collection: 'clients',
  columns: [
    { key: 'name', title: 'Название клиента', link: (r) => `/clients/${r.id}` },
    { key: 'legalName', title: 'Название фирмы' },
    {
      key: 'agentDays',
      title: 'Агент',
      render: (r) => (
        <div style={{ whiteSpace: 'pre-line' }}>{String(r.agentDays ?? r.agent ?? '')}</div>
      ),
    },
    { key: 'day', title: 'День' },
    { key: 'territory', title: 'Территория' },
    { key: 'address', title: 'Адрес' },
    { key: 'code', title: 'ID клиента', link: (r) => `/clients/${r.id}` },
    { key: 'equipment', title: 'Оборудование', hidden: true },
    { key: 'phone', title: 'Телефон' },
    { key: 'landmark', title: 'Ориентир' },
    { key: 'category', title: 'Категория' },
    { key: 'balance', title: 'Баланс', kind: 'money', total: true },
    { key: 'contact', title: 'Контактное лицо', hidden: true },
    { key: 'type', title: 'Тип клиента', hidden: true },
    { key: 'gps', title: 'Локация', hidden: true },
    { key: 'inn', title: 'ИНН', hidden: true },
  ],
  filters: [
    { key: 'agents', label: 'Агент' },
    { key: 'territory', label: 'Территория' },
    { key: 'category', label: 'Категория клиента' },
    { key: 'priceType', label: 'Тип цены' },
    { key: 'visitDays', label: 'День', options: ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'] },
    { key: 'gps', label: 'Локация', options: ['Есть', 'Нет'], type: 'single' },
    { key: 'type', label: 'Тип клиента' },
    { key: 'channel', label: 'Канал сбыта' },
    { key: 'clientClass', label: 'Класс клиента' },
    { key: 'equipment', label: 'Оборудование' },
  ],
  create: clientForm,
  createLabel: 'Добавить клиента',
  activeToggle: true,
  importExcel: true,
  importServer: 'clients',
  extraButtons: [
    { label: 'Неподтверждённые', href: '/clients/pending' },
    {
      label: 'Ещё',
      items: [
        { label: 'Клиенты на карте', href: '/clients/map' },
        { label: 'Экспорт в Google Earth (KML)', onClick: (rows, sel) => exportKml(sel.length ? rows.filter((r) => sel.includes(r.id)) : rows) },
        { label: 'Импорт по ссылкам 2GIS', onClick: clientMore.twoGis },
        { label: 'Заполнить пустые адреса', onClick: clientMore.fillAddresses },
        { label: 'QR-коды клиентов', onClick: printClientQr },
        { label: 'История изменения визитов', onClick: clientMore.visitHistory },
        { label: 'Общая конфигурация лимитов', onClick: clientMore.limits },
      ],
    },
  ],
  bulk: [
    { label: 'Сменить агента', form: [{ key: 'agent', label: 'Новый агент', type: 'select', options: () => options('agents'), required: true }] },
    { label: 'Сменить территорию', form: [{ key: 'territory', label: 'Территория', type: 'select', options: () => options('territories'), required: true }] },
    { label: 'Сменить категорию', form: [{ key: 'category', label: 'Категория', type: 'select', options: () => options('clientCategories'), required: true }] },
    {
      label: 'Дни посещения',
      form: [
        { key: 'day', label: 'День посещения', type: 'select', options: ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'], required: true },
        { key: 'period1', label: 'Периодичность', type: 'select', options: ['Каждую неделю', 'Раз в 2 недели', 'Раз в 4 недели'], default: 'Каждую неделю' },
      ],
      onRun: (ids, _rows, v) => {
        db.visitDayLog = db.visitDayLog ?? [];
        db.clients.filter((c) => ids.includes(c.id)).forEach((c) => db.visitDayLog.unshift({ id: newId('vdl'), at: new Date().toISOString(), client: c.name, agent: c.agent, from: c.day, to: v!.day, by: 'Администратор' }));
      },
    },
    { label: 'Деактивировать', patch: { active: false } },
    { label: 'Активировать', patch: { active: true } },
  ],
};

function ClientViewPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const m = useMutate('clients');
  const [tab, setTab] = useState('Профиль');
  const [edit, setEdit] = useState(false);
  const [tg, setTg] = useState(false);
  const c = db.clients.find((x) => x.id === id);
  if (!c) return <div className="empty">Клиент не найден</div>;
  const orders = db.orders.filter((o) => o.clientId === c.id);
  const payments = db.payments.filter((p) => p.clientId === c.id);
  const visits = db.visits.filter((v) => v.client === c.name);
  const act = [...orders.filter((o) => ['Отгружен', 'Доставлен', 'Возврат'].includes(o.status)).map((o) => ({ id: o.id, date: o.shipDate, doc: `Заказ ${o.code}`, debit: o.total, credit: 0 })), ...payments.filter((p) => p.status === 'Подтверждена').map((p) => ({ id: p.id, date: p.date, doc: `Оплата ${p.code}`, debit: 0, credit: p.amount }))].sort((a, b) => a.date.localeCompare(b.date));
  return (
    <div className="page">
      <div className="page-head">
        <div className="row">
          <button className="icon-btn" style={{ border: '1px solid var(--line)', background: '#fff' }} onClick={() => nav('/clients')} aria-label="Назад">
            <ArrowLeft size={18} />
          </button>
          <div>
            <h1>{c.name}</h1>
            <div className="sub">
              {c.code} · {c.territory} · {c.category}
            </div>
          </div>
          {c.status === 'pending' && <Badge color="orange">Ждёт проверки</Badge>}
        </div>
        <div className="row">
          {isServerMode() && (
            <button className="btn" onClick={() => setTg(true)}>
              <Send size={14} /> Telegram
            </button>
          )}
          <button className="btn" onClick={() => nav('/orders/new')}>
            Новый заказ
          </button>
          <button className="btn primary" onClick={() => setEdit(true)}>
            Изменить
          </button>
        </div>
      </div>
      <div className="grid-kpi">
        <Kpi label="Баланс" value={<span className={c.balance < 0 ? 'danger' : ''}>{money(c.balance)}</span>} sub="минус — долг клиента" />
        <Kpi label="Лимит долга" value={money(c.creditLimit)} progress={(c.debt / c.creditLimit) * 100} />
        <Kpi label="Заказов" value={orders.length} sub={`${money(orders.reduce((s, o) => s + o.total, 0))} сум`} />
        <Kpi label="Визитов" value={visits.length} />
      </div>
      <div className="card">
        <div style={{ padding: '0 12px' }}>
          <Tabs tabs={['Профиль', 'Заказы', 'Оплаты', 'Акт сверки', 'Визиты', 'Оборудование']} value={tab} onChange={setTab} />
        </div>
        {tab === 'Профиль' && (
          <div className="grid-2" style={{ padding: 16 }}>
            <div className="kv">
              {[
                ['Юр. название', c.legalName],
                ['Контакт', c.contact],
                ['Телефон', c.phone],
                ['Адрес', c.address],
                ['Ориентир', c.landmark],
                ['Агент 1', `${c.agent} (${c.day})`],
                ['Агент 2', c.agent2],
                ['Экспедитор', c.expeditor],
                ['Тип / канал / класс', `${c.type} / ${c.channel} / ${c.clientClass}`],
                ['ИНН', c.inn],
              ].map(([k, v]) => [<div key={k + 'k'}>{k}</div>, <div key={k + 'v'}>{v || '—'}</div>])}
            </div>
            <MapView points={[{ id: c.id, lat: c.lat, lng: c.lng, label: c.name }]} height={320} zoom={14} />
          </div>
        )}
        {tab === 'Заказы' && <DataTable columns={orderColumns} rows={orders} />}
        {tab === 'Оплаты' && (
          <DataTable
            columns={[
              { key: 'code', title: 'Оплата' },
              { key: 'date', title: 'Дата', kind: 'date' },
              { key: 'order', title: 'Заказ' },
              { key: 'method', title: 'Способ' },
              { key: 'amount', title: 'Сумма', kind: 'money', total: true },
              { key: 'collector', title: 'Принял' },
              { key: 'status', title: 'Статус', kind: 'status' },
            ]}
            rows={payments}
          />
        )}
        {tab === 'Акт сверки' && (
          <DataTable
            columns={[
              { key: 'date', title: 'Дата', kind: 'date' },
              { key: 'doc', title: 'Документ' },
              { key: 'debit', title: 'Отгружено (долг +)', kind: 'money', total: true },
              { key: 'credit', title: 'Оплачено (долг −)', kind: 'money', total: true },
            ]}
            rows={act}
            pageSize={50}
          />
        )}
        {tab === 'Визиты' && (
          <DataTable
            columns={[
              { key: 'date', title: 'Дата', kind: 'date' },
              { key: 'agent', title: 'Агент' },
              { key: 'start', title: 'Начало' },
              { key: 'duration', title: 'Мин', kind: 'number' },
              { key: 'distance', title: 'До точки, м', kind: 'number' },
              { key: 'result', title: 'Результат' },
            ]}
            rows={visits}
          />
        )}
        {tab === 'Оборудование' && (
          <DataTable columns={[{ key: 'code', title: 'Код' }, { key: 'type', title: 'Тип' }, { key: 'serial', title: 'Серийный №' }, { key: 'installedAt', title: 'Установлено', kind: 'date' }, { key: 'status', title: 'Статус', kind: 'status' }]} rows={db.equipment.filter((e) => e.client === c.name)} />
        )}
      </div>
      {tg && <TelegramLinkModal partyType="client" partyId={c.id} name={c.name} onClose={() => setTg(false)} />}
      {edit && (
        <FormModal
          def={clientForm}
          initial={{ ...c, location: { lat: c.lat, lng: c.lng } }}
          onClose={() => setEdit(false)}
          onSave={(v) => {
            m.update.mutate({ id: c.id, patch: v });
            Object.assign(c, v);
            setEdit(false);
            toast('Сохранено');
          }}
        />
      )}
    </div>
  );
}

function ClientsMapPage() {
  const [agents, setAgents] = useState<string[]>([]);
  const pts = db.clients
    .filter((c) => !agents.length || agents.includes(c.agent))
    .map((c) => ({ id: c.id, lat: c.lat, lng: c.lng, label: c.name, sub: `${c.agent} · ${c.day} · баланс ${money(c.balance)}`, color: c.debt ? '#b42318' : '#3b4fd9' }));
  return (
    <div className="page">
      <PageHeader title="Клиенты на карте" sub={`${pts.length} точек · красные — с долгом`}>
        <div style={{ width: 280 }}>
          <MultiSelect label="Все агенты" options={options('agents')} value={agents} onChange={setAgents} />
        </div>
      </PageHeader>
      <MapView points={pts} height={640} />
    </div>
  );
}

function RoutesPage() {
  const [agent, setAgent] = useState<string[]>(db.agents[0] ? [db.agents[0].name] : []);
  const list = db.clients.filter((c) => agent.includes(c.agent));
  const pts = list.map((c, i) => ({ id: c.id, lat: c.lat, lng: c.lng, label: `${i + 1}. ${c.name}`, sub: c.day }));
  return (
    <div className="page">
      <PageHeader title="Визиты агентов (маршруты)" sub="Плановые точки агента по дням недели">
        <div style={{ width: 280 }}>
          <MultiSelect single label="Агент" options={options('agents')} value={agent} onChange={setAgent} />
        </div>
      </PageHeader>
      <div className="grid-2">
        <MapView points={pts} track={pts.map((p) => [p.lat, p.lng])} height={520} />
        <div className="card">
          <DataTable columns={[{ key: 'day', title: 'День' }, { key: 'name', title: 'Клиент' }, { key: 'address', title: 'Адрес' }, { key: 'territory', title: 'Территория' }]} rows={list} />
        </div>
      </div>
    </div>
  );
}

export const clientsPages: Record<string, () => ReactNode> = {
  '/clients': () => <ListPage def={clientsDef} />,
  '/clients/:id': () => <ClientViewPage />,
  '/clients/pending': () => (
    <ListPage
      def={{
        title: 'Неподтверждённые клиенты',
        sub: 'Точки, добавленные агентами из приложения. После проверки становятся активными.',
        collection: 'clients',
        tabs: [{ title: 'Ждут проверки', filter: (r: Row) => r.status === 'pending' && r.active !== false }],
        columns: [
          { key: 'name', title: 'Название', link: (r) => `/clients/${r.id}` },
          { key: 'agent', title: 'Добавил агент' },
          { key: 'territory', title: 'Территория' },
          { key: 'address', title: 'Адрес' },
          { key: 'phone', title: 'Телефон' },
          { key: 'createdAt', title: 'Добавлен', kind: 'date' },
        ],
        bulk: [
          { label: 'Подтвердить', patch: { status: 'active' } },
          { label: 'Отклонить (деактивировать)', patch: { active: false }, confirm: 'Деактивировать выбранных клиентов? Они пропадут из маршрута агента; история заказов сохранится.' },
        ],
      }}
    />
  ),
  '/clients/map': () => <ClientsMapPage />,
  '/clients/routes': () => <RoutesPage />,
  '/clients/equipment': () => (
    <ListPage
      def={{
        title: 'Оборудование',
        collection: 'equipment',
        columns: [
          { key: 'code', title: 'Код' },
          { key: 'type', title: 'Тип' },
          { key: 'group', title: 'Группа' },
          { key: 'serial', title: 'Серийный №' },
          { key: 'client', title: 'Клиент' },
          { key: 'installedAt', title: 'Установлено', kind: 'date' },
          { key: 'status', title: 'Статус', kind: 'status' },
        ],
        filters: [{ key: 'type', label: 'Тип' }, { key: 'status', label: 'Статус' }],
        create: {
          title: 'Оборудование',
          fields: [
            { key: 'type', label: 'Тип', type: 'select', options: () => options('inventoryTypes'), required: true },
            { key: 'group', label: 'Группа', type: 'select', options: () => options('inventoryGroups') },
            { key: 'serial', label: 'Серийный № / QR', required: true },
            { key: 'client', label: 'Клиент', type: 'select', options: () => options('clients') },
            { key: 'installedAt', label: 'Дата установки', type: 'date' },
            { key: 'status', label: 'Статус', type: 'select', options: ['Установлено', 'На складе', 'В ремонте'] },
            { key: 'photo', label: 'Фото', type: 'file' },
          ],
        },
        editable: true,
        importExcel: true,
      }}
    />
  ),
  '/clients/stock': () => (
    <ListPage
      def={{
        title: 'Остатки в торговых точках',
        sub: 'Агент вводит остатки товара на полке во время визита',
        collection: 'clientStock',
        dateField: 'date',
        columns: [
          { key: 'date', title: 'Дата', kind: 'date' },
          { key: 'client', title: 'Клиент' },
          { key: 'agent', title: 'Агент' },
          { key: 'product', title: 'Товар' },
          { key: 'qty', title: 'Остаток, шт', kind: 'number' },
        ],
        filters: [{ key: 'agent', label: 'Агент' }, { key: 'client', label: 'Клиент' }],
      }}
    />
  ),
  '/clients/duplicates': () => (
    <ListPage
      def={{
        title: 'Объединение клиентов',
        sub: 'Возможные дубликаты. При объединении заказы, оплаты и долг переносятся на основную запись.',
        collection: 'duplicates',
        columns: [
          { key: 'a', title: 'Основная запись' },
          { key: 'b', title: 'Дубликат' },
          { key: 'reason', title: 'Причина' },
          { key: 'territory', title: 'Территория' },
        ],
        bulk: [{ label: 'Объединить', remove: true, confirm: 'Объединить выбранные пары? Действие необратимо.' }, { label: 'Не дубликат', remove: true }],
      }}
    />
  ),
  '/clients/contacts': () => (
    <ListPage
      def={{
        title: 'Контакты',
        rows: () => db.clients.slice(0, 120).map((c) => ({ id: c.id, client: c.name, contact: c.contact, phone: c.phone, position: 'Владелец', telegram: c.id.endsWith('3') ? 'Подключён' : '—' })),
        columns: [
          { key: 'client', title: 'Клиент' },
          { key: 'contact', title: 'Контактное лицо' },
          { key: 'position', title: 'Должность' },
          { key: 'phone', title: 'Телефон' },
          { key: 'telegram', title: 'Telegram-бот' },
        ],
      }}
    />
  ),
  '/clients/tara': () => (
    <ListPage
      def={{
        title: 'Тара по клиентам',
        rows: () => db.taraDocs.map((t) => ({ ...t, balance: t.given - t.returned })),
        columns: [
          { key: 'client', title: 'Клиент' },
          { key: 'tara', title: 'Тара' },
          { key: 'given', title: 'Выдано', kind: 'number', total: true },
          { key: 'returned', title: 'Возвращено', kind: 'number', total: true },
          { key: 'balance', title: 'На руках', kind: 'number', total: true },
        ],
        filters: [{ key: 'tara', label: 'Тара' }],
      }}
    />
  ),
};
