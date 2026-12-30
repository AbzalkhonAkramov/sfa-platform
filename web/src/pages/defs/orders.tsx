import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronDown, Copy, Pencil, Printer } from 'lucide-react';
import type { Column, ListDef, Row } from '@/components/types';
import { ListPage, ImportModal, type ImportSpec } from '@/pages/ListPage';
import { DocumentEditor, type DocLine } from '@/components/DocumentEditor';
import { DataTable } from '@/components/DataTable';
import { Badge, Dropdown, Modal, PageHeader, PopMenu, useToast } from '@/components/ui';
import { FormModal } from '@/components/Form';
import { MapView } from '@/components/MapView';
import { db, newId, ORDER_KINDS, ORDER_STATUSES } from '@/mocks/db';
import { options, useMutate } from '@/api/client';
import { dateTime, downloadCsv, money, localInput, localDay } from '@/format';
import { type PrintKind } from '@/lib/print';
import { RejectDetail } from './details';
import { ordersImport, returnsImport, statusesImport } from './importSpecs';
import { downloadTemplate } from '@/lib/files';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isServerMode } from '@/api/auth';
import { errorText } from '@/api/http';
import { actionFor, ordersApi, ordersXlsx, printOrderIds } from '@/api/orders';


// ---------- служебные действия по заказам ----------
const pickOrders = (rows: Row[], sel: string[]) => (sel.length ? rows.filter((r) => sel.includes(r.id)) : rows).slice(0, 200);
function printOrders(kind: PrintKind, rows: Row[], sel: string[]) {
  printOrderIds(kind, pickOrders(rows, sel).map((r) => r.id));
}
async function export1c(orders: Row[]) {
  if (isServerMode()) await ordersApi.withLines(orders.map((o) => o.id));
  const ids = new Set(orders.map((o) => o.id));
  const byId = new Map(orders.map((o) => [o.id, o]));
  downloadCsv(
    'Экспорт заказов для 1С',
    ['Номер', 'Дата', 'Тип', 'Статус', 'Код клиента', 'Клиент', 'ИНН', 'Склад', 'Тип цены', 'Код товара', 'Товар', 'Количество', 'Цена', 'Скидка %', 'Сумма'],
    db.orderLines
      .filter((l) => ids.has(l.orderId))
      .map((l) => {
        const o = byId.get(l.orderId)!;
        return [o.code, String(o.orderedAt).slice(0, 10), o.kind, o.status, o.clientCode ?? '', o.client, o.inn ?? '', o.warehouse, o.priceType, db.products.find((p) => p.id === l.productId)?.code ?? '', l.product, l.qty, l.price, l.discount, l.sum];
      }),
  );
}
export const defaultLog = (o: Row) => [
  { at: o.orderedAt, status: 'Новый', by: o.createdBy },
  ...(o.status !== 'Новый' ? [{ at: o.updatedAt ?? o.shipDate, status: o.status, by: 'Оператор' }] : []),
];
export function logStatus(o: Row, status: string) {
  o.statusLog = [...(o.statusLog ?? defaultLog(o)), { at: new Date().toISOString(), status, by: 'Администратор' }];
  o.updatedAt = new Date().toISOString();
  if (status === 'Отменён') o.cancelledAt = o.updatedAt;
  if (status === 'Доставлен') o.deliveredAt = o.updatedAt;
}
// в серверном режиме историю статусов пишет сервер
const logMany = (ids: string[], status: string) => !isServerMode() && db.orders.filter((o) => ids.includes(o.id)).forEach((o) => logStatus(o, status));
function cashIn(rows: Row[], v: Record<string, any>) {
  rows.forEach((o, i) => {
    const amount = v.mode === 'Остаток долга по заказу' ? o.debtLeft || 0 : Math.abs(o.total);
    if (!amount) return;
    db.payments.unshift({ id: newId('pay'), code: `PAY-${String(9100 + db.payments.length + i)}`, date: new Date().toISOString(), createdAt: new Date().toISOString(), client: o.client, clientId: o.clientId, order: o.code, kind: 'Оплата', method: v.method, direction: o.direction, amount, agent: o.agent, collector: 'Кассир', collectorRole: 'Кассир', expeditor: o.expeditor, cashbox: v.cashbox, status: 'Подтверждена', clientConfirmed: '—', comment: 'Приход в кассу из списка заявок', createdBy: 'Администратор' });
    o.debtLeft = 0;
  });
}
function showOnMap(ids: string[]) {
  try {
    sessionStorage.setItem('agentify.mapOrders', JSON.stringify(ids));
  } catch {
    /* ignore */
  }
  window.location.assign('/orders/map?selected=1');
}

// Статус в строке — кнопка с меню действий, набор зависит от статуса (как в SalesDoctor).
const ROW_ACTIONS: Record<string, string[]> = {
  Новый: ['Отгружен', '—', 'Редактировать', 'Быстрое редактирование', '—', 'Отменён'],
  Отгружен: ['Доставлен', 'Возврат', 'Частичный возврат', '—', 'Дата отгрузки', 'Редактировать', 'Быстрое редактирование', '—', 'Новый'],
  Доставлен: ['Возврат', 'Частичный возврат', '—', 'Открыть заказ'],
  Возврат: ['Открыть заказ'],
  Отменён: ['Новый', '—', 'Открыть заказ'],
  Отклонён: ['Открыть заказ'],
};
const CONFIRM: Record<string, string> = {
  Отгружен: 'Отгрузить заказ? Товар спишется со склада по FIFO, долг клиента вырастет.',
  Отменён: 'Отменить заказ?',
  Возврат: 'Оформить полный возврат? Товар вернётся на склад, долг клиента уменьшится.',
};
function StatusCell({ order }: { order: Row }) {
  const nav = useNavigate();
  const toast = useToast();
  const m = useMutate('orders');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [shipDate, setShipDate] = useState(false);
  const apply = (a: string) => {
    const status = a;
    const real = db.orders.find((o) => o.id === order.id);
    if (real && !isServerMode()) logStatus(real, status);
    m.update
      .mutateAsync({ id: order.id, patch: { status } })
      .then(() => toast(`${order.code}: ${status}`))
      .catch((e) => toast(errorText(e)));
  };
  const run = (a: string) => {
    if (a === 'Открыть заказ') return nav(`/orders/${order.id}`);
    if (a === 'Редактировать') return nav(`/orders/${order.id}/edit`);
    if (a === 'Частичный возврат') return nav(`/orders/${order.id}?action=partial`);
    if (a === 'Быстрое редактирование') return nav(`/orders/${order.id}?action=quick`);
    if (a === 'Дата отгрузки') return setShipDate(true);
    if (CONFIRM[a]) return setConfirm(a);
    apply(a);
  };
  const actions = ROW_ACTIONS[order.status] ?? [];
  return (
    <div onClick={(e) => e.stopPropagation()}>
      <PopMenu
        className="status-btn"
        label={`Статус ${order.status}: действия`}
        trigger={
          <Badge>
            {order.status}
            <ChevronDown size={12} />
          </Badge>
        }
        items={actions.map((a) => (a === '—' ? { label: '', sep: true } : { label: a, onClick: () => run(a) }))}
      />
      {order.status === 'Новый' && order.violation && <div className="small" style={{ color: 'var(--warn)', marginTop: 4 }}>{order.violation}</div>}
      {order.subStatus && <div className="small muted" style={{ marginTop: 4 }}>{order.subStatus}</div>}
      {confirm && (
        <Modal
          title={`${order.code}: ${confirm}`}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <button className="btn" onClick={() => setConfirm(null)}>
                Нет
              </button>
              <button className="btn primary" onClick={() => (apply(confirm), setConfirm(null))}>
                Да
              </button>
            </>
          }
        >
          {CONFIRM[confirm]}
        </Modal>
      )}
      {shipDate && (
        <FormModal
          def={{ title: `${order.code}: дата отгрузки`, fields: [{ key: 'shipDate', label: 'Дата отгрузки', type: 'date', required: true }] }}
          initial={{ shipDate: String(order.shipDate ?? '').slice(0, 10) }}
          onClose={() => setShipDate(false)}
          onSave={async (v) => {
            try {
              await m.update.mutateAsync({ id: order.id, patch: { shipDate: v.shipDate } });
              setShipDate(false);
              toast('Дата отгрузки изменена');
            } catch (e) {
              toast(errorText(e));
            }
          }}
        />
      )}
    </div>
  );
}

const H = { hidden: true } as const;
const m$ = 'money' as const;
const n$ = 'number' as const;
const dt$ = 'datetime' as const;
const d$ = 'date' as const;
// Все столбцы списка заявок, как в SalesDoctor (кроме кода SmartupX и номера счёта-фактуры ЭСФ).
// Первые 17 видны по умолчанию, остальные включаются в «Настройке столбцов».
export const orderColumns: Column[] = [
  { key: 'code', title: 'Номер документа', link: (r: Row) => `/orders/${r.id}` },
  { key: 'baseOrder', title: 'Заявка-основание' },
  { key: 'kind', title: 'Тип заявки' },
  { key: 'status', title: 'Статус', kind: 'status', render: (r: Row) => <StatusCell order={r} /> },
  { key: 'agent', title: 'Агент' },
  { key: 'client', title: 'Клиент', link: (r: Row) => `/clients/${r.clientId}` },
  { key: 'clientBalance', title: 'Баланс', kind: m$ },
  { key: 'total', title: 'Сумма', kind: m$, total: true },
  { key: 'debtLeft', title: 'Остаток долга', kind: m$, total: true },
  { key: 'orderedAt', title: 'Дата заявки', kind: dt$ },
  { key: 'shipDate', title: 'Дата отгрузки', kind: d$ },
  { key: 'expeditor', title: 'Экспедитор' },
  { key: 'warehouse', title: 'Склад' },
  { key: 'qty', title: 'Количество', kind: n$, total: true },
  { key: 'volume', title: 'Объём', kind: n$, total: true },
  { key: 'tag', title: 'Тег' },
  { key: 'comment', title: 'Комментарий' },
  // --- скрытые по умолчанию (по алфавиту, как в списке «Доступные столбцы») ---
  { key: 'address', title: 'Адрес', ...H },
  { key: 'weight', title: 'Вес (кг)', kind: n$, total: true, ...H },
  { key: 'bonusWeight', title: 'Вес бонуса (кг)', kind: n$, total: true, ...H },
  { key: 'deliveredAt', title: 'Дата доставки', kind: dt$, ...H },
  { key: 'updatedAt', title: 'Дата изменения документа', kind: dt$, ...H },
  { key: 'consignmentDate', title: 'Дата консигнации', kind: d$, ...H },
  { key: 'cancelledAt', title: 'Дата отмены', kind: dt$, ...H },
  { key: 'createdAt', title: 'Дата создания документа', kind: dt$, ...H },
  { key: 'visitDays', title: 'Дни посещений', ...H },
  { key: 'subStatus', title: 'Доп. статус', ...H },
  { key: 'closed', title: 'Закрыто', kind: 'bool', ...H },
  { key: 'agentIdExt', title: 'ИД агента', ...H },
  { key: 'orderId', title: 'ИД заявки', ...H },
  { key: 'storekeeperIdExt', title: 'ИД кладовщика', ...H },
  { key: 'clientIdExt', title: 'ИД клиента', ...H },
  { key: 'paymentMethodIdExt', title: 'ИД способа оплаты', ...H },
  { key: 'priceTypeIdExt', title: 'ИД типа цены', ...H },
  { key: 'expeditorIdExt', title: 'ИД экспедитора', ...H },
  { key: 'inn', title: 'ИНН', ...H },
  { key: 'clientCategory', title: 'Категория клиента', ...H },
  { key: 'storekeeper', title: 'Кладовщик', ...H },
  { key: 'orderCode', title: 'Код заявки', render: (r: Row) => String(r.code ?? '').replace(/^ORD-0*/, ''), ...H },
  { key: 'clientCode', title: 'Код клиента', ...H },
  { key: 'bonusQty', title: 'Кол-во бонусов', kind: n$, total: true, ...H },
  { key: 'partialReturnQty', title: 'Кол-во част. возврата', kind: n$, total: true, ...H },
  { key: 'consignment', title: 'Консигнация', kind: 'bool', ...H },
  { key: 'location', title: 'Локация', ...H },
  { key: 'accumBonus', title: 'Накопительный бонус', kind: 'bool', ...H },
  { key: 'direction', title: 'Направление торговли', ...H },
  { key: 'contractNo', title: 'Номер договора', ...H },
  { key: 'bonusVolume', title: 'Объём бонуса', kind: n$, total: true, ...H },
  { key: 'note', title: 'Примечание', ...H },
  { key: 'discountPct', title: 'Процент скидки', kind: 'percent', ...H },
  { key: 'diffWeight', title: 'Разница (вес, кг)', kind: n$, total: true, ...H },
  { key: 'diffQty', title: 'Разница (количество)', kind: n$, total: true, ...H },
  { key: 'diffVolume', title: 'Разница (объём)', kind: n$, total: true, ...H },
  { key: 'diffSum', title: 'Разница (сумма)', kind: m$, total: true, ...H },
  { key: 'createdBy', title: 'Создал', ...H },
  { key: 'paymentMethod', title: 'Способ оплаты', ...H },
  { key: 'paymentDue', title: 'Срок оплаты', kind: d$, ...H },
  { key: 'sumNoVat', title: 'Сумма без НДС', kind: m$, total: true, ...H },
  { key: 'vat', title: 'Сумма НДС', kind: m$, total: true, ...H },
  { key: 'discountSum', title: 'Сумма скидки', kind: m$, total: true, ...H },
  { key: 'clientTag', title: 'Тег клиента', ...H },
  { key: 'clientPhone', title: 'Тел. клиента', ...H },
  { key: 'territory', title: 'Территория', ...H },
  { key: 'bonusType', title: 'Тип бонуса', ...H },
  { key: 'clientType', title: 'Тип клиента', ...H },
  { key: 'priceType', title: 'Тип цены', ...H },
  { key: 'legalName', title: 'Юр. назв.', ...H },
];

const ordersDef: ListDef = {
  title: 'Заявки',
  collection: 'orders',
  dateField: 'orderedAt',
  columns: orderColumns,
  filters: [
    { key: 'status', label: 'Статус заявки', options: ORDER_STATUSES },
    { key: 'kind', label: 'Тип заявки', options: ORDER_KINDS },
    { key: 'clientCategory', label: 'Категория клиента' },
    { key: 'territory', label: 'Территория' },
    { key: 'supervisor', label: 'Супервайзер' },
    { key: 'agent', label: 'Агент' },
    { key: 'expeditor', label: 'Экспедитор' },
    { key: 'priceType', label: 'Тип цены' },
    { key: 'direction', label: 'Направление торговли' },
    { key: 'warehouse', label: 'Склад' },
    { key: 'tag', label: 'Тег заказа' },
  ],
  kpis: (rows) =>
    ['Новый', 'Отгружен', 'Доставлен'].map((s) => ({
      label: s,
      value: rows.filter((r) => r.status === s).length,
      sub: `${money(rows.filter((r) => r.status === s).reduce((a, r) => a + r.total, 0))} сум`,
    })),
  create: { href: '/orders/new', label: 'Новый заказ' },
  createMenu: [
    { label: 'Возврат с полки', href: '/orders/new/return' },
    { label: 'Обмен', href: '/orders/new/exchange' },
  ],
  extraButtons: [
    {
      label: 'Накладные',
      items: [
        { label: 'Накладные', onClick: (rows, sel) => printOrders('invoice', rows, sel) },
        { label: "Yuk xatlari (o'zbekcha)", onClick: (rows, sel) => printOrderIds('invoice', pickOrders(rows, sel).map((r) => r.id), { lang: 'uz' }) },
        { label: 'Накладные (Excel)', onClick: (rows, sel) => ordersXlsx('invoices', pickOrders(rows, sel).map((r) => r.id)) },
        { label: "Yuk xatlari (Excel, o'zbekcha)", onClick: (rows, sel) => ordersXlsx('invoices', pickOrders(rows, sel).map((r) => r.id), 'uz') },
        { label: 'Загрузочный лист по агентам (Excel)', onClick: (rows, sel) => ordersXlsx('load-sheets', pickOrders(rows, sel).map((r) => r.id)) },
        { label: "Yuklash varaqasi agentlar bo'yicha (Excel, o'zbekcha)", onClick: (rows, sel) => ordersXlsx('load-sheets', pickOrders(rows, sel).map((r) => r.id), 'uz') },
        { label: 'Загрузочный лист склада', onClick: (rows, sel) => printOrders('load-sheet', rows, sel) },
        { label: 'Лист экспедитора', onClick: (rows, sel) => printOrders('expeditor-sheet', rows, sel) },
        { label: 'Реестр', onClick: (rows, sel) => printOrders('registry', rows, sel) },
        { label: 'Одним файлом (PDF)', onClick: (rows, sel) => printOrders('invoice', rows, sel) },
        { label: 'Экспорт для 1С (CSV)', onClick: (rows, sel) => export1c(pickOrders(rows, sel)) },
        { label: 'Принтеры и шаблоны', href: '/settings/printers' },
      ],
    },
  ],
  selectionSummary: (rs) => (
    <>
      на сумму <b>{money(rs.reduce((a, r) => a + (Number(r.total) || 0), 0))} сум</b>
    </>
  ),
  bulk: [
    { label: 'Статус: Отгружен', patch: { status: 'Отгружен' }, confirm: 'Отгрузить выбранные заказы? Товар спишется со склада по FIFO, долг клиента вырастет.', onRun: (ids) => logMany(ids, 'Отгружен') },
    { label: 'Статус: Доставлен', patch: { status: 'Доставлен' }, onRun: (ids) => logMany(ids, 'Доставлен') },
    { label: 'Отменить', patch: { status: 'Отменён' }, confirm: 'Отменить выбранные заказы? Отгруженный товар вернётся на склад.', onRun: (ids) => logMany(ids, 'Отменён') },
    { label: 'Доп. статус', form: [{ key: 'subStatus', label: 'Доп. статус', type: 'select', options: ['На сборке', 'Собран', 'Ждёт машину', ''] }] },
    { label: 'Прикрепить экспедитора', form: [{ key: 'expeditor', label: 'Экспедитор', type: 'select', options: () => options('expeditors'), required: true }] },
    { label: 'Дата отгрузки', form: [{ key: 'shipDate', label: 'Дата отгрузки', type: 'date', required: true }] },
    {
      label: 'Приход в кассу',
      form: [
        { key: 'cashbox', label: 'Касса', type: 'select', options: () => options('cashboxes'), required: true, default: 'Основная касса' },
        { key: 'method', label: 'Способ оплаты', type: 'select', options: () => options('paymentMethods'), required: true, default: 'Наличные' },
        { key: 'mode', label: 'Сумма', type: 'select', options: ['Остаток долга по заказу', 'Полная сумма заказа'], default: 'Полная сумма заказа' },
      ],
      // сервер: оплаты создаются через массовое действие адаптера заказов (ошибка покажется уведомлением)
      patchFrom: (v) => (isServerMode() ? { __cashIn: v } : {}),
      onRun: (_ids, rows, v) => {
        if (!isServerMode()) cashIn(rows, v!);
      },
    },
    { label: 'Собрать заказ (общий итог)', onRun: (ids) => printOrderIds('load-sheet', ids, { title: 'Сборка заказов: общий итог' }) },
    { label: 'Показать на карте', onRun: (ids) => showOnMap(ids) },
  ],
  pageSize: 20,
};

// ---------- создание заказа ----------
function ClientPicker({ onPick }: { onPick: (c: Row) => void }) {
  return (
    <ListPage
      def={{
        title: 'Новый заказ: выберите клиента',
        collection: 'clients',
        columns: [
          { key: 'code', title: 'ID' },
          { key: 'name', title: 'Клиент' },
          { key: 'phone', title: 'Телефон' },
          { key: 'agent', title: 'Агент' },
          { key: 'day', title: 'День' },
          { key: 'territory', title: 'Территория' },
          { key: 'address', title: 'Адрес' },
          { key: 'balance', title: 'Баланс', kind: 'money' },
          { key: 'pick', title: '', render: (r) => <button className="btn sm primary" onClick={() => onPick(r)}>Выбрать</button> },
        ],
        filters: [
          { key: 'agent', label: 'Агент' },
          { key: 'territory', label: 'Территория' },
          { key: 'category', label: 'Категория клиента' },
          { key: 'day', label: 'День посещения' },
        ],
      }}
    />
  );
}

const toDocLines = (orderId: string): DocLine[] =>
  db.orderLines
    .filter((l) => l.orderId === orderId && !l.bonus)
    .map((l) => {
      const p = db.products.find((x) => x.id === l.productId)!;
      const blocks = Math.trunc(l.qty / p.inBlock);
      return { productId: p.id, name: p.name, category: p.category, price: l.price, blocks, qty: l.qty - blocks * p.inBlock, inBlock: p.inBlock, discount: l.discount ?? 0, stock: db.stock.find((s) => s.productId === p.id)?.available ?? 0 };
    });

/** Серверный режим: заказ со строками подгружается с сервера в кэш `db`. */
function useServerOrder(id?: string | null) {
  const server = isServerMode();
  const q = useQuery({ queryKey: ['orders', 'one', id], queryFn: () => ordersApi.get(id!), enabled: server && !!id });
  return { loading: server && !!id && q.isLoading, error: q.error, refetch: q.refetch };
}
const firstName = (coll: string) => (db[coll] ?? []).find((r) => r.active !== false)?.name;

export function OrderCreatePage({ kind: kindProp = 'Продажа', editId }: { kind?: string; editId?: string }) {
  const [params] = useSearchParams();
  const loaded = useServerOrder(editId ?? params.get('copy'));
  const source = db.orders.find((o) => o.id === (editId ?? params.get('copy')));
  const kind = source?.kind ?? kindProp;
  const [client, setClient] = useState<Row | null>(() => db.clients.find((c) => c.id === (source?.clientId ?? params.get('client'))) ?? null);
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  if (loaded.loading) return <div className="empty">Загрузка…</div>;
  if (editId && !source) return <div className="empty">{loaded.error ? errorText(loaded.error) : 'Заказ не найден'}</div>;
  if (editId && source && source.status !== 'Новый') return <div className="empty">Заказ в статусе «{source.status}» редактировать нельзя — сначала верните его в «Новый».</div>;
  if (!client) return <ClientPicker onPick={setClient} />;
  const agent = db.agents.find((a) => a.name === client.agent);
  const title = editId ? `Редактирование ${source!.code}` : source ? `Копия ${source.code}` : kind === 'Продажа' ? 'Новый заказ' : kind === 'Обмен' ? 'Новый обмен' : 'Возврат с полки';
  const base = source
    ? { orderedAt: editId ? localInput(source.orderedAt) : localInput(), shipDate: editId ? localDay(source.shipDate) : '', agent: source.agent, priceType: source.priceType, direction: source.direction, warehouse: source.warehouse, paymentMethod: source.paymentMethod, bonus: 'Авто бонус', tag: source.tag, comment: source.comment }
    : isServerMode()
      ? // на сервере — только существующие значения справочников; пустое поле сервер заполнит сам
        { orderedAt: localInput(), agent: client.agent, priceType: client.priceType || firstName('priceTypes'), direction: agent?.direction, warehouse: db.warehouses.find((w) => w.direction === agent?.direction && w.kind !== 'Брак')?.name, paymentMethod: firstName('paymentMethods'), bonus: 'Без бонуса' }
      : { orderedAt: localInput(), agent: client.agent, priceType: 'Продажа', direction: agent?.direction, warehouse: db.warehouses.find((w) => w.direction === agent?.direction)?.name, paymentMethod: 'Наличные', bonus: 'Авто бонус' };
  return (
    <DocumentEditor
      title={`${title} · ${client.name}`}
      back={editId ? `/orders/${editId}` : '/orders'}
      showDiscount={kind === 'Продажа'}
      initialLines={source ? toDocLines(source.id) : undefined}
      initial={base}
      headerFields={[
        { key: 'orderedAt', label: 'Дата заявки', type: 'datetime', required: true },
        { key: 'shipDate', label: 'Дата отгрузки', type: 'date' },
        { key: 'agent', label: 'Агент', type: 'select', options: () => options('agents'), required: true },
        { key: 'priceType', label: 'Тип цены', type: 'select', options: () => options('priceTypes'), required: true },
        { key: 'direction', label: 'Направление торговли', type: 'select', options: () => options('tradeDirections'), required: true },
        { key: 'warehouse', label: 'Склад (по направлению)', type: 'select', options: () => options('warehouses') },
        ...(kind === 'Продажа'
          ? [
              { key: 'paymentMethod', label: 'Условие оплаты', type: 'select' as const, options: () => options('paymentMethods') },
              { key: 'paymentDue', label: 'Срок оплаты', type: 'date' as const },
              { key: 'bonus', label: 'Бонус', type: 'select' as const, options: ['Авто бонус', 'Выбрать вручную', 'Без бонуса'] },
            ]
          : [{ key: 'reason', label: 'Причина возврата', type: 'select' as const, options: () => options('returnReasons'), required: true }]),
        { key: 'tag', label: 'Тег заказа', type: 'select', options: () => db.tags.filter((t) => t.scope === 'Заказ').map((t) => t.name) },
        { key: 'note', label: 'Примечание', type: 'select', options: () => options('orderComments') },
      ]}
      submitLabels={editId ? ['Сохранить изменения'] : ['Сохранить и создать новый', 'Сохранить']}
      aside={({ total }) => {
        const after = client.debt + (kind === 'Продажа' ? total : -total);
        const violation = kind === 'Продажа' && after > client.creditLimit;
        return (
          <>
            <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <strong>{client.name}</strong>
              <span className="small muted">
                {client.contact} · {client.phone}
              </span>
              <div className="kv" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <div>Долг сейчас</div>
                <div className={client.debt ? 'danger' : ''}>{money(client.debt)}</div>
                <div>Лимит долга</div>
                <div>{money(client.creditLimit)}</div>
                <div>Долг после заказа</div>
                <div className={violation ? 'danger' : ''}>{money(after)}</div>
              </div>
            </div>
            {violation && <div className="alert warn">Долг превысит лимит. Заказ сохранится как «Новый» с этим замечанием.</div>}
          </>
        );
      }}
      onSubmit={async (label, { values, lines, total }) => {
        if (isServerMode()) {
          try {
            const saved = await ordersApi.save(kind, client, values, lines, editId, editId ? undefined : source?.id);
            qc.invalidateQueries({ queryKey: ['orders'] });
            toast(saved.violation ? `Заказ ${saved.code} сохранён. Замечания: ${saved.violation}` : `Заказ ${saved.code} сохранён`);
            if (editId || label === 'Сохранить') nav(`/orders/${saved.id}`);
            else setClient(null);
          } catch (e) {
            toast(errorText(e));
          }
          return;
        }
        const violation = kind === 'Продажа' && client.debt + total > client.creditLimit;
        const mkLines = (orderId: string) =>
          lines.forEach((l) => db.orderLines.push({ id: newId('ol'), orderId, product: l.name, productId: l.productId, price: l.price, blocks: l.blocks, qty: l.blocks * l.inBlock + l.qty, discount: l.discount, sum: Math.round(l.price * (l.blocks * l.inBlock + l.qty) * (1 - l.discount / 100)), bonus: false }));
        if (editId && source) {
          Object.assign(source, {
            agent: values.agent, warehouse: values.warehouse, direction: values.direction, priceType: values.priceType, paymentMethod: values.paymentMethod,
            orderedAt: values.orderedAt, shipDate: values.shipDate, tag: values.tag ?? '', comment: values.comment ?? '',
            total: kind === 'Возврат с полки' ? -total : total, qty: lines.reduce((s, l) => s + l.blocks * l.inBlock + l.qty, 0),
            status: 'Новый', violation: violation ? 'Превышен лимит долга' : '', updatedAt: new Date().toISOString(),
          });
          db.orderLines = db.orderLines.filter((l) => l.orderId !== source.id);
          mkLines(source.id);
          qc.invalidateQueries({ queryKey: ['orders'] });
          toast('Изменения сохранены');
          return nav(`/orders/${source.id}`);
        }
        const id = newId('o');
        db.orders.unshift({
          id,
          code: `ORD-${String(41301 + db.orders.length).padStart(6, '0')}`,
          kind,
          status: 'Новый',
          violation: violation ? 'Превышен лимит долга' : '',
          subStatus: '',
          client: client.name,
          clientId: client.id,
          clientBalance: client.balance,
          territory: client.territory,
          agent: values.agent,
          supervisor: agent?.supervisor,
          expeditor: '',
          warehouse: values.warehouse,
          direction: values.direction,
          priceType: values.priceType,
          paymentMethod: values.paymentMethod,
          total: kind === 'Возврат с полки' ? -total : total,
          debtLeft: 0,
          qty: lines.reduce((s, l) => s + l.blocks * l.inBlock + l.qty, 0),
          orderedAt: values.orderedAt,
          shipDate: values.shipDate,
          tag: values.tag ?? '',
          comment: values.comment ?? '',
          createdBy: 'Администратор',
          source: 'Веб',
          baseOrder: params.get('copy') ? source?.code ?? '' : '',
          createdAt: new Date().toISOString(),
        });
        mkLines(id);
        qc.invalidateQueries({ queryKey: ['orders'] });
        toast('Заказ сохранён');
        if (label === 'Сохранить') nav(`/orders/${id}`);
        else setClient(null);
      }}
    />
  );
}

// ---------- просмотр заказа ----------
const NEXT: Record<string, string[]> = {
  Новый: ['Отгружен', 'Отменён'],
  Отгружен: ['Доставлен', 'Возврат', 'Отменён'],
  Доставлен: ['Возврат'],
};
export function OrderViewPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const m = useMutate('orders');
  const qc = useQueryClient();
  const [, force] = useState(0);
  const loaded = useServerOrder(id);
  const server = isServerMode();
  const o = db.orders.find((x) => x.id === id);
  if (loaded.loading) return <div className="empty">Загрузка…</div>;
  if (!o) return <div className="empty">{loaded.error ? errorText(loaded.error) : 'Заказ не найден'}</div>;
  const action = params.get('action');
  const closeAction = () => setParams({}, { replace: true });
  const lines = db.orderLines.filter((l) => l.orderId === o.id);
  const payments = db.payments.filter((p) => p.order === o.code);
  const refresh = (msg: string) => {
    if (server) qc.invalidateQueries({ queryKey: ['orders'] });
    else m.update.mutate({ id: o.id, patch: {} });
    force((x) => x + 1);
    toast(msg);
  };
  /** Серверная операция: при ошибке — сообщение, при успехе — обновление страницы. */
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      refresh(msg);
      return true;
    } catch (e) {
      toast(errorText(e));
      return false;
    }
  };
  const setStatus = (st: string) => {
    if (server) return run(() => ordersApi.action(o.id, actionFor(o.status, st)), `Статус: ${st}`);
    logStatus(o, st);
    Object.assign(o, { status: st, violation: st === 'Новый' ? '' : o.violation });
    refresh(`Статус: ${st}`);
  };
  const editable = o.status === 'Новый';
  const kv: [string, ReactNode][] = [
    ['Клиент', <Link to={`/clients/${o.clientId}`}>{o.client}</Link>],
    ['Тип', o.kind],
    ['Заявка-основание', o.baseOrder ? <Link to={`/orders/${db.orders.find((x) => x.code === o.baseOrder)?.id ?? ''}`}>{o.baseOrder}</Link> : '—'],
    ['Создал', o.createdBy],
    ['Источник', o.source],
    ['Дата заявки', dateTime(o.orderedAt)],
    ['Дата отгрузки (план)', dateTime(o.shipDate)] as [string, ReactNode],
    ...(o.shippedAt ? [['Отгружен (факт)', dateTime(o.shippedAt)] as [string, ReactNode]] : []),
    ['Направление', o.direction],
    ['Склад', o.warehouse],
    ['Тип цены', o.priceType],
    ['Условие оплаты', o.paymentMethod],
    ['Агент', o.agent],
    ['Экспедитор', o.expeditor || '—'],
    ['Доп. статус', o.subStatus || '—'],
    ['Комментарий', o.comment || '—'],
    ['Тег', o.tag || '—'],
  ];
  return (
    <div className="page">
      <div className="page-head">
        <div className="row">
          <button className="icon-btn" style={{ border: '1px solid var(--line)', background: '#fff' }} onClick={() => nav('/orders')} aria-label="Назад">
            <ArrowLeft size={18} />
          </button>
          <h1>Заказ {o.code}</h1>
          <Badge>{o.status}</Badge>
        </div>
        <div className="row">
          <button className="btn" onClick={() => nav(`/orders/new?copy=${o.id}`)}>
            <Copy size={16} /> Копировать
          </button>
          <Dropdown
            label="Печать"
            icon={<Printer size={16} />}
            items={[
              { label: 'Накладная', onClick: () => printOrderIds('invoice', [o.id]) },
              { label: "Yuk xati (o'zbekcha)", onClick: () => printOrderIds('invoice', [o.id], { lang: 'uz' }) },
              { label: 'Накладная (Excel)', onClick: () => ordersXlsx('invoices', [o.id]) },
              { label: "Yuk xati (Excel, o'zbekcha)", onClick: () => ordersXlsx('invoices', [o.id], 'uz') },
              { label: 'Загрузочный лист', onClick: () => printOrderIds('load-sheet', [o.id]) },
              { label: 'Лист экспедитора', onClick: () => printOrderIds('expeditor-sheet', [o.id]) },
            ]}
          />
          <button className="btn" onClick={() => setParams({ action: 'quick' })}>
            Быстрое редактирование
          </button>
          <button className="btn" onClick={() => nav(`/orders/${o.id}/edit`)} disabled={!editable} title={editable ? '' : 'Редактировать можно заказ в статусе «Новый»'}>
            <Pencil size={16} /> Редактировать
          </button>
          {['Отгружен', 'Доставлен'].includes(o.status) && (
            <button className="btn" onClick={() => setParams({ action: 'partial' })}>
              Частичный возврат
            </button>
          )}
          {NEXT[o.status] && <Dropdown primary label="Изменить статус" right items={NEXT[o.status].map((st) => ({ label: st, onClick: () => setStatus(st) }))} />}
        </div>
      </div>
      {o.status === 'Новый' && o.violation && (
        <div className="alert warn">
          Замечания: <strong>{o.violation}</strong>. Баланс клиента {money(o.clientBalance)} сум.
        </div>
      )}
      <div className="grid-2">
        <div className="card">
          <div className="kv">
            {kv.map(([k, v]) => [<div key={k + 'k'}>{k}</div>, <div key={k + 'v'}>{v}</div>])}
          </div>
        </div>
        <div className="card">
          <div className="card-head">
            <h2>История статусов</h2>
          </div>
          <DataTable
            footer={false}
            columns={[
              { key: 'at', title: 'Когда', kind: 'datetime' },
              { key: 'status', title: 'Статус', kind: 'status' },
              { key: 'by', title: 'Кто' },
            ]}
            rows={(o.statusLog ?? defaultLog(o)).map((x: Row, i: number) => ({ ...x, id: String(i) }))}
          />
          <div className="card-head" style={{ borderTop: '1px solid var(--line-2)' }}>
            <h2>Оплаты по заказу</h2>
          </div>
          <DataTable
            footer={false}
            onRowClick={(r) => nav(`/finance/payments/${r.id}`)}
            columns={[
              { key: 'code', title: 'Оплата' },
              { key: 'date', title: 'Дата', kind: 'date' },
              { key: 'amount', title: 'Сумма', kind: 'money', total: true },
              { key: 'collector', title: 'Принял' },
              { key: 'status', title: 'Статус', kind: 'status' },
            ]}
            rows={payments}
          />
        </div>
      </div>
      <div className="card">
        <div className="card-head">
          <h2>Товары</h2>
        </div>
        <DataTable
          footer={false}
          columns={[
            { key: 'product', title: 'Товар', link: (r) => `/products/${r.productId}` },
            { key: 'price', title: 'Цена', kind: 'money' },
            { key: 'blocks', title: 'В блоках', kind: 'number', total: true },
            { key: 'qty', title: 'В штуках', kind: 'number', total: true },
            { key: 'discount', title: 'Скидка', kind: 'percent' },
            { key: 'sum', title: 'Сумма', kind: 'money', total: true },
            { key: 'ret', title: 'Возврат (шт)', kind: 'number', total: true },
          ]}
          rows={lines.map((l) => ({ ...l, ret: l.ret ?? 0 }))}
          pageSize={100}
        />
      </div>

      {action === 'quick' && (
        <FormModal
          def={{
            title: `${o.code}: быстрое редактирование`,
            fields: [
              { key: 'shipDate', label: 'Дата отгрузки', type: 'date' },
              { key: 'expeditor', label: 'Экспедитор', type: 'select', options: () => options('expeditors') },
              { key: 'subStatus', label: 'Доп. статус', type: 'select', options: ['', 'На сборке', 'Собран', 'Ждёт машину'] },
              { key: 'tag', label: 'Тег', type: 'select', options: () => ['', ...db.tags.filter((t) => t.scope === 'Заказ').map((t) => t.name)] },
              { key: 'comment', label: 'Комментарий', type: 'textarea', span: 'all' },
            ],
          }}
          initial={{ shipDate: String(o.shipDate ?? '').slice(0, 10), expeditor: o.expeditor, subStatus: o.subStatus, tag: o.tag, comment: o.comment }}
          onClose={closeAction}
          onSave={async (v) => {
            if (server) {
              if (await run(() => ordersApi.patch(o.id, v), 'Сохранено')) closeAction();
              return;
            }
            Object.assign(o, v, { updatedAt: new Date().toISOString() });
            closeAction();
            refresh('Сохранено');
          }}
        />
      )}
      {action === 'partial' && (
        <PartialReturnModal
          order={o}
          onClose={closeAction}
          onServer={async (items, comment) => {
            if (await run(() => ordersApi.action(o.id, 'partial_return', { lines: items, comment }), 'Частичный возврат оформлен')) closeAction();
          }}
          onDone={() => (closeAction(), refresh('Частичный возврат оформлен'))}
        />
      )}
    </div>
  );
}

function PartialReturnModal({ order, onClose, onDone, onServer }: { order: Row; onClose: () => void; onDone: () => void; onServer: (items: { line_id: string; qty: number }[], comment: string) => void }) {
  const lines = db.orderLines.filter((l) => l.orderId === order.id);
  const [ret, setRet] = useState<Record<string, number>>({});
  const [reason, setReason] = useState(db.returnReasons[0]?.name ?? '');
  const sum = lines.reduce((s, l) => s + Math.round((l.sum / Math.max(1, l.qty)) * (ret[l.id] ?? 0)), 0);
  const qty = Object.values(ret).reduce((s, x) => s + x, 0);
  return (
    <Modal
      wide
      title={`${order.code}: частичный возврат`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
          <button
            className="btn primary"
            disabled={!qty}
            onClick={() => {
              if (isServerMode()) {
                const items = lines.filter((l) => ret[l.id]).map((l) => ({ line_id: l.id, qty: ret[l.id] }));
                return onServer(items, `Частичный возврат: ${qty} шт (${reason})`);
              }
              lines.forEach((l) => {
                const r = ret[l.id] ?? 0;
                if (r) l.ret = (l.ret ?? 0) + r;
              });
              order.partialReturnQty = (order.partialReturnQty ?? 0) + qty;
              order.diffQty = -(order.partialReturnQty ?? 0);
              order.diffSum = (order.diffSum ?? 0) - sum;
              order.total -= sum;
              order.comment = [order.comment, `Частичный возврат: ${qty} шт (${reason})`].filter(Boolean).join('; ');
              logStatus(order, `${order.status} · частичный возврат`);
              onDone();
            }}
          >
            Оформить возврат {qty ? `· ${qty} шт · ${money(sum)} сум` : ''}
          </button>
        </>
      }
    >
      <label className="field" style={{ maxWidth: 320 }}>
        Причина возврата
        <select className="select" value={reason} onChange={(e) => setReason(e.target.value)}>
          {options('returnReasons').map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </label>
      <div className="table-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Товар</th>
              <th className="r">Отгружено, шт</th>
              <th className="r">Уже возвращено</th>
              <th className="r">Вернуть, шт</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const max = l.qty - (l.ret ?? 0);
              return (
                <tr key={l.id}>
                  <td>{l.product}</td>
                  <td className="r">{l.qty}</td>
                  <td className="r">{l.ret ?? 0}</td>
                  <td className="r">
                    <input className="input" type="number" min={0} max={max} style={{ width: 90, height: 30, textAlign: 'right' }} value={ret[l.id] ?? 0} onChange={(e) => setRet((s) => ({ ...s, [l.id]: Math.max(0, Math.min(max, Number(e.target.value) || 0)) }))} aria-label={`Вернуть: ${l.product}`} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="small muted">Товар вернётся на склад, долг клиента уменьшится на сумму возврата.</div>
    </Modal>
  );
}

function OrdersMapPage() {
  const [params] = useSearchParams();
  let selected: string[] = [];
  if (params.get('selected')) {
    try {
      selected = JSON.parse(sessionStorage.getItem('agentify.mapOrders') ?? '[]');
    } catch {
      selected = [];
    }
  }
  const pts = db.orders
    .filter((o) => (selected.length ? selected.includes(o.id) : ['Новый', 'Отгружен'].includes(o.status)))
    .map((o) => {
      const c = db.clients.find((x) => x.id === o.clientId)!;
      return { id: o.id, lat: c.lat, lng: c.lng, label: `${o.code} · ${o.client}`, sub: `${o.status} · ${money(o.total)} сум`, color: o.status === 'Новый' ? '#3b4fd9' : o.status === 'Отгружен' ? '#d9a20b' : '#d9822b' };
    });
  return (
    <div className="page">
      <PageHeader title="Заявки на карте" sub={selected.length ? `Выбранные заказы: ${pts.length}` : 'Новые и отгруженные заказы'}>
        <span className="row small">
          <span className="dot" style={{ background: '#3b4fd9' }} /> Новый <span className="dot" style={{ background: '#d9a20b' }} /> Отгружен
        </span>
      </PageHeader>
      <MapView points={pts} height={640} />
    </div>
  );
}

function OrderEditRoute() {
  const { id } = useParams();
  return <OrderCreatePage key={id} editId={id} />;
}

const IMPORT_LOG: Record<string, Row[]> = {};
export function ImportPage({ title, spec }: { title: string; spec: ImportSpec }) {
  const [open, setOpen] = useState(false);
  const [, force] = useState(0);
  const log = (IMPORT_LOG[title] = IMPORT_LOG[title] ?? []);
  return (
    <div className="page">
      <PageHeader title={title}>
        <button className="btn primary" onClick={() => setOpen(true)}>
          Загрузить файл
        </button>
      </PageHeader>
      <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="alert info">Порядок: скачайте шаблон → заполните → загрузите → проверьте ошибки → импортируйте корректные строки.</div>
        <div>
          <strong>Колонки шаблона:</strong> <span className="muted">{spec.headers.join(', ')}</span>
        </div>
        <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => downloadTemplate(title, spec.headers)}>
          Скачать шаблон
        </button>
      </div>
      <div className="card">
        <div className="card-head">
          <h2>История импорта</h2>
        </div>
        <DataTable columns={[{ key: 'date', title: 'Дата', kind: 'datetime' }, { key: 'file', title: 'Файл' }, { key: 'ok', title: 'Успешно', kind: 'number' }, { key: 'err', title: 'Ошибок', kind: 'number' }, { key: 'by', title: 'Кто' }]} rows={log} />
      </div>
      {open && (
        <ImportModal
          title={title}
          spec={spec}
          onClose={() => setOpen(false)}
          onDone={(r) => {
            log.unshift({ id: newId('imp'), date: new Date().toISOString(), by: 'Администратор', ...r });
            force((x) => x + 1);
          }}
        />
      )}
    </div>
  );
}

export const ordersPages: Record<string, () => ReactNode> = {
  '/orders': () => <ListPage def={ordersDef} />,
  '/orders/new': () => <OrderCreatePage />,
  '/orders/new/return': () => <OrderCreatePage kind="Возврат с полки" />,
  '/orders/new/exchange': () => <OrderCreatePage kind="Обмен" />,
  '/orders/:id': () => <OrderViewPage />,
  '/orders/:id/edit': () => <OrderEditRoute />,
  '/orders/rejects': () => (
    <ListPage
      def={{
        title: 'Отказы',
        sub: 'Визиты без заказа с указанием причины',
        collection: 'rejects',
        dateField: 'date',
        columns: [
          { key: 'date', title: 'Дата', kind: 'datetime' },
          { key: 'client', title: 'Клиент' },
          { key: 'agent', title: 'Агент' },
          { key: 'reason', title: 'Причина' },
          { key: 'photo', title: 'Фото' },
          { key: 'comment', title: 'Комментарий' },
        ],
        filters: [{ key: 'agent', label: 'Агент' }, { key: 'reason', label: 'Причина' }],
        detail: (r, close) => <RejectDetail r={r} onClose={close} />,
      }}
    />
  ),
  '/orders/online': () => (
    <ListPage
      def={{
        title: 'Онлайн-заявки',
        sub: 'Заказы, которые клиенты оформили сами (Telegram-бот / B2B-портал). Подключается позже.',
        rows: () => [],
        columns: [
          { key: 'date', title: 'Дата', kind: 'datetime' },
          { key: 'client', title: 'Клиент' },
          { key: 'contact', title: 'Контакт' },
          { key: 'sum', title: 'Сумма', kind: 'money' },
          { key: 'status', title: 'Статус', kind: 'status' },
        ],
      }}
    />
  ),
  '/orders/map': () => <OrdersMapPage />,
  '/orders/trips': () => (
    <ListPage
      def={{
        title: 'Рейсы',
        collection: 'trips',
        rowLink: (r) => `/orders/trips/${r.id}`,
        dateField: 'date',
        columns: [
          { key: 'code', title: 'Рейс' },
          { key: 'date', title: 'Дата', kind: 'date' },
          { key: 'vehicle', title: 'Автомобиль' },
          { key: 'expeditor', title: 'Экспедитор' },
          { key: 'orders', title: 'Заказов', kind: 'number', total: true },
          { key: 'sum', title: 'Сумма', kind: 'money', total: true },
          { key: 'status', title: 'Статус', kind: 'status' },
        ],
        filters: [{ key: 'expeditor', label: 'Экспедитор' }, { key: 'status', label: 'Статус' }],
        create: {
          title: 'Рейс',
          fields: [
            { key: 'date', label: 'Дата', type: 'date', required: true },
            { key: 'vehicle', label: 'Автомобиль', required: true },
            { key: 'expeditor', label: 'Экспедитор', type: 'select', options: () => options('expeditors'), required: true },
            { key: 'status', label: 'Статус', type: 'select', options: ['Загружается', 'В пути', 'Завершён'], default: 'Загружается' },
          ],
        },
      }}
    />
  ),
  '/orders/import': () => <ImportPage title="Импорт заказов" spec={ordersImport} />,
  '/orders/import-returns': () => <ImportPage title="Импорт возвратов с полки" spec={returnsImport} />,
  '/orders/import-statuses': () => <ImportPage title="Импорт статусов заявок" spec={statusesImport} />,
};
