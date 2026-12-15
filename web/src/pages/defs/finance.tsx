import { useState, type ReactNode } from 'react';
import type { Column, ListDef, Row } from '@/components/types';
import { ListPage } from '@/pages/ListPage';
import { DataTable } from '@/components/DataTable';
import { Kpi, Modal, MultiSelect, PageHeader, useToast } from '@/components/ui';
import { openPrint } from '@/lib/print';
import { db, newId } from '@/mocks/db';
import { options } from '@/api/client';
import { date, money } from '@/format';
import { CashTransferModal } from './details';
import { openModal } from '@/components/ModalHost';
import { useQuery } from '@tanstack/react-query';
import { tgApi } from '@/api/telegram';
import { isServerMode } from '@/api/auth';
import { errorText } from '@/api/http';
import { loadBalances, loadBusinessBalance, loadCashFlow, loadOrderDebts, loadPnl, loadStatement, loadTurnover } from '@/api/finance';
import { ServerReport } from './warehouse';

const payCols: Column[] = [
  { key: 'code', title: 'Оплата' },
  { key: 'date', title: 'Дата', kind: 'datetime' },
  { key: 'client', title: 'Клиент' },
  { key: 'order', title: 'Заказ' },
  { key: 'method', title: 'Способ' },
  { key: 'direction', title: 'Направление' },
  { key: 'amount', title: 'Сумма', kind: 'money', total: true },
  { key: 'collector', title: 'Принял' },
  { key: 'collectorRole', title: 'Роль', hidden: true },
  { key: 'cashbox', title: 'Касса' },
  { key: 'status', title: 'Статус', kind: 'status' },
  { key: 'clientConfirmed', title: 'Клиент подтвердил (бот)', hidden: true },
];

const paymentForm = {
  title: 'Оплата клиента',
  fields: [
    { key: 'date', label: 'Дата', type: 'datetime' as const, required: true },
    { key: 'client', label: 'Клиент', type: 'select' as const, options: () => options('clients'), required: true },
    { key: 'direction', label: 'Направление торговли', type: 'select' as const, options: () => options('tradeDirections'), required: true },
    { key: 'method', label: 'Способ оплаты', type: 'select' as const, options: () => options('paymentMethods'), required: true },
    { key: 'amount', label: 'Сумма, сум', type: 'money' as const, required: true },
    { key: 'cashbox', label: 'Касса', type: 'select' as const, options: () => options('cashboxes'), required: true },
    { key: 'order', label: 'Заказ (необязательно)' },
    { key: 'comment', label: 'Комментарий', type: 'textarea' as const, span: 'all' as const },
  ],
};

const paymentsDef: ListDef = {
  title: 'Оплаты клиентов',
  sub: 'Оплата, внесённая кассиром, сразу подтверждена. Оплата от агента/экспедитора уменьшает долг только после подтверждения кассиром.',
  collection: 'payments',
  dateField: 'date',
  columns: payCols,
  filters: [
    { key: 'status', label: 'Статус', options: ['Подтверждена', 'Не подтверждена'] },
    { key: 'method', label: 'Способ оплаты' },
    { key: 'direction', label: 'Направление' },
    { key: 'agent', label: 'Агент' },
    { key: 'collector', label: 'Принял' },
  ],
  kpis: (rows) => [
    { label: 'Подтверждено', value: money(rows.filter((r) => r.status === 'Подтверждена').reduce((s, r) => s + r.amount, 0)), color: 'var(--ok)' },
    { label: 'Ждёт подтверждения', value: money(rows.filter((r) => r.status !== 'Подтверждена').reduce((s, r) => s + r.amount, 0)), color: 'var(--warn)' },
    { label: 'Оплат', value: rows.length },
  ],
  create: { ...paymentForm, fields: paymentForm.fields },
  createLabel: 'Принять оплату',
  rowLink: (r) => `/finance/payments/${r.id}`,
  importExcel: true,
  importServer: 'payments',
};

const approvalDef: ListDef = {
  title: 'Подтверждение оплат',
  sub: 'Деньги, собранные агентами и экспедиторами. После подтверждения: приход в кассу + уменьшение долга клиента.',
  collection: 'payments',
  dateField: 'date',
  tabs: [
    { title: 'Ждут подтверждения', filter: (r) => r.status === 'Не подтверждена' },
    { title: 'Подтверждённые', filter: (r) => r.status === 'Подтверждена' },
  ],
  columns: payCols,
  rowLink: (r) => `/finance/payments/${r.id}`,
  filters: [{ key: 'collector', label: 'Принял' }, { key: 'collectorRole', label: 'Роль' }, { key: 'method', label: 'Способ оплаты' }],
  kpis: (rows) => [
    { label: 'Сумма в списке', value: money(rows.reduce((s, r) => s + r.amount, 0)) },
    { label: 'Сотрудников', value: new Set(rows.map((r) => r.collector)).size },
  ],
  bulk: [
    {
      label: 'Подтвердить (приход в кассу)',
      form: [{ key: 'cashbox', label: 'Касса', type: 'select', options: () => options('cashboxes'), required: true, get default() { return db.cashboxes.find((c) => c.active !== false)?.name; } }],
      patchFrom: (v) => ({ status: 'Подтверждена', cashbox: v.cashbox }),
    },
    { label: 'Отклонить', patch: { status: 'Отклонена' }, confirm: 'Отклонить выбранные оплаты?' },
  ],
};

// ---------- акт сверки ----------
function ReconciliationPage({ supplier }: { supplier?: boolean }) {
  const list = supplier ? options('suppliers') : options('clients');
  const [who, setWho] = useState<string[]>([list[0]]);
  const [from, setFrom] = useState(() => new Date().toLocaleDateString('sv-SE').slice(0, 8) + '01');
  const [to, setTo] = useState(() => new Date().toLocaleDateString('sv-SE'));
  const name = who[0];
  const [tg, setTg] = useState(false);
  const toast = useToast();
  const tgClient = supplier ? undefined : db.clients.find((x) => x.name === name);
  const server = isServerMode();
  const tgLinks = useQuery({
    queryKey: ['tg-bindings', 'client', tgClient?.id],
    queryFn: () => tgApi.bindings('client', tgClient!.id),
    enabled: server && tg && !!tgClient,
  });
  const tgLinked = server ? (tgLinks.data?.length ?? 0) > 0 : !!tgClient?.telegram;
  const partyId = (supplier ? db.suppliers : db.clients).find((x) => x.name === name)?.id;
  const sq = useQuery({
    queryKey: ['statement', supplier, partyId, from, to],
    queryFn: () => loadStatement(supplier ? 'supplier' : 'client', partyId!, from, to),
    enabled: server && !!partyId,
  });
  let rows: Row[];
  let opening: number;
  let closing: number | undefined;
  if (server) {
    rows = sq.data?.rows ?? [];
    opening = sq.data?.opening ?? 0;
    closing = sq.data?.closing ?? 0;
  } else if (supplier) {
    const s = db.suppliers.find((x) => x.name === name);
    opening = s ? s.balance : 0;
    rows = [
      ...db.purchases.filter((p) => p.supplier === name && p.status === 'Подтверждён').map((p) => ({ id: p.id, date: p.date, doc: `Поступление ${p.code}`, debit: 0, credit: p.sum })),
      ...db.supplierPayments.filter((p) => p.supplier === name).map((p) => ({ id: p.id, date: p.date, doc: `Оплата ${p.code}`, debit: p.amount, credit: 0 })),
    ];
  } else {
    const c = db.clients.find((x) => x.name === name);
    opening = c ? c.balance : 0;
    rows = [
      ...db.orders.filter((o) => o.client === name && ['Отгружен', 'Доставлен', 'Возврат'].includes(o.status)).map((o) => ({ id: o.id, date: o.shipDate, doc: `${o.kind} ${o.code}`, debit: o.total, credit: 0 })),
      ...db.payments.filter((p) => p.client === name && p.status === 'Подтверждена').map((p) => ({ id: p.id, date: p.date, doc: `Оплата ${p.code} (${p.method})`, debit: 0, credit: p.amount })),
    ];
  }
  if (!server) rows = rows.filter((r) => r.date.slice(0, 10) >= from && r.date.slice(0, 10) <= to).sort((a, b) => a.date.localeCompare(b.date));
  const dt = rows.reduce((s, r) => s + r.debit, 0);
  const ct = rows.reduce((s, r) => s + r.credit, 0);
  // серверный режим: opening — сальдо на начало периода; mock — текущее сальдо (как было)
  const start = server ? opening : opening + ct - dt;
  const end = server ? closing! : opening;
  const tgText = `Акт сверки за ${date(from)} — ${date(to)}\n${name}\nОтгружено: ${money(dt)} сум\nОплачено: ${money(ct)} сум\nСальдо на ${date(to)}: ${money(end)} сум${end < 0 ? ' (ваш долг)' : ''}\nПодтвердите, пожалуйста, акт кнопкой ниже.`;
  return (
    <div className="page">
      <PageHeader title={supplier ? 'Акт сверки с поставщиком' : 'Акт сверки с клиентом'}>
        <button className="btn" disabled={!name} onClick={() => openPrint('reconciliation', [], { title: supplier ? 'Акт сверки с поставщиком' : 'Акт сверки с клиентом', who: name, from, to, rows, dt, ct, end, supplier })}>
          Печать
        </button>
        {!supplier && (
          <button className="btn" disabled={!name} onClick={() => setTg(true)}>
            Отправить клиенту в Telegram
          </button>
        )}
      </PageHeader>
      <div className="card">
        <div className="filters">
          <div className="field" style={{ minWidth: 280 }}>
            {supplier ? 'Поставщик' : 'Клиент'}
            <MultiSelect single label="Выберите" options={list} value={who} onChange={setWho} />
          </div>
          <label className="field">
            Период с
            <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="field">
            по
            <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
      </div>
      <div className="grid-kpi">
        <Kpi label={`Сальдо на ${date(from)}`} value={money(start)} />
        <Kpi label={supplier ? 'Оплачено нами' : 'Отгружено'} value={money(dt)} />
        <Kpi label={supplier ? 'Поступило товара' : 'Оплачено'} value={money(ct)} />
        <Kpi label={`Сальдо на ${date(to)}`} value={<span className={end < 0 ? 'danger' : ''}>{money(end)}</span>} sub={sq.error ? errorText(sq.error) : 'минус — долг'} />
      </div>
      <div className="card">
        {tg && (
          <Modal
            title="Отправить акт сверки в Telegram"
            onClose={() => setTg(false)}
            footer={
              <>
                <button className="btn" onClick={() => setTg(false)}>
                  Отмена
                </button>
                <button
                  className="btn primary"
                  disabled={!tgLinked}
                  onClick={async () => {
                    if (server) {
                      try {
                        await tgApi.sendAct(tgClient!.id, from, to);
                        toast('Акт поставлен в очередь: клиент получит его в Telegram файлом Excel');
                        setTg(false);
                      } catch (e) {
                        toast(errorText(e));
                      }
                      return;
                    }
                    db.telegramOutbox = [{ id: newId('tg'), at: new Date().toISOString(), to: name, text: tgText, status: 'В очереди' }, ...(db.telegramOutbox ?? [])];
                    toast('Акт поставлен в очередь отправки через Telegram-бот');
                    setTg(false);
                  }}
                >
                  Отправить
                </button>
              </>
            }
          >
            {!tgLinked && !(server && tgLinks.isLoading) && <div className="alert warn">Клиент ещё не подключил Telegram-бота. Подключить можно в карточке клиента — кнопка «Telegram».</div>}
            {server ? (
              <div className="small muted">Клиент получит акт сверки за выбранный период: итоги сообщением и подробный акт файлом Excel.</div>
            ) : (
              <div className="small muted">Текст сообщения:</div>
            )}
            {!server && <pre className="card card-pad" style={{ whiteSpace: 'pre-wrap', margin: 0, fontFamily: 'inherit' }}>{tgText}</pre>}
          </Modal>
        )}
        <DataTable
          columns={[
            { key: 'date', title: 'Дата', kind: 'date' },
            { key: 'doc', title: 'Документ' },
            { key: 'debit', title: supplier ? 'Дебет (оплата)' : 'Дебет (отгрузка)', kind: 'money', total: true },
            { key: 'credit', title: supplier ? 'Кредит (поступление)' : 'Кредит (оплата)', kind: 'money', total: true },
          ]}
          rows={rows}
          pageSize={50}
        />
      </div>
    </div>
  );
}

// ---------- computed ----------
const balances = () =>
  db.clients.map((c) => {
    const parts = db.tradeDirections.map((_d, i) => Math.round((c.balance * [0.5, 0.3, 0.2][i]) / 1000) * 1000);
    return { id: c.id, code: c.code, name: c.name, agent: c.agent, territory: c.territory, category: c.category, d0: parts[0], d1: parts[1], d2: parts[2], balance: c.balance, limit: c.creditLimit, overdue: c.debt > 0 && c.id.endsWith('7') ? 'Да' : '—' };
  });
const turnover = () =>
  db.clients.slice(0, 120).map((c) => {
    const shipped = db.orders.filter((o) => o.clientId === c.id && ['Отгружен', 'Доставлен'].includes(o.status)).reduce((s, o) => s + o.total, 0);
    const paid = db.payments.filter((p) => p.clientId === c.id && p.status === 'Подтверждена').reduce((s, p) => s + p.amount, 0);
    return { id: c.id, name: c.name, agent: c.agent, start: c.balance - paid + shipped, shipped, paid, end: c.balance };
  });
const cashflow = () => {
  const rows: Row[] = [
    ...db.payments.filter((p) => p.status === 'Подтверждена').map((p) => ({ id: p.id, date: p.date, cashbox: p.cashbox, kind: 'Оплата клиента', who: p.client, in: p.amount, out: 0 })),
    ...db.expenses.map((e) => ({ id: e.id, date: e.date, cashbox: e.cashbox, kind: `Расход: ${e.article}`, who: e.createdBy, in: 0, out: e.amount })),
    ...db.supplierPayments.map((s) => ({ id: s.id, date: s.date, cashbox: s.cashbox, kind: 'Оплата поставщику', who: s.supplier, in: 0, out: s.amount })),
    ...db.cashIncomes.map((c) => ({ id: c.id, date: c.date, cashbox: c.cashbox, kind: c.article, who: '', in: c.amount, out: 0 })),
  ];
  return rows.sort((a, b) => b.date.localeCompare(a.date));
};

function PnlPage() {
  const sales = db.orders.filter((o) => ['Отгружен', 'Доставлен'].includes(o.status)).reduce((s, o) => s + o.total, 0);
  const returns = Math.abs(db.orders.filter((o) => o.kind === 'Возврат с полки' || o.status === 'Возврат').reduce((s, o) => s + Math.abs(o.total), 0));
  const cogs = Math.round((sales - returns) * 0.78);
  const writeoffs = db.writeoffs.reduce((s, w) => s + w.sum, 0);
  const bonuses = Math.round(sales * 0.012);
  const exp = db.expenseArticles.map((a) => [a.name, db.expenses.filter((e) => e.article === a.name && !e.excludePnl).reduce((s, e) => s + e.amount, 0)] as [string, number]);
  const opex = exp.reduce((s, [, v]) => s + v, 0);
  const gross = sales - returns - cogs - writeoffs - bonuses;
  const lines: [string, number, boolean?][] = [
    ['Выручка (отгрузки)', sales, true],
    ['Возвраты', -returns],
    ['Себестоимость (FIFO)', -cogs],
    ['Списания', -writeoffs],
    ['Бонусные товары', -bonuses],
    ['Валовая прибыль', gross, true],
    ...exp.map(([n, v]) => [`  ${n}`, -v] as [string, number]),
    ['Операционные расходы', -opex, true],
    ['Чистая прибыль', gross - opex, true],
  ];
  return (
    <div className="page">
      <PageHeader title="P&L (прибыли и убытки)" sub="Декабрь 2026 · расходы с отметкой «не учитывать в P&L» исключены" />
      <div className="card" style={{ maxWidth: 720 }}>
        <table className="tbl">
          <tbody>
            {lines.map(([n, v, b]) => (
              <tr key={n} style={b ? { background: 'var(--head)', fontWeight: 700 } : undefined}>
                <td style={{ whiteSpace: 'pre' }}>{n}</td>
                <td className={`r ${v < 0 ? 'danger' : ''}`}>{money(v)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function BusinessBalancePage() {
  const stock = db.stock.reduce((s, x) => s + x.sum, 0);
  const cash = db.cashboxes.reduce((s, c) => s + c.balance, 0);
  const receivable = db.clients.reduce((s, c) => s + c.debt, 0);
  const onHands = db.employeeBalances.reduce((s, e) => s + e.unconfirmed, 0);
  const payable = Math.abs(db.suppliers.reduce((s, x) => s + x.balance, 0));
  const assets = stock + cash + receivable + onHands;
  return (
    <div className="page">
      <PageHeader title="Баланс бизнеса" sub="На 13.12.2026" />
      <div className="grid-kpi">
        <Kpi label="Активы" value={money(assets)} />
        <Kpi label="Обязательства" value={money(payable)} />
        <Kpi label="Капитал" value={money(assets - payable)} color="var(--accent)" />
      </div>
      <div className="grid-2">
        <div className="card">
          <div className="card-head"><h2>Активы</h2></div>
          <div className="kv">
            {[['Товар на складах (по себестоимости)', stock], ['Деньги в кассах', cash], ['Дебиторская задолженность клиентов', receivable], ['Деньги у сотрудников (не сданы)', onHands]].map(([k, v]) => [<div key={k + 'k'}>{k}</div>, <div key={k + 'v'} className="r">{money(v)}</div>])}
          </div>
        </div>
        <div className="card">
          <div className="card-head"><h2>Обязательства</h2></div>
          <div className="kv">
            {[['Долг поставщикам', payable]].map(([k, v]) => [<div key={k + 'k'}>{k}</div>, <div key={k + 'v'}>{money(v)}</div>])}
          </div>
        </div>
      </div>
    </div>
  );
}

const expenseForm = {
  title: 'Расход',
  fields: [
    { key: 'date', label: 'Дата', type: 'datetime' as const, required: true },
    { key: 'cashbox', label: 'Касса', type: 'select' as const, options: () => options('cashboxes'), required: true },
    { key: 'fund', label: 'Фонд', type: 'select' as const, options: () => options('expenseFunds') },
    { key: 'article', label: 'Статья', type: 'select' as const, options: () => options('expenseArticles'), required: true },
    { key: 'amount', label: 'Сумма', type: 'money' as const, required: true },
    { key: 'excludePnl', label: 'Не учитывать в P&L', type: 'checkbox' as const },
    { key: 'comment', label: 'Комментарий', type: 'textarea' as const, span: 'all' as const },
  ],
};

const mockPages: Record<string, () => ReactNode> = {
  '/finance/payments': () => <ListPage def={paymentsDef} />,
  '/finance/approval': () => <ListPage def={approvalDef} />,
  '/finance/reconciliation': () => <ReconciliationPage />,
  '/finance/reconciliation-territories': () => (
    <ListPage
      def={{
        title: 'Акт сверки по территориям',
        rows: () =>
          db.territories.map((t) => {
            const cs = db.clients.filter((c) => c.territory === t.name);
            return { id: t.id, territory: t.name, clients: cs.length, debtors: cs.filter((c) => c.debt).length, debt: -cs.reduce((s, c) => s + c.debt, 0) };
          }),
        columns: [
          { key: 'territory', title: 'Территория' },
          { key: 'clients', title: 'Клиентов', kind: 'number', total: true },
          { key: 'debtors', title: 'С долгом', kind: 'number', total: true },
          { key: 'debt', title: 'Сальдо', kind: 'money', total: true },
        ],
        dateField: 'none',
      }}
    />
  ),
  '/finance/turnover': () => (
    <ListPage
      def={{
        title: 'Обороты по всем клиентам',
        rows: turnover,
        columns: [
          { key: 'name', title: 'Клиент' },
          { key: 'agent', title: 'Агент' },
          { key: 'start', title: 'Сальдо на начало', kind: 'money', total: true },
          { key: 'shipped', title: 'Отгружено', kind: 'money', total: true },
          { key: 'paid', title: 'Оплачено', kind: 'money', total: true },
          { key: 'end', title: 'Сальдо на конец', kind: 'money', total: true },
        ],
        filters: [{ key: 'agent', label: 'Агент' }],
        dateField: 'none',
      }}
    />
  ),
  '/finance/debts-staff': () => (
    <ListPage
      def={{
        title: 'Долги по агентам и экспедиторам',
        sub: 'Сумма долгов клиентов, закреплённых за сотрудником',
        rows: () =>
          [...db.agents.slice(0, 15).map((a) => ({ id: a.id, name: a.name, role: 'Агент', cs: db.clients.filter((c) => c.agent === a.name) })), ...db.expeditors.map((e) => ({ id: e.id, name: e.name, role: 'Экспедитор', cs: db.clients.filter((c) => c.expeditor === e.name) }))].map((x) => ({ id: x.id, name: x.name, role: x.role, clients: x.cs.length, debtors: x.cs.filter((c) => c.debt).length, debt: x.cs.reduce((s, c) => s + c.debt, 0) })),
        columns: [
          { key: 'name', title: 'Сотрудник' },
          { key: 'role', title: 'Роль' },
          { key: 'clients', title: 'Клиентов', kind: 'number' },
          { key: 'debtors', title: 'Должников', kind: 'number', total: true },
          { key: 'debt', title: 'Долг клиентов', kind: 'money', total: true },
        ],
        filters: [{ key: 'role', label: 'Роль' }],
      }}
    />
  ),
  '/finance/opening': () => (
    <ListPage
      def={{
        title: 'Начальные балансы клиентов',
        sub: 'Ввод сальдо на дату начала работы (миграция). Создаёт запись в журнале долга.',
        rows: () => db.clients.slice(0, 60).map((c) => ({ id: c.id, client: c.name, direction: db.tradeDirections[0]?.name ?? '', date: '2026-12-01', amount: c.balance })),
        columns: [
          { key: 'client', title: 'Клиент' },
          { key: 'direction', title: 'Направление' },
          { key: 'date', title: 'На дату', kind: 'date' },
          { key: 'amount', title: 'Сальдо', kind: 'money', total: true },
        ],
        create: {
          title: 'Начальный баланс',
          fields: [
            { key: 'client', label: 'Клиент', type: 'select', options: () => options('clients'), required: true },
            { key: 'direction', label: 'Направление', type: 'select', options: () => options('tradeDirections'), required: true },
            { key: 'date', label: 'На дату', type: 'date', required: true },
            { key: 'amount', label: 'Сальдо (минус — долг клиента)', type: 'number', required: true },
          ],
        },
        importExcel: true,
      }}
    />
  ),
  '/finance/income': () => (
    <ListPage
      def={{
        title: 'Отчёт по поступлениям денег',
        rows: () =>
          db.paymentMethods.flatMap((m) =>
            db.tradeDirections.map((d) => {
              const r = db.payments.filter((p) => p.method === m.name && p.direction === d.name && p.status === 'Подтверждена');
              return { id: m.id + d.id, method: m.name, direction: d.name, count: r.length, sum: r.reduce((s, p) => s + p.amount, 0) };
            }),
          ),
        columns: [
          { key: 'method', title: 'Способ оплаты' },
          { key: 'direction', title: 'Направление' },
          { key: 'count', title: 'Оплат', kind: 'number', total: true },
          { key: 'sum', title: 'Сумма', kind: 'money', total: true },
        ],
        filters: [{ key: 'method', label: 'Способ' }, { key: 'direction', label: 'Направление' }],
        dateField: 'none',
      }}
    />
  ),
  '/finance/balances': () => (
    <ListPage
      def={{
        title: 'Балансы клиентов',
        sub: 'Общий баланс и разрез по направлениям торговли. Минус — долг клиента.',
        rows: balances,
        columns: [
          { key: 'code', title: 'ID' },
          { key: 'name', title: 'Клиент', link: (r) => `/clients/${r.id}` },
          { key: 'agent', title: 'Агент' },
          { key: 'territory', title: 'Территория' },
          ...db.tradeDirections.map((d, i) => ({ key: `d${i}`, title: d.name, kind: 'money' as const, total: true })),
          { key: 'balance', title: 'Общий баланс', kind: 'money', total: true },
          { key: 'limit', title: 'Лимит', kind: 'money', hidden: true },
          { key: 'overdue', title: 'Просрочка' },
        ],
        tabs: [
          { title: 'Все', filter: () => true },
          { title: 'Должники', filter: (r) => r.balance < 0 },
          { title: 'Просрочка', filter: (r) => r.overdue === 'Да' },
        ],
        filters: [{ key: 'agent', label: 'Агент' }, { key: 'territory', label: 'Территория' }, { key: 'category', label: 'Категория' }],
      }}
    />
  ),
  '/finance/order-debts': () => (
    <ListPage
      def={{
        title: 'Долги по заказам',
        collection: 'orders',
        tabs: [{ title: 'С остатком долга', filter: (r) => r.debtLeft > 0 }],
        columns: [
          { key: 'code', title: 'Заказ', link: (r) => `/orders/${r.id}` },
          { key: 'client', title: 'Клиент' },
          { key: 'agent', title: 'Агент' },
          { key: 'shipDate', title: 'Отгружен', kind: 'date' },
          { key: 'paymentMethod', title: 'Условие' },
          { key: 'total', title: 'Сумма', kind: 'money', total: true },
          { key: 'debtLeft', title: 'Остаток долга', kind: 'money', total: true },
        ],
        filters: [{ key: 'agent', label: 'Агент' }, { key: 'paymentMethod', label: 'Условие оплаты' }],
        dateField: 'shipDate',
      }}
    />
  ),
  '/finance/debt-by-shipment': () => (
    <ListPage
      def={{
        title: 'Задолженность по отгрузке',
        sub: 'Возраст долга от даты отгрузки',
        rows: () =>
          db.clients.filter((c) => c.debt).map((c, i) => {
            const parts = [0.4, 0.3, 0.2, 0.1].map((k) => Math.round((c.debt * k * ((i % 4) + 1)) / 4 / 1000) * 1000);
            return { id: c.id, name: c.name, agent: c.agent, a: parts[0], b: parts[1], c: parts[2], d: parts[3], total: parts.reduce((s, x) => s + x, 0) };
          }),
        columns: [
          { key: 'name', title: 'Клиент' },
          { key: 'agent', title: 'Агент' },
          { key: 'a', title: '0–7 дней', kind: 'money', total: true },
          { key: 'b', title: '8–14 дней', kind: 'money', total: true },
          { key: 'c', title: '15–30 дней', kind: 'money', total: true },
          { key: 'd', title: 'более 30 дней', kind: 'money', total: true },
          { key: 'total', title: 'Итого', kind: 'money', total: true },
        ],
        filters: [{ key: 'agent', label: 'Агент' }],
      }}
    />
  ),
  '/finance/cash-report': () => (
    <ListPage
      def={{
        title: 'Отчёт по кассе',
        rows: cashflow,
        dateField: 'date',
        columns: [
          { key: 'date', title: 'Дата', kind: 'datetime' },
          { key: 'cashbox', title: 'Касса' },
          { key: 'kind', title: 'Операция' },
          { key: 'who', title: 'Контрагент' },
          { key: 'in', title: 'Приход', kind: 'money', total: true },
          { key: 'out', title: 'Расход', kind: 'money', total: true },
        ],
        filters: [{ key: 'cashbox', label: 'Касса' }],
      }}
    />
  ),
  '/finance/suppliers': () => (
    <ListPage
      def={{
        title: 'Поставщики',
        collection: 'suppliers',
        importExcel: true,
        importServer: 'suppliers',
        columns: [
          { key: 'code', title: 'Код' },
          { key: 'name', title: 'Поставщик' },
          { key: 'inn', title: 'ИНН' },
          { key: 'phone', title: 'Телефон' },
          { key: 'balance', title: 'Баланс (минус — наш долг)', kind: 'money', total: true },
        ],
        create: {
          title: 'Поставщик',
          fields: [
            { key: 'name', label: 'Название', required: true },
            { key: 'inn', label: 'ИНН' },
            { key: 'phone', label: 'Телефон', type: 'phone' },
            { key: 'address', label: 'Адрес', span: 2 },
            { key: 'account', label: 'Р/С, банк, МФО', span: 2 },
            { key: 'active', label: 'Активный', type: 'checkbox', default: true },
          ],
        },
        editable: true,
        activeToggle: true,
      }}
    />
  ),
  '/finance/supplier-payments': () => (
    <ListPage
      def={{
        title: 'Оплаты поставщикам',
        collection: 'supplierPayments',
        dateField: 'date',
        columns: [
          { key: 'code', title: 'Документ' },
          { key: 'date', title: 'Дата', kind: 'date' },
          { key: 'supplier', title: 'Поставщик' },
          { key: 'cashbox', title: 'Касса' },
          { key: 'amount', title: 'Сумма', kind: 'money', total: true },
          { key: 'comment', title: 'Комментарий' },
        ],
        filters: [{ key: 'supplier', label: 'Поставщик' }],
        create: {
          title: 'Оплата поставщику',
          fields: [
            { key: 'date', label: 'Дата', type: 'date', required: true },
            { key: 'supplier', label: 'Поставщик', type: 'select', options: () => options('suppliers'), required: true },
            { key: 'cashbox', label: 'Касса', type: 'select', options: () => options('cashboxes'), required: true },
            { key: 'amount', label: 'Сумма', type: 'money', required: true },
            { key: 'comment', label: 'Комментарий', type: 'textarea', span: 'all' },
          ],
        },
        editable: true,
        bulk: [{ label: 'Удалить', remove: true }],
      }}
    />
  ),
  '/finance/supplier-turnover': () => (
    <ListPage
      def={{
        title: 'Обороты по поставщикам',
        rows: () =>
          db.suppliers.map((s) => {
            const inc = db.purchases.filter((p) => p.supplier === s.name && p.status === 'Подтверждён').reduce((a, p) => a + p.sum, 0);
            const paid = db.supplierPayments.filter((p) => p.supplier === s.name).reduce((a, p) => a + p.amount, 0);
            return { id: s.id, name: s.name, start: s.balance + inc - paid, inc, paid, end: s.balance };
          }),
        columns: [
          { key: 'name', title: 'Поставщик' },
          { key: 'start', title: 'На начало', kind: 'money', total: true },
          { key: 'inc', title: 'Поступило товара', kind: 'money', total: true },
          { key: 'paid', title: 'Оплачено', kind: 'money', total: true },
          { key: 'end', title: 'На конец', kind: 'money', total: true },
        ],
        dateField: 'none',
      }}
    />
  ),
  '/finance/supplier-reconciliation': () => <ReconciliationPage supplier />,
  '/finance/supplier-opening': () => (
    <ListPage
      def={{
        title: 'Начальные балансы поставщиков',
        rows: () => db.suppliers.map((s) => ({ id: s.id, supplier: s.name, date: '2026-12-01', amount: s.balance })),
        columns: [
          { key: 'supplier', title: 'Поставщик' },
          { key: 'date', title: 'На дату', kind: 'date' },
          { key: 'amount', title: 'Сальдо', kind: 'money', total: true },
        ],
        create: {
          title: 'Начальный баланс поставщика',
          fields: [
            { key: 'supplier', label: 'Поставщик', type: 'select', options: () => options('suppliers'), required: true },
            { key: 'date', label: 'На дату', type: 'date', required: true },
            { key: 'amount', label: 'Сальдо (минус — наш долг)', type: 'number', required: true },
          ],
        },
        importExcel: true,
      }}
    />
  ),
  '/finance/expenses': () => (
    <ListPage
      def={{
        title: 'Расходы',
        collection: 'expenses',
        dateField: 'date',
        columns: [
          { key: 'code', title: 'Документ' },
          { key: 'date', title: 'Дата', kind: 'date' },
          { key: 'fund', title: 'Фонд' },
          { key: 'article', title: 'Статья' },
          { key: 'cashbox', title: 'Касса' },
          { key: 'amount', title: 'Сумма', kind: 'money', total: true },
          { key: 'createdBy', title: 'Кто создал' },
          { key: 'excludePnl', title: 'Не в P&L', kind: 'bool', hidden: true },
          { key: 'comment', title: 'Комментарий', hidden: true },
        ],
        filters: [{ key: 'fund', label: 'Фонд' }, { key: 'article', label: 'Статья' }, { key: 'cashbox', label: 'Касса' }],
        create: expenseForm,
        createLabel: 'Добавить расход',
        importExcel: true,
        importServer: 'expenses',
        editable: true,
        bulk: [{ label: 'Удалить', remove: true }],
      }}
    />
  ),
  '/finance/articles': () => (
    <ListPage
      def={{
        title: 'Статьи и фонды расходов',
        collection: 'expenseArticles',
        columns: [
          { key: 'name', title: 'Статья' },
          { key: 'fund', title: 'Фонд' },
          { key: 'active', title: 'Активный', kind: 'bool' },
        ],
        filters: [{ key: 'fund', label: 'Фонд' }],
        create: {
          title: 'Статья расхода',
          fields: [
            { key: 'name', label: 'Название', required: true },
            { key: 'fund', label: 'Фонд', type: 'select', options: () => options('expenseFunds'), required: true },
            { key: 'active', label: 'Активный', type: 'checkbox', default: true },
          ],
        },
        editable: true,
        activeToggle: true,
      }}
    />
  ),
  '/finance/other-income': () => (
    <ListPage
      def={{
        title: 'Прочие приходы в кассу',
        collection: 'cashIncomes',
        dateField: 'date',
        columns: [
          { key: 'date', title: 'Дата', kind: 'date' },
          { key: 'cashbox', title: 'Касса' },
          { key: 'article', title: 'Статья' },
          { key: 'amount', title: 'Сумма', kind: 'money', total: true },
          { key: 'comment', title: 'Комментарий' },
        ],
        create: {
          title: 'Приход в кассу',
          fields: [
            { key: 'date', label: 'Дата', type: 'date', required: true },
            { key: 'cashbox', label: 'Касса', type: 'select', options: () => options('cashboxes'), required: true },
            { key: 'article', label: 'Статья', default: 'Прочий доход' },
            { key: 'amount', label: 'Сумма', type: 'money', required: true },
            { key: 'comment', label: 'Комментарий', type: 'textarea', span: 'all' },
          ],
        },
      }}
    />
  ),
  '/finance/cashboxes': () => (
    <ListPage
      def={{
        title: 'Кассы',
        collection: 'cashboxes',
        columns: [
          { key: 'name', title: 'Касса' },
          { key: 'cashier', title: 'Кассир' },
          { key: 'balance', title: 'Остаток', kind: 'money', total: true },
          { key: 'active', title: 'Активный', kind: 'bool' },
        ],
        create: {
          title: 'Касса',
          fields: [
            { key: 'name', label: 'Название', required: true },
            { key: 'cashier', label: 'Кассир', type: 'select', options: () => options('cashiers') },
            { key: 'kind', label: 'Тип', type: 'select', options: ['Наличные', 'Безналичный счёт'] },
            { key: 'active', label: 'Активный', type: 'checkbox', default: true },
          ],
        },
        editable: true,
        activeToggle: true,
        extraButtons: [{ label: 'Перевод между кассами', onClick: () => openModal((close) => <CashTransferModal onClose={close} />) }],
      }}
    />
  ),
  '/finance/cash-balances': () => (
    <ListPage
      def={{
        title: 'Остатки денежных средств',
        rows: () => [
          ...db.cashboxes.map((c) => ({ id: c.id, place: c.name, kind: 'Касса', amount: c.balance })),
          ...db.employeeBalances.filter((e) => e.unconfirmed).map((e) => ({ id: e.id, place: e.name, kind: `У сотрудника (${e.role.toLowerCase()})`, amount: e.unconfirmed })),
        ],
        columns: [
          { key: 'place', title: 'Где' },
          { key: 'kind', title: 'Тип' },
          { key: 'amount', title: 'Сумма', kind: 'money', total: true },
        ],
        filters: [{ key: 'kind', label: 'Тип' }],
      }}
    />
  ),
  '/finance/cash-flow': () => (
    <ListPage
      def={{
        title: 'Движение денежных средств',
        rows: () => {
          const by = new Map<string, Row>();
          cashflow().forEach((r) => {
            const k = r.kind.startsWith('Расход') ? 'Расходы' : r.kind;
            const x = by.get(k) ?? { id: k, kind: k, in: 0, out: 0, count: 0 };
            x.in += r.in;
            x.out += r.out;
            x.count += 1;
            by.set(k, x);
          });
          return [...by.values()];
        },
        columns: [
          { key: 'kind', title: 'Статья' },
          { key: 'count', title: 'Операций', kind: 'number', total: true },
          { key: 'in', title: 'Поступления', kind: 'money', total: true },
          { key: 'out', title: 'Выплаты', kind: 'money', total: true },
        ],
        dateField: 'none',
      }}
    />
  ),
  '/finance/business-balance': () => <BusinessBalancePage />,
  '/finance/pnl': () => <PnlPage />,
};

// ---------- серверный режим: отчёты из журнала долгов и движений касс ----------
// локальная дата (toISOString дал бы UTC — до 5 утра по Ташкенту это ещё «вчера»)
const today = () => new Date().toLocaleDateString('sv-SE');
const monthStart = () => today().slice(0, 8) + '01';

function QueryList({ def, qkey, load }: { def: ListDef; qkey: string; load: () => Promise<Row[]> }) {
  const q = useQuery({ queryKey: [qkey], queryFn: load });
  return <ListPage def={{ ...def, collection: undefined, rows: () => q.data ?? [], note: q.error ? <div className="alert warn">{errorText(q.error)}</div> : def.note }} />;
}

function ServerBalances() {
  return (
    <QueryList
      qkey="balances"
      load={async () => {
        const map = await loadBalances('client');
        const debts = await loadOrderDebts();
        const overdue = new Set(debts.filter((d) => d.debtLeft > 0 && d.due && String(d.due) < today()).map((d) => d.clientId));
        return db.clients.map((c) => {
          const b = map.get(c.id);
          const by = Object.fromEntries(db.tradeDirections.map((d) => [`td_${d.id}`, b?.by[d.id] ?? 0]));
          return { id: c.id, code: c.code, name: c.name, agent: c.agent, territory: c.territory, category: c.category, ...by, other: b?.by[''] ?? 0, balance: b?.total ?? 0, limit: c.creditLimit, overdue: overdue.has(c.id) ? 'Да' : '—' };
        });
      }}
      def={{
        title: 'Балансы клиентов',
        sub: 'Общий баланс и разрез по направлениям торговли. Минус — долг клиента.',
        columns: [
          { key: 'code', title: 'ID' },
          { key: 'name', title: 'Клиент', link: (r) => `/clients/${r.id}` },
          { key: 'agent', title: 'Агент' },
          { key: 'territory', title: 'Территория' },
          ...db.tradeDirections.map((d) => ({ key: `td_${d.id}`, title: d.name, kind: 'money' as const, total: true })),
          { key: 'other', title: 'Без направления', kind: 'money', total: true, hidden: true },
          { key: 'balance', title: 'Общий баланс', kind: 'money', total: true },
          { key: 'limit', title: 'Лимит', kind: 'money', hidden: true },
          { key: 'overdue', title: 'Просрочка' },
        ],
        tabs: [
          { title: 'Все', filter: () => true },
          { title: 'Должники', filter: (r) => r.balance < 0 },
          { title: 'Просрочка', filter: (r) => r.overdue === 'Да' },
        ],
        filters: [{ key: 'agent', label: 'Агент' }, { key: 'territory', label: 'Территория' }, { key: 'category', label: 'Категория' }],
      }}
    />
  );
}

function ServerDebtAging() {
  return (
    <QueryList
      qkey="debt-aging"
      load={async () => {
        const by = new Map<string, Row>();
        const now = Date.now();
        for (const d of await loadOrderDebts()) {
          const c = db.clients.find((x) => x.id === d.clientId);
          const r = by.get(d.clientId) ?? { id: d.clientId, name: c?.name ?? '—', agent: c?.agent ?? '', a: 0, b: 0, c: 0, d: 0, total: 0 };
          const age = (now - new Date(d.shippedAt).getTime()) / 86400000;
          r[age <= 7 ? 'a' : age <= 14 ? 'b' : age <= 30 ? 'c' : 'd'] += d.debtLeft;
          r.total += d.debtLeft;
          by.set(d.clientId, r);
        }
        return [...by.values()];
      }}
      def={{
        title: 'Задолженность по отгрузке',
        sub: 'Остатки долга по отгруженным заказам, по возрасту от даты отгрузки (оплаты гасят старые заказы первыми)',
        columns: [
          { key: 'name', title: 'Клиент', link: (r) => `/clients/${r.id}` },
          { key: 'agent', title: 'Агент' },
          { key: 'a', title: '0–7 дней', kind: 'money', total: true },
          { key: 'b', title: '8–14 дней', kind: 'money', total: true },
          { key: 'c', title: '15–30 дней', kind: 'money', total: true },
          { key: 'd', title: 'более 30 дней', kind: 'money', total: true },
          { key: 'total', title: 'Итого', kind: 'money', total: true },
        ],
        filters: [{ key: 'agent', label: 'Агент' }],
      }}
    />
  );
}

const turnoverReport = (party: 'client' | 'supplier') => (
  <ServerReport
    period
    load={async (from, to) => {
      const rows = await loadTurnover(party, from.slice(0, 10), to.slice(0, 10));
      const coll = party === 'client' ? db.clients : db.suppliers;
      return rows.map((r) => {
        const p = coll.find((x) => x.id === r.id);
        // дебет/кредит в терминах страницы: отгружено (поступило товара) и оплачено
        return { id: r.id, name: p?.name ?? '—', agent: p?.agent ?? '', start: r.opening, shipped: r.debit, inc: r.debit, paid: r.credit, end: r.closing };
      });
    }}
    def={
      party === 'client'
        ? {
            title: 'Обороты по всем клиентам',
            columns: [
              { key: 'name', title: 'Клиент' },
              { key: 'agent', title: 'Агент' },
              { key: 'start', title: 'Сальдо на начало', kind: 'money', total: true },
              { key: 'shipped', title: 'Начислено (отгрузки)', kind: 'money', total: true },
              { key: 'paid', title: 'Погашено (оплаты, возвраты)', kind: 'money', total: true },
              { key: 'end', title: 'Сальдо на конец', kind: 'money', total: true },
            ],
            filters: [{ key: 'agent', label: 'Агент' }],
            dateField: 'none',
          }
        : {
            title: 'Обороты по поставщикам',
            columns: [
              { key: 'name', title: 'Поставщик' },
              { key: 'start', title: 'На начало', kind: 'money', total: true },
              { key: 'inc', title: 'Поступило товара', kind: 'money', total: true },
              { key: 'paid', title: 'Оплачено и возвращено', kind: 'money', total: true },
              { key: 'end', title: 'На конец', kind: 'money', total: true },
            ],
            dateField: 'none',
          }
    }
  />
);

const cashColumns: Column[] = [
  { key: 'date', title: 'Дата', kind: 'datetime' },
  { key: 'cashbox', title: 'Касса' },
  { key: 'kind', title: 'Операция' },
  { key: 'doc', title: 'Документ' },
  { key: 'who', title: 'Контрагент' },
  { key: 'in', title: 'Приход', kind: 'money', total: true },
  { key: 'out', title: 'Расход', kind: 'money', total: true },
];

function ServerPnl() {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const q = useQuery({ queryKey: ['pnl', from, to], queryFn: () => loadPnl(from, to) });
  return (
    <div className="page">
      <PageHeader title="P&L (прибыли и убытки)" sub="По отгрузкам за период · себестоимость FIFO · расходы с отметкой «не учитывать в P&L» исключены" />
      <div className="card card-pad row">
        <label className="field" style={{ width: 200 }}>
          С даты
          <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="field" style={{ width: 200 }}>
          По дату
          <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        {q.isFetching && <span className="small muted">Загрузка…</span>}
        {q.error && <span className="small danger">{errorText(q.error)}</span>}
      </div>
      <div className="card" style={{ maxWidth: 720 }}>
        <table className="tbl">
          <tbody>
            {(q.data ?? []).map((l) => (
              <tr key={l.key} style={l.bold ? { background: 'var(--head)', fontWeight: 700 } : undefined}>
                <td style={{ whiteSpace: 'pre' }}>{l.title}</td>
                <td className={`r ${l.amount < 0 ? 'danger' : ''}`}>{money(l.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ServerBusinessBalance() {
  const q = useQuery({ queryKey: ['business-balance'], queryFn: loadBusinessBalance });
  const b = q.data ?? {};
  const v = (k: string) => b[k] ?? 0;
  const assets = v('stock') + v('cash') + v('receivable') + v('staff_cash') + v('supplier_prepaid');
  const liabilities = v('payable') + v('client_prepaid');
  return (
    <div className="page">
      <PageHeader title="Баланс бизнеса" sub={q.error ? errorText(q.error) : `На ${date(new Date().toISOString())}`} />
      <div className="grid-kpi">
        <Kpi label="Активы" value={money(assets)} />
        <Kpi label="Обязательства" value={money(liabilities)} />
        <Kpi label="Капитал" value={money(v('equity'))} color="var(--accent)" />
      </div>
      <div className="grid-2">
        <div className="card">
          <div className="card-head"><h2>Активы</h2></div>
          <div className="kv">
            {([['Товар на складах (по себестоимости)', 'stock'], ['Деньги в кассах', 'cash'], ['Дебиторская задолженность клиентов', 'receivable'], ['Деньги у сотрудников (не сданы)', 'staff_cash'], ['Предоплата поставщикам', 'supplier_prepaid']] as const).map(([k, key]) => [<div key={k + 'k'}>{k}</div>, <div key={k + 'v'} className="r">{money(v(key))}</div>])}
          </div>
        </div>
        <div className="card">
          <div className="card-head"><h2>Обязательства</h2></div>
          <div className="kv">
            {([['Долг поставщикам', 'payable'], ['Предоплата клиентов', 'client_prepaid']] as const).map(([k, key]) => [<div key={k + 'k'}>{k}</div>, <div key={k + 'v'}>{money(v(key))}</div>])}
          </div>
        </div>
      </div>
    </div>
  );
}

const serverPages: Record<string, () => ReactNode> = {
  '/finance/turnover': () => turnoverReport('client'),
  '/finance/supplier-turnover': () => turnoverReport('supplier'),
  '/finance/balances': () => <ServerBalances />,
  '/finance/debt-by-shipment': () => <ServerDebtAging />,
  '/finance/cash-report': () => <ServerReport period load={(f, t) => loadCashFlow(new Date(f).toISOString(), new Date(t).toISOString())} def={{ title: 'Отчёт по кассе', columns: cashColumns, filters: [{ key: 'cashbox', label: 'Касса' }], dateField: 'none' }} />,
  '/finance/cash-flow': () => (
    <ServerReport
      period
      load={async (f, t) => {
        const by = new Map<string, Row>();
        for (const r of await loadCashFlow(new Date(f).toISOString(), new Date(t).toISOString())) {
          const k = r.kind.replace(/^Сторно: /, '').startsWith('Расход') ? 'Расходы' : r.kind.replace(/^Сторно: /, '');
          const x = by.get(k) ?? { id: k, kind: k, in: 0, out: 0, count: 0 };
          // сторно уменьшает свою сторону, а не увеличивает противоположную
          if (r.kind.startsWith('Сторно')) {
            x.in -= r.out;
            x.out -= r.in;
          } else {
            x.in += r.in;
            x.out += r.out;
          }
          x.count += 1;
          by.set(k, x);
        }
        return [...by.values()];
      }}
      def={{
        title: 'Движение денежных средств',
        columns: [
          { key: 'kind', title: 'Статья' },
          { key: 'count', title: 'Операций', kind: 'number', total: true },
          { key: 'in', title: 'Поступления', kind: 'money', total: true },
          { key: 'out', title: 'Выплаты', kind: 'money', total: true },
        ],
        dateField: 'none',
      }}
    />
  ),
  '/finance/opening': () => (
    <ListPage
      def={{
        title: 'Начальные балансы клиентов',
        sub: 'Сальдо на дату начала работы (перенос). Минус — долг клиента. Удаление сторнирует запись.',
        collection: 'clientOpenings',
        importExcel: true,
        importServer: 'client_openings',
        columns: [
          { key: 'code', title: 'Документ' },
          { key: 'client', title: 'Клиент' },
          { key: 'direction', title: 'Направление' },
          { key: 'date', title: 'На дату', kind: 'date' },
          { key: 'amount', title: 'Сальдо', kind: 'money', total: true },
          { key: 'comment', title: 'Комментарий', hidden: true },
        ],
        create: {
          title: 'Начальный баланс',
          fields: [
            { key: 'client', label: 'Клиент', type: 'select', options: () => options('clients'), required: true },
            { key: 'direction', label: 'Направление', type: 'select', options: () => options('tradeDirections') },
            { key: 'date', label: 'На дату', type: 'date', required: true },
            { key: 'amount', label: 'Сальдо (минус — долг клиента)', type: 'number', required: true },
            { key: 'comment', label: 'Комментарий', span: 'all' },
          ],
        },
        editable: true,
        bulk: [{ label: 'Удалить', remove: true }],
      }}
    />
  ),
  '/finance/supplier-opening': () => (
    <ListPage
      def={{
        title: 'Начальные балансы поставщиков',
        sub: 'Минус — наш долг поставщику. Удаление сторнирует запись.',
        collection: 'supplierOpenings',
        importExcel: true,
        importServer: 'supplier_openings',
        columns: [
          { key: 'code', title: 'Документ' },
          { key: 'supplier', title: 'Поставщик' },
          { key: 'date', title: 'На дату', kind: 'date' },
          { key: 'amount', title: 'Сальдо', kind: 'money', total: true },
        ],
        create: {
          title: 'Начальный баланс поставщика',
          fields: [
            { key: 'supplier', label: 'Поставщик', type: 'select', options: () => options('suppliers'), required: true },
            { key: 'date', label: 'На дату', type: 'date', required: true },
            { key: 'amount', label: 'Сальдо (минус — наш долг)', type: 'number', required: true },
          ],
        },
        editable: true,
        bulk: [{ label: 'Удалить', remove: true }],
      }}
    />
  ),
  '/finance/pnl': () => <ServerPnl />,
  '/finance/business-balance': () => <ServerBusinessBalance />,
};

export const financePages: Record<string, () => ReactNode> = Object.fromEntries(
  Object.entries(mockPages).map(([path, page]) => [path, () => (isServerMode() && serverPages[path] ? serverPages[path]() : page())]),
);
