// Разбор CSV-импорта: заказы, возвраты, статусы заявок, остатки.
import type { ImportSpec } from '@/pages/ListPage';
import type { Row } from '@/components/types';
import { db, newId } from '@/mocks/db';
import { toNumber } from '@/lib/files';

const parseDate = (v: string): string | null => {
  const s = v.trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T09:00:00`;
  m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}T09:00:00`;
  return null;
};
const product = (code: string) => db.products.find((p) => p.code === code.trim());
const client = (code: string) => db.clients.find((c) => c.code === code.trim());

/** Заказы и возвраты: строки с одинаковыми датой и клиентом собираются в один документ. */
type Group = { date: string; client: Row; agent?: string; priceType?: string; reason?: string; lines: { p: Row; qty: number; price: number }[] };
function orderImport(kind: 'Продажа' | 'Возврат с полки'): ImportSpec {
  let groups = new Map<string, Group>();
  const sale = kind === 'Продажа';
  return {
    headers: sale ? ['Дата', 'Код клиента', 'Код агента', 'Код товара', 'Количество', 'Цена', 'Тип цены'] : ['Дата', 'Код клиента', 'Код товара', 'Количество', 'Причина'],
    begin: () => (groups = new Map()),
    apply: (r, dry) => {
      const date = parseDate(r['Дата'] ?? '');
      if (!date) return 'Дата: формат ГГГГ-ММ-ДД или ДД.ММ.ГГГГ';
      const c = client(r['Код клиента'] ?? '');
      if (!c) return `Клиент «${r['Код клиента']}» не найден`;
      const a = sale && r['Код агента'] ? db.agents.find((x) => x.code === r['Код агента'].trim()) : undefined;
      if (sale && r['Код агента'] && !a) return `Агент «${r['Код агента']}» не найден`;
      const p = product(r['Код товара'] ?? '');
      if (!p) return `Товар «${r['Код товара']}» не найден`;
      const qty = toNumber(r['Количество'] ?? '');
      if (!(qty > 0)) return 'Количество должно быть больше 0';
      const price = sale && r['Цена'] ? toNumber(r['Цена']) : p.price;
      if (!(price >= 0)) return 'Цена должна быть числом';
      if (sale && r['Тип цены'] && !db.priceTypes.some((t) => t.name === r['Тип цены'].trim())) return `Тип цены «${r['Тип цены']}» не найден`;
      if (!sale && r['Причина'] && !db.returnReasons.some((t) => t.name === r['Причина'].trim())) return `Причина «${r['Причина']}» нет в справочнике`;
      if (!dry) {
        const k = `${date}|${c.id}`;
        const g: Group = groups.get(k) ?? { date, client: c, agent: a?.name, priceType: r['Тип цены']?.trim(), reason: r['Причина']?.trim(), lines: [] as Group['lines'] };
        g.lines.push({ p, qty, price });
        groups.set(k, g);
      }
      return null;
    },
    finish: () => {
      groups.forEach((g) => {
        const id = newId('o');
        const total = g.lines.reduce((s, l) => s + l.qty * l.price, 0);
        const agent = db.agents.find((x) => x.name === (g.agent ?? g.client.agent));
        db.orders.unshift({
          id, code: `ORD-${String(41301 + db.orders.length).padStart(6, '0')}`, kind, status: 'Новый', violation: '', subStatus: '',
          client: g.client.name, clientId: g.client.id, clientCode: g.client.code, clientBalance: g.client.balance, territory: g.client.territory, address: g.client.address,
          agent: agent?.name ?? g.client.agent, supervisor: agent?.supervisor, expeditor: '', direction: agent?.direction,
          warehouse: db.warehouses.find((w) => w.direction === agent?.direction)?.name, priceType: g.priceType || 'Продажа', paymentMethod: 'Наличные',
          total: sale ? total : -total, debtLeft: 0, qty: g.lines.reduce((s, l) => s + l.qty, 0), orderedAt: g.date, shipDate: '', tag: '', comment: g.reason ? `Причина: ${g.reason}` : 'Импорт из файла',
          createdBy: 'Администратор', source: 'Импорт', createdAt: new Date().toISOString(),
        });
        g.lines.forEach((l) => db.orderLines.push({ id: newId('ol'), orderId: id, product: l.p.name, productId: l.p.id, price: l.price, blocks: Math.trunc(l.qty / l.p.inBlock), qty: l.qty, discount: 0, sum: l.qty * l.price, bonus: false }));
      });
      return `Создано документов: ${groups.size}`;
    },
  };
}

export const ordersImport: ImportSpec = { ...orderImport('Продажа'), server: 'orders' };
export const returnsImport: ImportSpec = { ...orderImport('Возврат с полки'), server: 'shelf_returns' };

const STATUSES = ['Новый', 'Отгружен', 'Доставлен', 'Возврат', 'Отменён', 'Отклонён'];
export const statusesImport: ImportSpec = {
  server: 'order_statuses',
  headers: ['Номер заказа', 'Новый статус', 'Дата отгрузки', 'Экспедитор'],
  apply: (r, dry) => {
    const o = db.orders.find((x) => x.code === (r['Номер заказа'] ?? '').trim());
    if (!o) return `Заказ «${r['Номер заказа']}» не найден`;
    const st = (r['Новый статус'] ?? '').trim();
    if (!STATUSES.includes(st)) return `Статус должен быть одним из: ${STATUSES.join(', ')}`;
    const ship = r['Дата отгрузки'] ? parseDate(r['Дата отгрузки']) : null;
    if (r['Дата отгрузки'] && !ship) return 'Неверная дата отгрузки';
    const ex = (r['Экспедитор'] ?? '').trim();
    if (ex && !db.expeditors.some((e) => e.name === ex)) return `Экспедитор «${ex}» не найден`;
    if (!dry) {
      o.statusLog = [...(o.statusLog ?? []), { at: new Date().toISOString(), status: st, by: 'Импорт' }];
      Object.assign(o, { status: st, updatedAt: new Date().toISOString(), ...(ship ? { shipDate: ship } : {}), ...(ex ? { expeditor: ex } : {}) });
    }
    return null;
  },
};

/** Остатки: создаёт подтверждённую корректировку на каждый склад. */
export const stockImport: ImportSpec = (() => {
  let byWh = new Map<string, { p: Row; qty: number; cost: number; exp: string }[]>();
  return {
    server: 'stock',
    headers: ['Склад', 'Код товара', 'Количество', 'Себестоимость', 'Годен до'],
    begin: () => (byWh = new Map()),
    apply: (r, dry) => {
      const wh = db.warehouses.find((w) => w.name === (r['Склад'] ?? '').trim());
      if (!wh) return `Склад «${r['Склад']}» не найден`;
      const p = product(r['Код товара'] ?? '');
      if (!p) return `Товар «${r['Код товара']}» не найден`;
      const qty = toNumber(r['Количество'] ?? '');
      if (!(qty >= 0)) return 'Количество должно быть числом ≥ 0';
      const cost = r['Себестоимость'] ? toNumber(r['Себестоимость']) : p.cost;
      if (!(cost >= 0)) return 'Себестоимость должна быть числом';
      const exp = r['Годен до'] ? parseDate(r['Годен до']) : '';
      if (exp === null) return 'Неверная дата «Годен до»';
      if (!dry) byWh.set(wh.name, [...(byWh.get(wh.name) ?? []), { p, qty, cost, exp: exp ?? '' }]);
      return null;
    },
    finish: () => {
      byWh.forEach((lines, wh) => {
        const id = newId('ADJ');
        const sum = lines.reduce((s, l) => s + l.qty * l.cost, 0);
        db.adjustments.unshift({ id, code: `ADJ-${String(db.adjustments.length + 1).padStart(5, '0')}`, date: new Date().toISOString(), warehouse: wh, comment: 'Ввод остатков из файла', qty: lines.reduce((s, l) => s + l.qty, 0), blocks: 0, sum, status: 'Черновик', createdAt: new Date().toISOString(), createdBy: 'Администратор', history: [] });
        lines.forEach((l) => db.docLines.push({ id: newId('dl'), docId: id, productId: l.p.id, product: l.p.name, category: l.p.category, price: l.cost, blocks: Math.trunc(l.qty / l.p.inBlock), qty: l.qty, sum: l.qty * l.cost, expiresAt: l.exp }));
      });
      return `Создано корректировок (черновики): ${byWh.size}`;
    },
  };
})();
