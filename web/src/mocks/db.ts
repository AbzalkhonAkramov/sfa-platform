// In-memory mock database. Deterministic seed, invented values only.
// Replaced by the real API later: pages talk to src/api, never to this file directly.

export type Row = Record<string, any> & { id: string };

let seed = 42;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};
export const pick = <T,>(arr: T[]): T => arr[Math.floor(rnd() * arr.length)];
const int = (a: number, b: number) => Math.floor(a + rnd() * (b - a + 1));
const round = (n: number, step = 1000) => Math.round(n / step) * step;
let idc = 0;
const uid = (p: string) => `${p}_${++idc}`;
const pad = (n: number, w = 6) => String(n).padStart(w, '0');
const today = new Date(2026, 11, 13);
const daysAgo = (d: number, h = 9) => {
  const x = new Date(today);
  x.setDate(x.getDate() - d);
  x.setHours(h, int(0, 59));
  return x.toISOString();
};

const dict = (prefix: string, names: string[], extra: (n: string, i: number) => Record<string, any> = () => ({})) =>
  names.map((name, i) => ({ id: uid(prefix), code: String(i + 1), name, sort: (i + 1) * 10, active: true, ...extra(name, i) }));

// ---------- справочники ----------
export const db: Record<string, Row[]> = {} as any;

db.tradeDirections = dict('td', ['Направление 1', 'Направление 2', 'Направление 3']);
db.territories = dict('ter', ['Наманган (город)', 'Чуст', 'Косонсой', 'Поп', 'Туракурган', 'Уйчи', 'Учкурган', 'Норин'], (_n, i) => ({ parent: i === 0 ? '' : 'Наманганская обл.' }));
db.clientCategories = dict('cc', ['Продуктовый магазин', 'Супермаркет', 'Аптека', 'Парфюмерия', 'Хозтовары', 'Салон', 'Оптовая точка']);
db.clientTypes = dict('ct', ['A', 'B', 'C', 'D', 'E']);
db.channels = dict('ch', ['Розница', 'Опт', 'HoReCa', 'Онлайн']);
db.clientClasses = dict('cl', ['Ключевой', 'Стандарт', 'Новый']);
db.units = dict('un', ['шт', 'кг', 'л', 'упак']);
db.paymentMethods = dict('pm', ['Наличные', 'Перечисление', 'Консигнация / отсрочка'], (_n, i) => ({ kind: ['cash', 'transfer', 'deferred'][i], title: ['Нал', 'Безнал', 'Отсрочка'][i] }));
db.priceTypes = dict('pt', ['Закупочная', 'Продажа', 'Оптовая'], (_n, i) => ({ kind: i === 0 ? 'Закуп' : 'Продажа', description: '' }));
db.productCategories = dict('pc', ['Средства для стирки', 'Средства для уборки', 'Бумажная продукция', 'Влажные салфетки', 'Парфюмерия', 'Уход за волосами', 'Детские товары', 'Губки и инвентарь'], () => ({ parent: '' }));
db.brands = dict('br', ['Бренд Альфа', 'Бренд Бета', 'Бренд Гамма', 'Бренд Дельта', 'Бренд Омега']);
db.productGroups = dict('pg', ['Группа 1', 'Группа 2', 'Группа 3']);
db.manufacturers = dict('mf', ['Производитель 1', 'Производитель 2']);
db.rejectReasons = dict('rr', ['Товар ещё есть', 'Нет денег', 'Владелец отсутствует', 'Магазин закрыт', 'Работает с конкурентом']);
db.returnReasons = dict('rt', ['Истёк срок годности', 'Брак', 'Повреждена упаковка', 'Не продаётся']);
db.photoCategories = dict('pcat', ['Полка до', 'Полка после', 'Витрина', 'Оборудование', 'Ценники']);
db.inventoryTypes = dict('it', ['Стеллаж', 'Холодильник', 'Стойка у кассы', 'Брендированная полка']);
db.inventoryGroups = dict('ig', ['Торговое оборудование', 'Рекламные материалы']);
db.orderComments = dict('oc', ['Доставить до обеда', 'Позвонить перед доставкой', 'Оплата при получении']);
db.taskTypes = dict('tt', ['Выкладка', 'Сбор долга', 'Фотоотчёт', 'Проверка цен']);
db.boxTypes = dict('bt', ['Коробка малая', 'Коробка большая', 'Блок']);
db.knowledgeCategories = dict('kc', ['Продукты', 'Стандарты мерчандайзинга', 'Регламенты']);
db.knowledgePosts = dict('kp', ['Как оформить возврат с полки', 'Стандарт выкладки на полке', 'Акции месяца'], () => ({ category: 'Регламенты', author: 'Администратор' }));
db.printers = dict('pr', ['Принтер склада (A4)', 'Мобильный BT-принтер 58 мм']);
db.tara = dict('tara', ['Ящик пластиковый', 'Паллета']);
db.tags = dict('tag', ['VIP', 'Новая точка', 'Проблемный долг', 'Срочно'], (_n, i) => ({ scope: i < 3 ? 'Клиент' : 'Заказ', color: ['#3b4fd9', '#11703f', '#b42318', '#8a4b00'][i] }));
db.expenseFunds = dict('ef', ['Операционные', 'Логистика', 'Персонал']);
db.expenseArticles = dict('ea', ['Аренда', 'Топливо', 'Ремонт авто', 'Зарплата', 'Связь', 'Канцелярия'], (_n, i) => ({ fund: db.expenseFunds[i < 1 ? 0 : i < 3 ? 1 : i < 4 ? 2 : 0].name }));
db.partners = dict('prt', ['Партнёр 1']);
db.applications = dict('app', ['Agentify Агент (Android)', 'Agentify Агент (iOS)'], (_n, i) => ({ version: i ? '1.0.0' : '1.0.0', url: '[ССЫЛКА]' }));

// ---------- сотрудники ----------
const firstNames = ['Азиз', 'Шахноза', 'Бобур', 'Дилноза', 'Жасур', 'Малика', 'Отабек', 'Нигора', 'Санжар', 'Феруза', 'Тимур', 'Камола', 'Улугбек', 'Зарина', 'Рустам', 'Севара'];
const lastNames = ['Каримов', 'Юсупова', 'Рахимов', 'Алиева', 'Тошматов', 'Назарова', 'Хасанов', 'Мирзаева'];
const person = (i: number) => `${lastNames[i % lastNames.length]} ${firstNames[i % firstNames.length]}`;

db.supervisors = Array.from({ length: 3 }, (_, i) => ({ id: uid('sv'), code: `SV-${i + 1}`, name: person(i + 5), login: `sv${i + 1}`, phone: `+998 90 000 1${i}${i}`, active: true, agents: 0 }));
db.agents = Array.from({ length: 16 }, (_, i) => ({
  id: uid('ag'),
  code: `A-${pad(i + 1, 3)}`,
  name: `ТП-${(i % 5) + 1} ${person(i)}`,
  login: `agent${i + 1}`,
  phone: `+998 9${i % 10} 000 ${pad(i * 37, 4).slice(0, 2)} ${pad(i * 11, 2)}`,
  kind: i % 6 === 5 ? 'Van-selling' : 'Торговый представитель',
  direction: db.tradeDirections[i % 3].name,
  supervisor: db.supervisors[i % 3].name,
  lastSync: daysAgo(i % 3, 8 + (i % 9)),
  device: pick(['Android 14 · Samsung A35', 'Android 13 · Xiaomi', 'iOS 18 · iPhone 13']),
  appVersion: pick(['1.0.0', '1.0.1']),
  products: 'Без ограничений',
  priceTypes: 'Продажа',
  active: i !== 15,
  online: rnd() > 0.4,
  lat: 40.99 + rnd() * 0.12,
  lng: 71.55 + rnd() * 0.2,
  debtLimit: 0,
}));
db.teams = db.supervisors.map((s, i) => ({ id: uid('team'), code: String(i + 1), name: `Команда ${i + 1}`, supervisor: s.name, direction: db.tradeDirections[i % 3].name, agents: 0, active: true }));
db.supervisors.forEach((s) => (s.agents = db.agents.filter((a) => a.supervisor === s.name).length));
db.teams.forEach((t) => (t.agents = db.agents.filter((a) => a.supervisor === t.supervisor).length));
db.expeditors = Array.from({ length: 5 }, (_, i) => ({ id: uid('ex'), code: `E-${i + 1}`, name: person(i + 3), phone: `+998 93 000 2${i}${i}`, vehicle: `01 ${pad(100 + i * 17, 3)} AAA`, active: true }));
db.cashiers = Array.from({ length: 2 }, (_, i) => ({ id: uid('cs'), name: person(i + 9) }));
db.storekeepers = Array.from({ length: 3 }, (_, i) => ({ id: uid('sk'), name: person(i + 12) }));

const roles = ['Администратор', 'Менеджер', 'Супервайзер', 'Оператор', 'Кассир', 'Складчик', 'Агент', 'Экспедитор', 'Мерчендайзер', 'Партнёр'];
export const ROLES = roles;
db.users = [
  { id: uid('u'), login: 'admin', name: 'Администратор', role: 'Администратор', phone: '+998 90 000 00 01', email: 'admin@example.com', active: true },
  { id: uid('u'), login: 'manager1', name: person(2), role: 'Менеджер', phone: '+998 90 000 00 02', email: '', active: true },
  { id: uid('u'), login: 'manager2', name: person(6), role: 'Менеджер', phone: '+998 90 000 00 03', email: '', active: true },
  { id: uid('u'), login: 'operator1', name: person(7), role: 'Оператор', phone: '+998 90 000 00 04', email: '', active: true },
  ...db.cashiers.map((c, i) => ({ id: uid('u'), login: `cashier${i + 1}`, name: c.name, role: 'Кассир', phone: '', email: '', active: true })),
  ...db.storekeepers.map((c, i) => ({ id: uid('u'), login: `store${i + 1}`, name: c.name, role: 'Складчик', phone: '', email: '', active: true })),
  ...db.supervisors.map((s) => ({ id: uid('u'), login: s.login, name: s.name, role: 'Супервайзер', phone: s.phone, email: '', active: true })),
  ...db.agents.map((a) => ({ id: uid('u'), login: a.login, name: a.name, role: 'Агент', phone: a.phone, email: '', active: a.active })),
  ...db.expeditors.map((e, i) => ({ id: uid('u'), login: `exp${i + 1}`, name: e.name, role: 'Экспедитор', phone: e.phone, email: '', active: true })),
];

// ---------- склады ----------
db.warehouses = [
  ...db.tradeDirections.map((d, i) => ({ id: uid('wh'), name: `Склад «${d.name}»`, kind: 'Основной', direction: d.name, storekeeper: db.storekeepers[i].name, agents: db.agents.filter((a) => a.direction === d.name).length, expeditors: 2, active: true })),
  ...db.agents.filter((a) => a.kind === 'Van-selling').map((a) => ({ id: uid('wh'), name: `Машина ${a.name}`, kind: 'Van-selling', direction: a.direction, storekeeper: a.name, agents: 1, expeditors: 0, active: true })),
  { id: uid('wh'), name: 'Склад брака', kind: 'Брак', direction: '—', storekeeper: db.storekeepers[0].name, agents: 0, expeditors: 0, active: true },
];

// ---------- товары ----------
const productNames: Record<string, string[]> = {
  'Средства для стирки': ['Гель для стирки 2,5 л', 'Гель для стирки 1 л', 'Порошок автомат 3 кг', 'Порошок ручной 400 г', 'Капсулы для стирки 15 шт', 'Кондиционер для белья 1 л'],
  'Средства для уборки': ['Универсальный очиститель 500 мл', 'Средство для стёкол 500 мл', 'Гель для посуды 1 л', 'Чистящий порошок 400 г', 'Средство для сантехники 750 мл'],
  'Бумажная продукция': ['Туалетная бумага 4 рулона', 'Туалетная бумага 12 рулонов', 'Бумажные полотенца 2 рулона', 'Салфетки бумажные 100 шт'],
  'Влажные салфетки': ['Влажные салфетки 15 шт', 'Влажные салфетки 72 шт', 'Детские влажные салфетки 120 шт'],
  'Парфюмерия': ['Туалетная вода 50 мл', 'Парфюм 100 мл', 'Дезодорант-спрей 150 мл', 'Ароматизатор диффузор 120 мл'],
  'Уход за волосами': ['Шампунь 400 мл', 'Бальзам для волос 400 мл', 'Маска для волос 300 мл'],
  'Детские товары': ['Подгузники 3 (40 шт)', 'Подгузники 4 (36 шт)', 'Подгузники-трусики 5 (32 шт)', 'Детский шампунь 300 мл'],
  'Губки и инвентарь': ['Губка для посуды 5 шт', 'Губка металлическая 2 шт', 'Тряпка микрофибра 3 шт', 'Перчатки хозяйственные'],
};
db.products = [];
let pn = 0;
for (const cat of db.productCategories) {
  for (const n of productNames[cat.name] ?? []) {
    pn++;
    const cost = round(int(8, 140) * 1000, 500);
    db.products.push({
      id: uid('p'),
      code: pad(pn, 4),
      sku: `ART-${pad(pn, 4)}`,
      barcode: `47800${pad(pn * 7919, 8)}`,
      name: `${n}`,
      category: cat.name,
      subcategory: '',
      brand: pick(db.brands).name,
      group: pick(db.productGroups).name,
      direction: db.tradeDirections[pn % 3].name,
      unit: 'шт',
      volume: 1,
      weight: Number((rnd() * 3).toFixed(2)),
      inBlock: pick([4, 6, 8, 12, 20]),
      blocksInBox: pick([1, 2, 4]),
      shelfLife: pick([365, 540, 730]),
      mml: rnd() > 0.8,
      powerSku: rnd() > 0.85,
      ikpu: `0${pad(pn * 12345, 16)}`.slice(0, 17),
      cost,
      price: round(cost * (1.18 + rnd() * 0.15), 500),
      createdAt: daysAgo(int(30, 600)),
      createdBy: 'Администратор',
      active: pn % 17 !== 0,
    });
  }
}

// ---------- клиенты ----------
const streets = ['ул. Навои', 'ул. Бабура', 'ул. Мустакиллик', 'ул. Амира Темура', 'рынок, ряд', 'ул. Гагарина', 'махалля Гулистон'];
const shopWords = ['Магазин', 'Минимаркет', 'Супермаркет', 'Аптека', 'Хозмаг', 'Лавка', 'Маркет'];
const days = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
db.clients = Array.from({ length: 240 }, (_, i) => {
  const agent = db.agents[i % 15];
  const ter = db.territories[i % db.territories.length];
  const debt = rnd() > 0.55 ? round(int(100, 25000) * 1000) : 0;
  return {
    id: uid('c'),
    code: `C-${pad(i + 1, 5)}`,
    name: `${pick(shopWords)} №${i + 1}`,
    legalName: rnd() > 0.5 ? `ЧП «Клиент ${i + 1}»` : '',
    contact: person(i + 2),
    phone: `+998 9${i % 10} ${pad(i * 7, 3)} ${pad(i * 13, 2).slice(0, 2)} ${pad(i * 3, 2).slice(0, 2)}`,
    address: `${pick(streets)}, ${int(1, 120)}`,
    landmark: rnd() > 0.6 ? 'возле рынка' : '',
    territory: ter.name,
    category: pick(db.clientCategories).name,
    type: pick(db.clientTypes).name,
    channel: pick(db.channels).name,
    clientClass: pick(db.clientClasses).name,
    agent: agent.name,
    agent2: rnd() > 0.7 ? db.agents[(i + 5) % 15].name : '',
    day: days[i % 6],
    expeditor: db.expeditors[i % 5].name,
    inn: rnd() > 0.5 ? String(300000000 + i * 1337) : '',
    priceType: 'Продажа',
    equipment: rnd() > 0.8 ? pick(db.inventoryTypes).name : 'Без оборудования',
    balance: -debt,
    debt,
    creditLimit: round(int(5000, 40000) * 1000),
    lat: 40.98 + rnd() * 0.14,
    lng: 71.53 + rnd() * 0.24,
    status: i % 47 === 0 ? 'pending' : 'active',
    active: i % 31 !== 0,
    createdAt: daysAgo(int(5, 700)),
  };
}).map((c) => {
  // те же поля, что даёт сервер: все агенты с днями, общий набор дней, наличие координат
  const agents = [c.agent, c.agent2].filter(Boolean);
  return { ...c, agents, agentDays: agents.map((a) => `${a} (${c.day})`).join('\n'), visitDays: [c.day], gps: 'Есть' };
});

// ---------- поставщики, кассы ----------
db.suppliers = dict('sup', ['Основной поставщик', 'Поставщик 2', 'Поставщик 3'], () => ({ inn: '', phone: '+998 71 000 00 00', balance: -round(int(0, 90000) * 1000) }));
db.cashboxes = dict('cb', ['Основная касса', 'Касса направления 2', 'Безналичный счёт'], (_n, i) => ({ cashier: db.cashiers[i % 2].name, balance: round(int(1000, 60000) * 1000) }));

// ---------- заказы ----------
export const ORDER_STATUSES = ['На одобрении', 'Новый', 'Отгружен', 'Доставлен', 'Возврат', 'Отменён', 'Отклонён'];
export const ORDER_KINDS = ['Продажа', 'Возврат с полки', 'Обмен'];
db.orders = [];
db.orderLines = [];
for (let i = 0; i < 180; i++) {
  const client = db.clients[int(0, db.clients.length - 1)];
  const agent = db.agents.find((a) => a.name === client.agent) ?? db.agents[0];
  const d = Math.floor(i / 14);
  const kind = i % 23 === 0 ? 'Возврат с полки' : i % 31 === 0 ? 'Обмен' : 'Продажа';
  let status: string;
  if (d === 0) status = pick(['Новый', 'Новый', 'На одобрении', 'Отгружен']);
  else if (d < 3) status = pick(['Отгружен', 'Доставлен', 'Доставлен', 'Новый']);
  else status = pick(['Доставлен', 'Доставлен', 'Доставлен', 'Отменён', 'Возврат']);
  const id = uid('o');
  let total = 0;
  let qty = 0;
  const nLines = int(1, 6);
  for (let l = 0; l < nLines; l++) {
    const p = db.products[int(0, db.products.length - 1)];
    const q = int(1, 4) * p.inBlock;
    const disc = rnd() > 0.85 ? 5 : 0;
    const sum = Math.round(p.price * q * (1 - disc / 100));
    total += sum;
    qty += q;
    db.orderLines.push({ id: uid('ol'), orderId: id, product: p.name, productId: p.id, price: p.price, blocks: q / p.inBlock, qty: q, discount: disc, sum, bonus: false });
  }
  db.orders.push({
    id,
    code: `ORD-${pad(41300 - i)}`,
    kind,
    status,
    subStatus: status === 'Новый' && rnd() > 0.6 ? 'На сборке' : '',
    client: client.name,
    clientId: client.id,
    clientBalance: client.balance,
    territory: client.territory,
    agent: agent.name,
    supervisor: agent.supervisor,
    expeditor: status === 'Новый' || status === 'На одобрении' ? '' : client.expeditor,
    warehouse: db.warehouses.find((w) => w.direction === agent.direction)?.name ?? '',
    direction: agent.direction,
    priceType: 'Продажа',
    paymentMethod: pick(db.paymentMethods).name,
    total: kind === 'Возврат с полки' ? -total : total,
    debtLeft: status === 'Доставлен' && rnd() > 0.5 ? round(total * rnd()) : 0,
    qty,
    volume: qty,
    orderedAt: daysAgo(d, 9 + (i % 9)),
    shipDate: daysAgo(Math.max(d - 1, 0), 9),
    tag: rnd() > 0.9 ? 'Срочно' : '',
    comment: rnd() > 0.85 ? pick(db.orderComments).name : '',
    violation: status === 'На одобрении' ? pick(['Превышен лимит долга', 'Просрочка оплаты', 'Сумма меньше минимальной']) : '',
    createdBy: agent.name,
    source: rnd() > 0.15 ? 'Мобильное приложение' : 'Веб',
  });
}

// ---------- доп. поля заявок (колонки как в списке заявок SD) ----------
{
  const byId = new Map(db.clients.map((c) => [c.id, c]));
  const store = (w: string) => db.warehouses.find((x) => x.name === w)?.storekeeper ?? '';
  const addDays = (iso: string, d: number) => {
    const x = new Date(iso);
    x.setDate(x.getDate() + d);
    return x.toISOString();
  };
  db.orders.forEach((o, i) => {
    const c = byId.get(o.clientId)!;
    const lines = db.orderLines.filter((l) => l.orderId === o.id);
    const gross = lines.reduce((s, l) => s + Math.round(l.price * l.qty), 0);
    const shipped = ['Отгружен', 'Доставлен', 'Возврат'].includes(o.status);
    const partial = o.status === 'Доставлен' && i % 9 === 0 ? Math.max(1, Math.round(o.qty * 0.1)) : 0;
    const bonusQty = i % 5 === 0 ? 1 + (i % 3) : 0;
    const total = Math.abs(o.total);
    Object.assign(o, {
      orderId: 900000 + i,
      clientCode: c.code,
      clientIdExt: c.id,
      agentIdExt: db.agents.find((a) => a.name === o.agent)?.code ?? '',
      expeditorIdExt: db.expeditors.find((e) => e.name === o.expeditor)?.code ?? '',
      storekeeper: store(o.warehouse),
      storekeeperIdExt: store(o.warehouse) ? `SK-${(i % 3) + 1}` : '',
      paymentMethodIdExt: String(db.paymentMethods.findIndex((m) => m.name === o.paymentMethod) + 1),
      priceTypeIdExt: '2',
      address: c.address,
      legalName: c.legalName,
      inn: c.inn,
      clientPhone: c.phone,
      clientCategory: c.category,
      clientType: c.type,
      clientTag: i % 11 === 0 ? 'VIP' : '',
      visitDays: c.day,
      location: `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`,
      contractNo: c.inn ? `Д-${String(100 + (i % 60)).padStart(4, '0')}` : '',
      baseOrder: o.kind !== 'Продажа' ? `ORD-${String(41300 - i - 20).padStart(6, '0')}` : '',
      weight: Math.round(o.qty * 0.45 * 10) / 10,
      bonusWeight: bonusQty ? Math.round(bonusQty * 0.45 * 10) / 10 : 0,
      bonusVolume: bonusQty,
      bonusQty,
      bonusType: bonusQty ? 'Бонус за количество' : '',
      accumBonus: i % 13 === 0 ? 'Да' : '',
      discountPct: gross ? Math.round(((gross - total) / gross) * 1000) / 10 : 0,
      discountSum: Math.max(0, gross - total),
      sumNoVat: Math.round(o.total / 1.12),
      vat: o.total - Math.round(o.total / 1.12),
      partialReturnQty: partial,
      diffQty: -partial,
      diffWeight: -Math.round(partial * 0.45 * 10) / 10,
      diffVolume: -partial,
      diffSum: partial ? -Math.round((o.total / Math.max(1, o.qty)) * partial) : 0,
      consignment: o.paymentMethod.startsWith('Консигнация') ? 'Да' : '',
      consignmentDate: o.paymentMethod.startsWith('Консигнация') ? addDays(o.orderedAt, 14) : '',
      paymentDue: o.paymentMethod.startsWith('Консигнация') ? addDays(o.orderedAt, 14) : '',
      createdAt: o.orderedAt,
      updatedAt: shipped ? o.shipDate : o.orderedAt,
      deliveredAt: o.status === 'Доставлен' ? addDays(o.shipDate, 0) : '',
      cancelledAt: o.status === 'Отменён' ? addDays(o.orderedAt, 1) : '',
      closed: o.status === 'Доставлен' && !o.debtLeft ? 'Да' : '',
      note: o.comment ? '' : i % 17 === 0 ? 'Позвонить перед доставкой' : '',
    });
  });
}
db.rejects = Array.from({ length: 30 }, (_, i) => ({ id: uid('rj'), date: daysAgo(i % 7, 10 + (i % 8)), client: db.clients[i * 7].name, agent: db.clients[i * 7].agent, reason: pick(db.rejectReasons).name, comment: '', photo: rnd() > 0.5 ? 'Есть' : '—' }));
db.trips = Array.from({ length: 8 }, (_, i) => ({ id: uid('tr'), code: `TR-${pad(i + 1, 4)}`, date: daysAgo(i, 8), vehicle: db.expeditors[i % 5].vehicle, expeditor: db.expeditors[i % 5].name, orders: int(6, 20), sum: round(int(5000, 40000) * 1000), status: i === 0 ? 'Загружается' : i === 1 ? 'В пути' : 'Завершён' }));

// ---------- склад: документы ----------
db.stock = db.products.map((p) => {
  const onHand = int(0, 400);
  const reserved = Math.min(onHand, int(0, 40));
  return { id: uid('st'), productId: p.id, product: p.name, category: p.category, brand: p.brand, sku: p.sku, code: p.code, inBlock: p.inBlock, warehouse: db.warehouses[(Number(p.code) - 1) % 3].name, onHand, reserved, available: onHand - reserved, cost: p.cost, sum: onHand * p.cost, minStock: p.inBlock * 10 };
});
db.lots = db.stock.flatMap((s) => [
  { id: uid('lot'), product: s.product, warehouse: s.warehouse, receivedAt: daysAgo(int(20, 90)), expiresAt: daysAgo(-int(120, 500)), cost: s.cost, qtyIn: s.onHand + 50, qtyLeft: Math.floor(s.onHand / 2) },
  { id: uid('lot'), product: s.product, warehouse: s.warehouse, receivedAt: daysAgo(int(1, 19)), expiresAt: daysAgo(-int(300, 700)), cost: s.cost, qtyIn: s.onHand, qtyLeft: Math.ceil(s.onHand / 2) },
]);
const docStatus = () => pick(['Подтверждён', 'Подтверждён', 'Подтверждён', 'Черновик', 'На подтверждении']);
db.purchases = Array.from({ length: 14 }, (_, i) => ({ id: uid('pu'), code: `PU-${pad(i + 1, 5)}`, date: daysAgo(i * 3), createdAt: daysAgo(i * 3, 15), supplier: pick(db.suppliers).name, warehouse: db.warehouses[i % 3].name, blocks: int(50, 400), qty: int(400, 3000), volume: int(400, 3000), sum: round(int(20000, 160000) * 1000), comment: '', status: i < 2 ? 'На подтверждении' : docStatus() }));
db.transfers = Array.from({ length: 10 }, (_, i) => ({ id: uid('tf'), code: `TF-${pad(i + 1, 5)}`, date: daysAgo(i * 2), from: db.warehouses[i % 3].name, to: db.warehouses[3 + (i % Math.max(1, db.warehouses.length - 4))]?.name ?? db.warehouses[1].name, kind: i % 3 === 0 ? 'Загрузка машины' : 'Обычное', qty: int(20, 300), blocks: int(2, 40), createdAt: daysAgo(i * 2, 16), comment: '', status: docStatus() }));
db.adjustments = Array.from({ length: 6 }, (_, i) => ({ id: uid('adj'), code: `ADJ-${pad(i + 1, 5)}`, date: daysAgo(i * 9), warehouse: db.warehouses[i % 3].name, qty: int(-30, 30), volume: int(1, 30), sum: round(int(-3000, 3000) * 1000), comment: 'Инвентаризация', createdBy: db.storekeepers[i % 3].name, status: 'Подтверждён' }));
db.writeoffs = Array.from({ length: 7 }, (_, i) => ({ id: uid('wo'), code: `WO-${pad(i + 1, 5)}`, date: daysAgo(i * 6), createdAt: daysAgo(i * 6, 17), qty: int(1, 40), warehouse: db.warehouses[i % 3].name, sum: round(int(100, 4000) * 1000), comment: pick(['Истёк срок', 'Брак', 'Повреждение при доставке']), status: 'Подтверждён' }));
db.supplierReturns = Array.from({ length: 4 }, (_, i) => ({ id: uid('sr'), code: `SR-${pad(i + 1, 5)}`, date: daysAgo(i * 11), supplier: db.suppliers[i % 3].name, warehouse: db.warehouses[i % 3].name, qty: int(5, 60), sum: round(int(500, 9000) * 1000), comment: 'Брак', status: 'Подтверждён' }));

// строки складских документов (детализация); суммы документов пересчитываются по строкам
db.docLines = [];
(['purchases', 'transfers', 'adjustments', 'writeoffs', 'supplierReturns'] as const).forEach((coll, ci) => {
  db[coll].forEach((d, di) => {
    const n = 2 + ((di + ci) % 6);
    let qty = 0;
    let sum = 0;
    let blocks = 0;
    for (let k = 0; k < n; k++) {
      const p = db.products[(di * 7 + k * 5 + ci * 3) % db.products.length];
      const sign = coll === 'adjustments' && k % 2 ? -1 : 1;
      const b = 1 + ((di + k) % 12);
      const q = sign * b * p.inBlock;
      const price = coll === 'writeoffs' || coll === 'adjustments' ? p.cost : p.cost;
      db.docLines.push({ id: uid('dl'), docId: d.id, productId: p.id, product: p.name, category: p.category, price, blocks: sign * b, qty: q, sum: price * q, expiresAt: coll === 'purchases' ? daysAgo(-(200 + k * 30)) : '' });
      qty += q;
      sum += price * q;
      blocks += sign * b;
    }
    Object.assign(d, { qty, sum, blocks, createdBy: d.createdBy ?? db.storekeepers[di % 3].name, history: [] });
  });
});

// рейсы: закрепляем отгруженные заказы экспедитора за рейсом
db.trips.forEach((t) => {
  const pool = db.orders.filter((o) => o.expeditor === t.expeditor && ['Отгружен', 'Доставлен'].includes(o.status) && !o.tripId);
  pool.slice(0, t.orders).forEach((o, k) => Object.assign(o, { tripId: t.id, tripCode: t.code, tripSeq: k + 1 }));
  const mine = db.orders.filter((o) => o.tripId === t.id);
  Object.assign(t, { orders: mine.length, sum: mine.reduce((s, o) => s + o.total, 0), weight: mine.reduce((s, o) => s + (o.weight ?? 0), 0) });
});

// ---------- финансы ----------
db.payments = Array.from({ length: 90 }, (_, i) => {
  const o = db.orders[int(0, db.orders.length - 1)];
  const confirmed = i > 12 || rnd() > 0.6;
  const collector = rnd() > 0.5 ? o.agent : o.expeditor || o.agent;
  return {
    id: uid('pay'),
    code: `PAY-${pad(9000 - i)}`,
    date: daysAgo(Math.floor(i / 7), 11 + (i % 7)),
    createdAt: daysAgo(Math.floor(i / 7), 18),
    client: o.client,
    clientId: o.clientId,
    order: o.code,
    kind: 'Оплата',
    method: pick(db.paymentMethods.slice(0, 2)).name,
    direction: o.direction,
    amount: round(Math.abs(o.total) * (0.3 + rnd() * 0.7)),
    agent: o.agent,
    collector,
    collectorRole: collector === o.agent ? 'Агент' : 'Экспедитор',
    expeditor: o.expeditor,
    cashbox: confirmed ? db.cashboxes[0].name : '',
    status: confirmed ? 'Подтверждена' : 'Не подтверждена',
    clientConfirmed: rnd() > 0.7 ? 'Да' : '—',
    comment: '',
    createdBy: collector,
  };
});
db.supplierPayments = Array.from({ length: 8 }, (_, i) => ({ id: uid('sp'), code: `SP-${pad(i + 1, 5)}`, date: daysAgo(i * 5), supplier: db.suppliers[i % 3].name, cashbox: db.cashboxes[2].name, amount: round(int(10000, 120000) * 1000), comment: '' }));
db.expenses = Array.from({ length: 24 }, (_, i) => {
  const a = pick(db.expenseArticles);
  return { id: uid('exp'), code: `EXP-${pad(i + 1, 5)}`, fund: a.fund, article: a.name, cashbox: db.cashboxes[i % 2].name, amount: round(int(100, 9000) * 1000), date: daysAgo(i, 14), createdAt: daysAgo(i, 15), createdBy: db.cashiers[i % 2].name, excludePnl: false, comment: '' };
});
db.cashIncomes = Array.from({ length: 5 }, (_, i) => ({ id: uid('ci'), date: daysAgo(i * 6), cashbox: db.cashboxes[0].name, article: 'Прочий доход', amount: round(int(100, 3000) * 1000), comment: '' }));

// ---------- поле ----------
db.tasks = Array.from({ length: 16 }, (_, i) => ({ id: uid('task'), title: pick(['Выложить товар на полку', 'Забрать долг', 'Сделать фото витрины', 'Проверить цены конкурентов']), client: db.clients[i * 9].name, assigner: db.supervisors[i % 3].name, assignee: db.agents[i % 15].name, createdAt: daysAgo(i % 6, 9), due: daysAgo(-(i % 4), 18), type: pick(db.taskTypes).name, status: pick(['Новая', 'В работе', 'Выполнена', 'Просрочена']), assignerComment: '', assigneeComment: '' }));
db.equipment = Array.from({ length: 22 }, (_, i) => ({ id: uid('eq'), code: `EQ-${pad(i + 1, 4)}`, type: pick(db.inventoryTypes).name, group: db.inventoryGroups[0].name, serial: `SN${pad(i * 991, 7)}`, client: db.clients[i * 10].name, installedAt: daysAgo(int(10, 400)), status: pick(['Установлено', 'Установлено', 'На складе', 'В ремонте']) }));
db.visits = Array.from({ length: 120 }, (_, i) => {
  const c = db.clients[i % 200];
  const inZone = rnd() > 0.15;
  return { id: uid('v'), date: daysAgo(Math.floor(i / 20), 9 + (i % 9)), agent: c.agent, client: c.name, territory: c.territory, start: `${9 + (i % 9)}:${pad(int(0, 59), 2)}`, end: `${9 + (i % 9)}:${pad(int(0, 59), 2)}`, duration: int(3, 35), distance: inZone ? int(5, 240) : int(260, 1900), inZone: inZone ? 'Да' : 'Нет', result: pick(['Заказ', 'Заказ', 'Заказ', 'Отказ', 'Без заказа']), photos: int(0, 4) };
});
db.photoReports = Array.from({ length: 36 }, (_, i) => ({ id: uid('ph'), date: daysAgo(i % 6, 11), agent: db.agents[i % 15].name, client: db.clients[i * 5].name, category: pick(db.photoCategories).name, photos: int(1, 4), rating: pick(['—', '3', '4', '5']), comment: '' }));
db.bonuses = [
  { id: uid('bn'), name: 'Гель для стирки 5+1', kind: 'Бонус за количество', mode: 'Авто', condition: 5, bonus: 1, from: daysAgo(12), to: daysAgo(-18), budget: '—', active: true },
  { id: uid('bn'), name: 'Подгузники 10+1', kind: 'Бонус за количество', mode: 'Авто', condition: 10, bonus: 1, from: daysAgo(12), to: daysAgo(-18), budget: '—', active: true },
  { id: uid('bn'), name: 'Заказ от 3 млн — подарок', kind: 'Бонус за сумму заказа', mode: 'Авто', condition: 3000000, bonus: 1, from: daysAgo(40), to: daysAgo(-50), budget: '10 000 000', active: true },
  { id: uid('bn'), name: 'MML: полный ассортимент', kind: 'MML категория (По общ. кол-во)', mode: 'Ручной', condition: 6, bonus: 2, from: daysAgo(60), to: daysAgo(10), budget: '—', active: false },
];
db.discounts = [
  { id: uid('ds'), name: 'Скидка 5% опт', kind: 'Авто', percent: 5, from: daysAgo(30), to: daysAgo(-30), budget: '20 000 000', used: '4 200 000', agents: 'Все', products: 'Все', active: true },
  { id: uid('ds'), name: 'Ручная скидка до 3%', kind: 'Ручная', percent: 3, from: daysAgo(30), to: daysAgo(-30), budget: '—', used: '—', agents: 'Все', products: 'Категория: Парфюмерия', active: true },
];
db.kpiSets = [
  { id: uid('kpi'), period: 'Декабрь 2026', role: 'Агент', agents: 15, metrics: 'Сумма продаж, АКБ, Визиты, Фото' },
  { id: uid('kpi'), period: 'Декабрь 2026', role: 'Супервайзер', agents: 3, metrics: 'Выполнение плана группы, Визиты в геозоне' },
  { id: uid('kpi'), period: 'Декабрь 2026', role: 'Экспедитор', agents: 5, metrics: 'Доставлено вовремя, Сбор денег' },
];
db.limits = db.agents.slice(0, 10).map((a, i) => ({ id: uid('lim'), agent: a.name, product: db.products[i * 3].name, limit: int(20, 200), used: int(0, 20) }));
db.notifications = [
  { id: uid('n'), date: daysAgo(0, 10), text: '3 заказа ждут одобрения', kind: 'Заказы' },
  { id: uid('n'), date: daysAgo(0, 9), text: '5 оплат ждут подтверждения кассиром', kind: 'Касса' },
  { id: uid('n'), date: daysAgo(1, 17), text: '2 новых клиента ждут проверки', kind: 'Клиенты' },
];
db.integrationLog = Array.from({ length: 10 }, (_, i) => ({ id: uid('il'), date: daysAgo(i, 12), system: pick(['Telegram-бот', 'Импорт Excel', 'Мобильная синхронизация']), direction: pick(['Входящий', 'Исходящий']), status: rnd() > 0.15 ? 'OK' : 'Ошибка', message: '' }));
db.duplicates = Array.from({ length: 4 }, (_, i) => ({ id: uid('dup'), a: db.clients[i * 3].name, b: `${db.clients[i * 3].name} (дубль)`, reason: pick(['Совпадает телефон', 'Совпадает ИНН', 'Расстояние < 20 м']), territory: db.clients[i * 3].territory }));
db.clientStock = Array.from({ length: 30 }, (_, i) => ({ id: uid('cst'), date: daysAgo(i % 5, 12), client: db.clients[i * 4].name, agent: db.clients[i * 4].agent, product: db.products[i % db.products.length].name, qty: int(0, 40) }));
db.taraDocs = Array.from({ length: 12 }, (_, i) => ({ id: uid('tara'), client: db.clients[i * 6].name, tara: pick(db.tara).name, given: int(1, 20), returned: int(0, 10) }));
db.employeeBalances = [...db.agents.slice(0, 10), ...db.expeditors].map((e) => ({ id: uid('eb'), name: e.name, role: 'code' in e && String(e.code).startsWith('E') ? 'Экспедитор' : 'Агент', unconfirmed: round(int(0, 6000) * 1000), debt: round(int(0, 2000) * 1000) }));
db.plans = db.agents.slice(0, 15).map((a) => ({ id: uid('pl'), agent: a.name, sum: round(int(80000, 240000) * 1000, 1000000), qty: int(800, 3000), volume: int(800, 3000), akb: int(60, 160), orders: int(150, 420) }));
db.outletTargets = db.clients.slice(0, 40).map((c) => ({ id: uid('ot'), client: c.name, agent: c.agent, territory: c.territory, target: round(int(2000, 20000) * 1000), fact: round(int(0, 20000) * 1000) }));
db.productPlans = db.products.slice(0, 20).map((p) => ({ id: uid('pp'), product: p.name, category: p.category, month: 'Декабрь 2026', target: int(100, 1200), fact: int(0, 1200) }));
db.audits = Array.from({ length: 24 }, (_, i) => ({ id: uid('au'), date: daysAgo(i % 6, 12), client: db.clients[i * 8].name, agent: db.clients[i * 8].agent, territory: db.clients[i * 8].territory, sku: `${int(40, 100)}%`, facing: `${int(10, 45)}%`, poll: rnd() > 0.5 ? 'Да' : '—', photos: int(0, 5) }));
db.auditBrands = db.brands.map((b, i) => ({ ...b, id: uid('ab'), sort: i + 1 }));
db.polls = [{ id: uid('poll'), name: 'Есть ли конкуренты на полке?', from: daysAgo(30), to: daysAgo(-30), questions: 3, answers: 42, active: true }];

db.company = [{ id: 'co', name: 'Agentify Demo', legalName: '[ЮРИДИЧЕСКОЕ НАЗВАНИЕ]', region: 'Наманганская обл.', phone: '', supportPhone: '+998 00 000 00 00', email: '', address: '', director: '', bank: '', vat: 12, qtyButtons: 'Шт + Бл', telegramBot: '', showBonusButton: true, appUrl: 'https://example.com/agentify-agent.apk' }];
db.backups = [];
db.reportTemplates = [];
db.auditLog = [];

export const nowIso = () => new Date().toISOString();
export const newId = uid;
