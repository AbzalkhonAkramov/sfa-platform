import { useEffect, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { db, type Row } from '@/mocks/db';
import { date, dateTime, money } from '@/format';
import { readPrint } from '@/lib/print';

const COMPANY = () => db.company?.[0]?.name ?? 'Agentify Demo';

function Sheet({ title, sub, children }: { title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <section className="sheet">
      <header className="sheet-head">
        <div>
          <h1>{title}</h1>
          {sub && <div className="sheet-sub">{sub}</div>}
        </div>
        <div className="sheet-co">{COMPANY()}</div>
      </header>
      {children}
    </section>
  );
}

const Sign = ({ who }: { who: string[] }) => (
  <div className="sheet-sign">
    {who.map((w) => (
      <div key={w}>
        {w}: ____________________
      </div>
    ))}
  </div>
);

// Накладная как в образце «Накладные 2.1.1»: два одинаковых экземпляра рядом, заказ — на своём листе
const INV = {
  ru: { title: (n: string, d: string) => `ЗАКАЗ №${n} от ${d}`, client: 'Клиент', address: 'Адрес', phone: 'Тел', agent: 'Агент', expeditor: 'Экспедитор', cols: ['№', 'Наименование', 'Кол-во', 'Цена', 'Сумма'], total: 'Итог', cur: 'сум', gave: 'Отпустил', took: 'Принял' },
  uz: { title: (n: string, d: string) => `BUYURTMA №${n}, ${d}`, client: 'Mijoz', address: 'Manzil', phone: 'Tel', agent: 'Agent', expeditor: 'Ekspeditor', cols: ['№', 'Nomi', 'Soni', 'Narxi', 'Summa'], total: 'Jami', cur: "so'm", gave: 'Topshirdi', took: 'Qabul qildi' },
};
type Lang = keyof typeof INV;

function InvoiceCopy({ o, lines, lang }: { o: Row; lines: Row[]; lang: Lang }) {
  const t = INV[lang];
  const c = db.clients.find((x) => x.id === o.clientId);
  const legal = o.legalName || c?.legalName;
  const address = [o.territory || c?.territory, o.address || c?.address].filter(Boolean).join(', ');
  const agentPhone = o.agentPhone || db.agents?.find((a) => a.id === o.agentId)?.phone;
  const qty = lines.reduce((s, l) => s + Number(l.qty || 0), 0);
  const total = lines.reduce((s, l) => s + Number(l.sum || 0), 0);
  const pname = (l: Row) => (lang === 'uz' && db.products?.find((p) => p.id === l.productId)?.nameUz) || l.product;
  return (
    <div className="inv-copy">
      <div className="inv-kv">
        <b>{t.title(o.code, date(o.orderedAt))}</b>
        <div>{t.client}: {o.client}{legal ? ` (${legal})` : ''}</div>
        <div>{t.address}: {address}</div>
        <div>{t.phone}: {o.clientPhone || c?.phone || ''}</div>
        <div>{t.agent}: {o.agent}{agentPhone ? ` (${agentPhone})` : ''}</div>
        <div>{t.expeditor}: {o.expeditor || ''}</div>
      </div>
      <table>
        <thead>
          <tr>{t.cols.map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={l.id}><td>{i + 1}</td><td>{pname(l)}</td><td>{l.qty}</td><td>{money(l.price)}</td><td>{money(l.sum)}</td></tr>
          ))}
          <tr className="inv-total"><td /><td>{t.total}</td><td className="r">{qty}</td><td /><td className="r">{money(total)} {t.cur}</td></tr>
        </tbody>
      </table>
      <div className="inv-sign">
        <span>{t.gave}: ____________</span>
        <span>{t.took}: ____________</span>
      </div>
    </div>
  );
}

function Invoice({ o, lang = 'ru' }: { o: Row; lang?: Lang }) {
  const lines = db.orderLines.filter((l) => l.orderId === o.id);
  return (
    <section className="sheet inv-sheet">
      <InvoiceCopy o={o} lines={lines} lang={lang} />
      <InvoiceCopy o={o} lines={lines} lang={lang} />
    </section>
  );
}

function LoadSheet({ orders, title }: { orders: Row[]; title: string }) {
  const ids = new Set(orders.map((o) => o.id));
  const m = new Map<string, Row>();
  db.orderLines.filter((l) => ids.has(l.orderId)).forEach((l) => {
    const x: Row = m.get(l.productId) ?? { id: l.productId, product: l.product, blocks: 0, qty: 0, sum: 0 };
    x.blocks += l.blocks;
    x.qty += l.qty;
    x.sum += l.sum;
    m.set(l.productId, x);
  });
  const rows = [...m.values()].sort((a, b) => a.product.localeCompare(b.product, 'ru'));
  return (
    <Sheet title={title} sub={`Заказов: ${orders.length} · ${dateTime(new Date().toISOString())}`}>
      <table>
        <thead><tr><th>№</th><th>Товар</th><th>Блоки</th><th>Штуки</th><th>Сумма</th><th>Собрано</th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.product}><td>{i + 1}</td><td>{r.product}</td><td className="r">{r.blocks}</td><td className="r">{r.qty}</td><td className="r">{money(r.sum)}</td><td>☐</td></tr>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={2}>Итого</td><td className="r">{rows.reduce((s, r) => s + r.blocks, 0)}</td><td className="r">{rows.reduce((s, r) => s + r.qty, 0)}</td><td className="r">{money(rows.reduce((s, r) => s + r.sum, 0))}</td><td /></tr></tfoot>
      </table>
      <Sign who={['Кладовщик', 'Экспедитор']} />
    </Sheet>
  );
}

function OrdersTable({ orders, withAddress }: { orders: Row[]; withAddress?: boolean }) {
  return (
    <table>
      <thead><tr><th>№</th><th>Заказ</th><th>Клиент</th>{withAddress && <th>Адрес / телефон</th>}<th>Агент</th><th>Сумма</th><th>Оплата</th>{withAddress && <th>Получено</th>}</tr></thead>
      <tbody>
        {orders.map((o, i) => {
          const c = db.clients.find((x) => x.id === o.clientId);
          return (
            <tr key={o.id}><td>{i + 1}</td><td>{o.code}</td><td>{o.client}</td>{withAddress && <td>{c?.address}<br />{c?.phone}</td>}<td>{o.agent}</td><td className="r">{money(o.total)}</td><td>{o.paymentMethod}</td>{withAddress && <td />}</tr>
          );
        })}
      </tbody>
      <tfoot><tr><td colSpan={withAddress ? 5 : 4}>Итого</td><td className="r">{money(orders.reduce((s, o) => s + o.total, 0))}</td><td colSpan={withAddress ? 2 : 1} /></tr></tfoot>
    </table>
  );
}

function Receipt({ p }: { p: Row }) {
  return (
    <Sheet title={`Квитанция об оплате № ${p.code}`} sub={dateTime(p.date)}>
      <div className="sheet-kv">
        <div>Клиент: <b>{p.client}</b></div>
        <div>Сумма: <b>{money(p.amount)} сум</b></div>
        <div>Способ оплаты: {p.method}</div>
        <div>Заказ: {p.order || '—'}</div>
        <div>Принял: {p.collector} ({p.collectorRole})</div>
        <div>Статус: {p.status}</div>
      </div>
      <Sign who={['Принял', 'Плательщик']} />
    </Sheet>
  );
}

function WarehouseDoc({ d, name }: { d: Row; name: string }) {
  const lines = db.docLines.filter((l) => l.docId === d.id);
  return (
    <Sheet title={`${name} № ${d.code}`} sub={`от ${date(d.date)} · ${d.status}`}>
      <div className="sheet-kv">
        {d.supplier && <div>Поставщик: {d.supplier}</div>}
        {d.warehouse && <div>Склад: {d.warehouse}</div>}
        {d.from && <div>Со склада: {d.from} → на склад: {d.to}</div>}
        {d.comment && <div>Комментарий: {d.comment}</div>}
      </div>
      <table>
        <thead><tr><th>№</th><th>Товар</th><th>Блоки</th><th>Шт</th><th>Цена</th><th>Сумма</th></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={l.id}><td>{i + 1}</td><td>{l.product}</td><td className="r">{l.blocks}</td><td className="r">{l.qty}</td><td className="r">{money(l.price)}</td><td className="r">{money(l.sum)}</td></tr>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={3}>Итого</td><td className="r">{lines.reduce((s, l) => s + l.qty, 0)}</td><td /><td className="r">{money(lines.reduce((s, l) => s + l.sum, 0))}</td></tr></tfoot>
      </table>
      <Sign who={['Сдал', 'Принял']} />
    </Sheet>
  );
}

function QrCard({ value, title, sub }: { value: string; title: string; sub?: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    QRCode.toDataURL(value, { margin: 1, width: 220 }).then(setSrc, () => setSrc(''));
  }, [value]);
  return (
    <div className="qr-card">
      {src ? <img src={src} alt={`QR-код: ${title}`} width={160} height={160} /> : <div style={{ width: 160, height: 160 }} />}
      <b>{title}</b>
      {sub && <span>{sub}</span>}
    </div>
  );
}

export function PrintPage() {
  const { kind } = useParams();
  const { ids, extra } = readPrint();
  // серверный режим: окно печати получает снимок данных (заказы, строки) от вызвавшей страницы
  if (extra.snapshot) {
    for (const [coll, rows] of Object.entries(extra.snapshot as Record<string, Row[]>)) {
      const set = new Set(rows.map((r) => r.id));
      db[coll] = [...rows, ...(db[coll] ?? []).filter((r) => !set.has(r.id))];
    }
  }
  useEffect(() => {
    document.title = 'Печать — Agentify';
    const t = setTimeout(() => window.print(), 700);
    return () => clearTimeout(t);
  }, []);
  const orders = db.orders.filter((o) => ids.includes(o.id));
  let body: ReactNode;
  switch (kind) {
    case 'invoice':
      body = orders.map((o) => <Invoice key={o.id} o={o} lang={extra.lang === 'uz' ? 'uz' : 'ru'} />);
      break;
    case 'load-sheet':
      body = <LoadSheet orders={orders} title={extra.title ?? 'Загрузочный лист склада'} />;
      break;
    case 'expeditor-sheet': {
      const by = [...new Set(orders.map((o) => o.expeditor || 'Без экспедитора'))];
      body = by.map((e) => (
        <Sheet key={e} title="Лист экспедитора" sub={`${e} · ${date(new Date().toISOString())}`}>
          <OrdersTable orders={orders.filter((o) => (o.expeditor || 'Без экспедитора') === e)} withAddress />
          <Sign who={['Экспедитор', 'Кассир']} />
        </Sheet>
      ));
      break;
    }
    case 'registry':
      body = (
        <Sheet title="Реестр заказов" sub={`Заказов: ${orders.length}`}>
          <OrdersTable orders={orders} />
        </Sheet>
      );
      break;
    case 'receipt':
      body = db.payments.filter((p) => ids.includes(p.id)).map((p) => <Receipt key={p.id} p={p} />);
      break;
    case 'doc': {
      const d = (db[extra.coll] ?? []).find((x) => ids.includes(x.id));
      body = d ? <WarehouseDoc d={d} name={extra.name ?? 'Документ'} /> : null;
      break;
    }
    case 'reconciliation': {
      const rows = (extra.rows ?? []) as Row[];
      body = (
        <Sheet title={extra.title} sub={`${date(extra.from)} — ${date(extra.to)}`}>
          <div className="sheet-kv">
            <div>Контрагент: <b>{extra.who}</b></div>
          </div>
          <table>
            <thead><tr><th>Дата</th><th>Документ</th><th>Дебет</th><th>Кредит</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}><td>{date(r.date)}</td><td>{r.doc}</td><td className="r">{r.debit ? money(r.debit) : ''}</td><td className="r">{r.credit ? money(r.credit) : ''}</td></tr>
              ))}
            </tbody>
            <tfoot>
              <tr><td colSpan={2}>Обороты за период</td><td className="r">{money(extra.dt)}</td><td className="r">{money(extra.ct)}</td></tr>
              <tr><td colSpan={2}>Сальдо на {date(extra.to)}</td><td colSpan={2} className="r">{money(extra.end)} {extra.end < 0 ? '(долг)' : ''}</td></tr>
            </tfoot>
          </table>
          <Sign who={[COMPANY(), extra.who]} />
        </Sheet>
      );
      break;
    }
    case 'qr':
      body = (
        <Sheet title={extra.title ?? 'QR-коды клиентов'} sub="Агент сканирует код в приложении, чтобы начать визит">
          <div className="qr-grid">
            {extra.items
              ? (extra.items as { value: string; title: string; sub?: string }[]).map((i) => <QrCard key={i.value} {...i} />)
              : db.clients.filter((c) => ids.includes(c.id)).map((c) => <QrCard key={c.id} value={`agentify:client:${c.code}`} title={c.name} sub={`${c.code} · ${c.address}`} />)}
          </div>
        </Sheet>
      );
      break;
    default:
      body = null;
  }
  return (
    <div className="print-root">
      <div className="print-bar">
        <button className="btn primary" onClick={() => window.print()}>
          Печать
        </button>
        <button className="btn" onClick={() => window.close()}>
          Закрыть
        </button>
      </div>
      {body ?? <div className="empty">Нечего печатать: документы не выбраны</div>}
    </div>
  );
}
