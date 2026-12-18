// Адаптеры справочников, сотрудников, складов, товаров и клиентов к серверу (этап 2).
// Страницы работают с названиями («Категория: Супермаркет»), сервер — с id.
// Поэтому в серверном режиме справочники загружаются в кэш `db` при входе (preloadServerData),
// а здесь названия переводятся в id и обратно.
import { db, type Row } from "@/mocks/db";
import { ApiError, http } from "./http";

export type Adapter = {
  /** массовое изменение одним запросом (если сервер умеет) */
  bulk?: (ids: string[], patch: Partial<Row>) => Promise<number>;
  list: () => Promise<Row[]>;
  create: (d: Partial<Row>) => Promise<Row>;
  update: (id: string, patch: Partial<Row>) => Promise<Row>;
  remove?: (ids: string[]) => Promise<number>;
};

const WEEK = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const PERIODS: Record<string, number> = {
  "Каждую неделю": 1,
  "Раз в 2 недели": 2,
  "Раз в 4 недели": 4,
};
const PERIOD_NAMES = Object.fromEntries(
  Object.entries(PERIODS).map(([k, v]) => [v, k]),
);

const invert = (m: Record<string, string>) =>
  Object.fromEntries(Object.entries(m).map(([a, b]) => [b, a]));
const num = (v: unknown) =>
  v === "" || v === null || v === undefined ? null : Number(v);
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const blank = (v: unknown) => (v === "" || v === undefined ? null : v);

/** Название → id по кэшу справочника. Пусто → null; неизвестное название — ошибка. */
function idOf(collection: string, name: unknown, label: string): string | null {
  if (name === "" || name === null || name === undefined || name === "—")
    return null;
  const row = (db[collection] ?? []).find((r) => r.name === name);
  if (!row)
    throw new ApiError(
      422,
      "unknown",
      `${label}: «${name}» не найдено — обновите страницу`,
    );
  return row.id;
}
const nameOf = (collection: string, id: string | null | undefined) =>
  id ? ((db[collection] ?? []).find((r) => r.id === id)?.name ?? "") : "";

// ---------- плоские справочники ----------
type ExtraSpec = Record<string, Record<string, string> | true>; // ключ → карта значений веб→сервер или как есть
type DictCfg = { kind: string; tree?: boolean; extra?: ExtraSpec };

export const DICTS: Record<string, DictCfg> = {
  tradeDirections: { kind: "trade_direction" },
  territories: { kind: "territory", tree: true },
  clientCategories: { kind: "client_category" },
  clientTypes: { kind: "client_type" },
  channels: { kind: "channel" },
  clientClasses: { kind: "client_class" },
  units: { kind: "unit" },
  productCategories: { kind: "product_category", tree: true },
  brands: { kind: "brand" },
  productGroups: { kind: "product_group" },
  manufacturers: { kind: "manufacturer" },
  boxTypes: { kind: "box_type" },
  priceTypes: {
    kind: "price_type",
    extra: {
      kind: { Закуп: "purchase", Продажа: "sale" },
      manual: true,
      description: true,
    },
  },
  paymentMethods: {
    kind: "payment_method",
    extra: { kind: true, title: true },
  },
  rejectReasons: { kind: "reject_reason" },
  returnReasons: { kind: "return_reason" },
  photoCategories: { kind: "photo_category", extra: { required: true } },
  inventoryTypes: { kind: "inventory_type" },
  inventoryGroups: { kind: "inventory_group" },
  orderComments: { kind: "order_comment" },
  taskTypes: { kind: "task_type" },
  tara: { kind: "tara_type", extra: { price: true } },
  printers: { kind: "printer", extra: { width: true } },
  tags: {
    kind: "tag",
    extra: { scope: { Клиент: "client", Заказ: "order" }, color: true },
  },
  expenseFunds: { kind: "expense_fund" },
  expenseArticles: { kind: "expense_article", extra: { fund: true } },
};

function dictAdapter(collection: string, cfg: DictCfg): Adapter {
  const base = `/ref/${cfg.kind}`;
  const toRow = (x: any, all: any[]): Row => {
    const row: Row = {
      id: x.id,
      code: x.code ?? "",
      name: x.name,
      sort: x.sort,
      active: x.is_active,
    };
    if (cfg.tree) {
      row.parent = all.find((p) => p.id === x.parent_id)?.name ?? "";
      row.parentId = x.parent_id;
    }
    for (const [k, spec] of Object.entries(cfg.extra ?? {})) {
      const v = x.extra?.[k];
      row[k] = spec === true ? (v ?? "") : (invert(spec)[v] ?? v);
    }
    return row;
  };
  const toBody = (d: Partial<Row>) => {
    const o: Record<string, unknown> = {};
    if ("name" in d) o.name = d.name;
    if ("code" in d) o.code = blank(d.code);
    if ("sort" in d) o.sort = Number(d.sort) || 0;
    if ("active" in d) o.is_active = !!d.active;
    if (cfg.tree && "parent" in d)
      o.parent_id = idOf(collection, d.parent, "Родитель");
    const extra: Record<string, unknown> = {};
    for (const [k, spec] of Object.entries(cfg.extra ?? {})) {
      if (!(k in d)) continue;
      const v = d[k];
      extra[k] =
        spec === true
          ? typeof v === "string"
            ? blank(v)
            : (v ?? null)
          : (spec[v] ?? v);
      if (k === "price") extra[k] = num(v);
    }
    if (Object.keys(extra).length) o.extra = extra;
    return o;
  };
  const list = async () => {
    const all = await http<any[]>(base);
    return all.map((x) => toRow(x, all));
  };
  return {
    list,
    create: async (d) =>
      toRow(
        await http(base, { method: "POST", json: toBody(d) }),
        db[collection] ?? [],
      ),
    update: async (id, patch) =>
      toRow(
        await http(`${base}/${id}`, { method: "PATCH", json: toBody(patch) }),
        db[collection] ?? [],
      ),
    remove: async (ids) => {
      for (const id of ids) await http(`${base}/${id}`, { method: "DELETE" });
      return ids.length;
    },
  };
}

// ---------- сотрудники ----------
const EMP_KINDS: Record<string, string[]> = {
  agents: ["agent", "vanseller"],
  supervisors: ["supervisor"],
  expeditors: ["expeditor"],
  merchandisers: ["merchandiser"],
  cashiers: ["cashier"],
  storekeepers: ["storekeeper"],
};
const AGENT_KIND: Record<string, string> = {
  "Торговый представитель": "agent",
  "Van-selling": "vanseller",
};

let employees: any[] = [];
const loadEmployees = async () =>
  (employees = (await http<{ items: any[] }>("/employees?limit=5000")).items);
const empName = (id: string | null) =>
  employees.find((e) => e.id === id)?.full_name ?? "";
function empId(name: unknown, kinds: string[], label: string): string | null {
  if (!name) return null;
  const e = employees.find(
    (x) => x.full_name === name && kinds.includes(x.kind),
  );
  if (!e) throw new ApiError(422, "unknown", `${label}: «${name}» не найден`);
  return e.id;
}

function empRow(e: any): Row {
  const priceTypes = (e.price_type_ids as string[])
    .map((id) => nameOf("priceTypes", id))
    .filter(Boolean);
  return {
    id: e.id,
    code: e.code ?? "",
    name: e.full_name,
    phone: e.phone ?? "",
    login: e.login ?? "",
    kind:
      e.kind === "vanseller"
        ? "Van-selling"
        : e.kind === "agent"
          ? "Торговый представитель"
          : e.kind,
    direction: nameOf("tradeDirections", e.trade_direction_id),
    supervisor: empName(e.supervisor_id),
    vehicle: e.vehicle ?? "",
    debtLimit: Number(e.debt_limit),
    priceTypesList: priceTypes,
    priceTypes: priceTypes.join(", "),
    active: e.is_active,
    userId: e.user_id,
    agents: employees.filter((a) => a.supervisor_id === e.id).length,
    tempPassword: e.temp_password ?? undefined,
  };
}

function empAdapter(collection: string): Adapter {
  const kinds = EMP_KINDS[collection];
  const body = (d: Partial<Row>, creating: boolean) => {
    const o: Record<string, unknown> = {};
    if (creating || "kind" in d)
      o.kind =
        collection === "agents"
          ? (AGENT_KIND[d.kind as string] ?? "agent")
          : kinds[0];
    if ("name" in d) o.full_name = d.name;
    if ("code" in d) o.code = blank(d.code);
    if ("phone" in d) o.phone = blank(d.phone);
    if ("vehicle" in d) o.vehicle = blank(d.vehicle);
    if ("direction" in d)
      o.trade_direction_id = idOf(
        "tradeDirections",
        d.direction,
        "Направление",
      );
    if ("supervisor" in d)
      o.supervisor_id = empId(d.supervisor, ["supervisor"], "Супервайзер");
    if ("debtLimit" in d) o.debt_limit = Number(d.debtLimit) || 0;
    if ("active" in d) o.is_active = !!d.active;
    if ("priceTypesList" in d)
      o.price_type_ids = ((d.priceTypesList as string[]) ?? []).map((n) =>
        idOf("priceTypes", n, "Тип цены"),
      );
    if (d.login) o.login = String(d.login).trim();
    return o;
  };
  return {
    list: async () =>
      (await loadEmployees()).filter((e) => kinds.includes(e.kind)).map(empRow),
    create: async (d) => {
      const e = await http<any>("/employees", {
        method: "POST",
        json: body(d, true),
      });
      employees.push(e);
      return empRow(e);
    },
    update: async (id, patch) => {
      const b = body(patch, false);
      const cur = employees.find((e) => e.id === id);
      if (cur?.login && b.login === cur.login) delete b.login;
      return empRow(
        await http(`/employees/${id}`, { method: "PATCH", json: b }),
      );
    },
    remove: async () => {
      throw new ApiError(
        409,
        "no_delete",
        "Сотрудники не удаляются — деактивируйте их",
      );
    },
  };
}

// ---------- склады и поставщики ----------
const WH_KIND: Record<string, string> = {
  Основной: "main",
  "Van-selling": "van",
  Брак: "defect",
};

const whRow = (w: any): Row => {
  const direction = nameOf("tradeDirections", w.trade_direction_id);
  return {
    id: w.id,
    code: w.code ?? "",
    name: w.name,
    kind: invert(WH_KIND)[w.kind] ?? w.kind,
    direction: direction || "—",
    storekeeper: empName(w.storekeeper_id) || empName(w.van_employee_id),
    agents:
      w.kind === "van"
        ? 1
        : employees.filter(
            (a) =>
              ["agent", "vanseller"].includes(a.kind) &&
              a.trade_direction_id &&
              a.trade_direction_id === w.trade_direction_id,
          ).length,
    expeditors: 0,
    active: w.is_active,
  };
};
const whBody = (d: Partial<Row>) => {
  const o: Record<string, unknown> = {};
  if ("name" in d) o.name = d.name;
  if ("code" in d) o.code = blank(d.code);
  if ("kind" in d) o.kind = WH_KIND[d.kind as string] ?? "main";
  if ("direction" in d)
    o.trade_direction_id = idOf("tradeDirections", d.direction, "Направление");
  if ("storekeeper" in d) {
    const van = (d.kind ?? "") === "Van-selling";
    o[van ? "van_employee_id" : "storekeeper_id"] = empId(
      d.storekeeper,
      van ? ["agent", "vanseller"] : ["storekeeper"],
      van ? "Ван-селлер" : "Складчик",
    );
  }
  if ("active" in d) o.is_active = !!d.active;
  return o;
};

const supRow = (s: any): Row => ({
  id: s.id,
  code: s.code ?? "",
  name: s.name,
  inn: s.inn ?? "",
  phone: s.phone ?? "",
  address: s.address ?? "",
  bank: s.bank ?? "",
  balance: Number(s.balance ?? 0),
  active: s.is_active,
});
const supBody = (d: Partial<Row>) => {
  const o: Record<string, unknown> = {};
  for (const [w, s] of [
    ["name", "name"],
    ["code", "code"],
    ["inn", "inn"],
    ["phone", "phone"],
    ["address", "address"],
    ["bank", "bank"],
  ])
    if (w in d) o[s] = w === "name" ? d[w] : blank(d[w]);
  if ("active" in d) o.is_active = !!d.active;
  return o;
};

const crud = (
  path: string,
  toRow: (x: any) => Row,
  toBody: (d: Partial<Row>) => Record<string, unknown>,
  deletable = true,
): Adapter => ({
  list: async () =>
    (await http<{ items: any[] }>(`${path}?limit=5000`)).items.map(toRow),
  create: async (d) =>
    toRow(await http(path, { method: "POST", json: toBody(d) })),
  update: async (id, patch) =>
    toRow(
      await http(`${path}/${id}`, { method: "PATCH", json: toBody(patch) }),
    ),
  remove: deletable
    ? async (ids) => {
        for (const id of ids) await http(`${path}/${id}`, { method: "DELETE" });
        return ids.length;
      }
    : async () => {
        throw new ApiError(
          409,
          "no_delete",
          "Запись не удаляется — деактивируйте её",
        );
      },
});

// ---------- товары ----------
/** Цены товара в списке: «Себестоимость» — первый закупочный тип цены, «Цена» — первый тип продажи. */
const priceTypeOf = (kind: "Закуп" | "Продажа") =>
  (db.priceTypes ?? []).filter((p) => p.kind === kind && p.active !== false)[0]
    ?.id as string | undefined;

const PRODUCT_REFS: [string, string, string, string][] = [
  ["category", "category_id", "productCategories", "Категория"],
  ["direction", "trade_direction_id", "tradeDirections", "Направление"],
  ["unit", "unit_id", "units", "Единица"],
  ["brand", "brand_id", "brands", "Бренд"],
  ["group", "group_id", "productGroups", "Группа"],
  ["manufacturer", "manufacturer_id", "manufacturers", "Производитель"],
];
const PRODUCT_PLAIN: [string, string, "num" | "str" | "bool"][] = [
  ["name", "name", "str"],
  ["code", "code", "str"],
  ["sku", "sku", "str"],
  ["nameUz", "name_uz", "str"],
  ["ikpu", "ikpu_code", "str"],
  ["volume", "volume", "num"],
  ["weight", "weight_kg", "num"],
  ["inBlock", "pcs_in_block", "num"],
  ["blocksInBox", "blocks_in_box", "num"],
  ["shelfLife", "shelf_life_days", "num"],
  ["sort", "sort", "num"],
  ["sellByBlock", "sell_by_block", "bool"],
  ["mml", "is_mml", "bool"],
  ["powerSku", "is_power_sku", "bool"],
  ["active", "is_active", "bool"],
];

const productRow = (p: any): Row => {
  const row: Row = {
    id: p.id,
    barcode: p.barcodes[0] ?? "",
    barcodes: p.barcodes,
    createdAt: p.created_at,
    subcategory: "",
  };
  for (const [w, s, c] of PRODUCT_REFS) row[w] = nameOf(c, p[s]);
  for (const [w, s, t] of PRODUCT_PLAIN)
    row[w] =
      t === "num"
        ? p[s] === null
          ? ""
          : Number(p[s])
        : t === "str"
          ? str(p[s])
          : !!p[s];
  const cost = priceTypeOf("Закуп");
  const sale = priceTypeOf("Продажа");
  row.cost = cost && p.prices[cost] !== undefined ? Number(p.prices[cost]) : 0;
  row.price = sale && p.prices[sale] !== undefined ? Number(p.prices[sale]) : 0;
  return row;
};
const productBody = (d: Partial<Row>) => {
  const o: Record<string, unknown> = {};
  for (const [w, s, c, l] of PRODUCT_REFS) if (w in d) o[s] = idOf(c, d[w], l);
  for (const [w, s, t] of PRODUCT_PLAIN)
    if (w in d)
      o[s] =
        t === "num"
          ? num(d[w])
          : t === "str"
            ? w === "name"
              ? d[w]
              : blank(d[w])
            : !!d[w];
  if (o.pcs_in_block === null) o.pcs_in_block = 1;
  if (o.blocks_in_box === null) o.blocks_in_box = 1;
  if (o.sort === null) o.sort = 0;
  if ("barcode" in d)
    o.barcodes = String(d.barcode ?? "")
      .split(/[\s,;]+/)
      .filter(Boolean);
  return o;
};
/** Изменённые в карточке цены сохраняются новым прайс-листом (история цен не теряется). */
async function savePrices(productId: string, d: Partial<Row>, before?: Row) {
  for (const [key, kind] of [
    ["cost", "Закуп"],
    ["price", "Продажа"],
  ] as const) {
    if (!(key in d) || d[key] === "" || d[key] === null) continue;
    const v = Number(d[key]);
    if (!Number.isFinite(v) || v < 0 || (before && Number(before[key]) === v))
      continue;
    const pt = priceTypeOf(kind);
    if (!pt)
      throw new ApiError(
        422,
        "no_price_type",
        `Нет активного типа цены «${kind}» — создайте его в настройках`,
      );
    await http("/price-lists", {
      method: "POST",
      json: {
        price_type_id: pt,
        comment: "Из карточки товара",
        items: [{ product_id: productId, price: v }],
      },
    });
  }
}
const productsAdapter: Adapter = {
  list: async () =>
    (await http<{ items: any[] }>("/products?limit=5000")).items.map(
      productRow,
    ),
  create: async (d) => {
    const p = await http<any>("/products", {
      method: "POST",
      json: productBody(d),
    });
    await savePrices(p.id, d);
    return productRow(await http(`/products/${p.id}`));
  },
  update: async (id, patch) => {
    const before = (db.products ?? []).find((r) => r.id === id);
    const b = productBody(patch);
    if (Object.keys(b).length)
      await http(`/products/${id}`, { method: "PATCH", json: b });
    await savePrices(id, patch, before);
    return productRow(await http(`/products/${id}`));
  },
  remove: async (ids) => {
    for (const id of ids) await http(`/products/${id}`, { method: "DELETE" });
    return ids.length;
  },
};

// ---------- клиенты ----------
const CLIENT_REFS: [string, string, string, string][] = [
  ["territory", "territory_id", "territories", "Территория"],
  ["category", "category_id", "clientCategories", "Категория"],
  ["type", "type_id", "clientTypes", "Тип клиента"],
  ["channel", "channel_id", "channels", "Канал"],
  ["clientClass", "class_id", "clientClasses", "Класс"],
  ["priceType", "price_type_id", "priceTypes", "Тип цены"],
];
const CLIENT_PLAIN: [string, string][] = [
  ["name", "name"],
  ["code", "code"],
  ["legalName", "legal_name"],
  ["contact", "contact_name"],
  ["phone", "phone"],
  ["address", "address"],
  ["landmark", "landmark"],
  ["inn", "inn"],
  ["contract", "contract_no"],
  ["note", "note"],
];
const AGENT_KEYS = [
  ["agent", "days1", "period1"],
  ["agent2", "days2", "period2"],
  ["agent3", "days3", "period3"],
] as const;

const clientRow = (c: any): Row => {
  const row: Row = {
    id: c.id,
    status: c.status,
    active: c.is_active,
    creditLimit: Number(c.credit_limit),
    consignmentDays: c.credit_days,
  };
  for (const [w, s, coll] of CLIENT_REFS) row[w] = nameOf(coll, c[s]);
  for (const [w, s] of CLIENT_PLAIN) row[w] = str(c[s]);
  row.expeditor = empName(c.expeditor_id);
  for (const [i, [a, days, period]] of AGENT_KEYS.entries()) {
    const asg = c.assignments.find((x: any) => x.slot === i + 1);
    row[a] = asg ? empName(asg.employee_id) : "";
    row[days] = asg ? asg.weekdays.map((d: number) => WEEK[d - 1]) : [];
    row[period] = asg ? PERIOD_NAMES[asg.week_period] : "";
  }
  // как в списке клиентов SalesDoctor: все агенты со своими днями и общий набор дней
  const slots = AGENT_KEYS.map(([a, days]) => ({ name: row[a] as string, days: row[days] as string[] })).filter((x) => x.name);
  row.agents = slots.map((x) => x.name);
  row.agentDays = slots.map((x) => (x.days.length ? `${x.name} (${x.days.join(", ")})` : x.name)).join("\n");
  row.visitDays = WEEK.filter((d) => slots.some((x) => x.days.includes(d)));
  row.day = (row.visitDays as string[]).join(", ");
  row.tags = (c.tag_ids as string[])
    .map((t) => nameOf("tags", t))
    .filter(Boolean);
  row.lat = c.lat === null ? null : Number(c.lat);
  row.lng = c.lng === null ? null : Number(c.lng);
  row.location = row.lat !== null ? { lat: row.lat, lng: row.lng } : null;
  row.gps = row.location ? "Есть" : "Нет";
  row.balance = Number(c.balance);
  row.debt = Math.max(0, -row.balance);
  row.createdAt = c.created_at ?? "";
  return row;
};
const clientBody = (d: Partial<Row>, current?: Row) => {
  const o: Record<string, unknown> = {};
  for (const [w, s, coll, l] of CLIENT_REFS)
    if (w in d) o[s] = idOf(coll, d[w], l);
  for (const [w, s] of CLIENT_PLAIN)
    if (w in d) o[s] = w === "name" ? d[w] : blank(d[w]);
  if ("expeditor" in d)
    o.expeditor_id = empId(d.expeditor, ["expeditor"], "Экспедитор");
  if ("creditLimit" in d) o.credit_limit = Number(d.creditLimit) || 0;
  if ("consignmentDays" in d) o.credit_days = Number(d.consignmentDays) || 0;
  if ("active" in d) o.is_active = !!d.active;
  if ("status" in d) o.status = d.status;
  if ("tags" in d)
    o.tag_ids = ((d.tags as string[]) ?? []).map((t) => idOf("tags", t, "Тег"));
  const loc =
    "location" in d
      ? d.location
      : "lat" in d
        ? { lat: d.lat, lng: d.lng }
        : undefined;
  if (loc !== undefined) {
    o.lat = loc?.lat != null ? Number(Number(loc.lat).toFixed(6)) : null;
    o.lng = loc?.lng != null ? Number(Number(loc.lng).toFixed(6)) : null;
  }
  // закрепление агентов: меняется, если в изменении есть любое поле агента / дней
  if (AGENT_KEYS.some((k) => k.some((f) => f in d)) || "day" in d) {
    const merged = { ...(current ?? {}), ...d };
    if ("day" in d && !("days1" in d))
      merged.days1 = String(d.day ?? "")
        .split(/[,\s]+/)
        .filter(Boolean);
    o.assignments = AGENT_KEYS.flatMap(([a, days, period], i) => {
      const id = empId(
        merged[a],
        ["agent", "vanseller", "merchandiser"],
        `Агент ${i + 1}`,
      );
      if (!id) return [];
      const wd = (
        Array.isArray(merged[days])
          ? merged[days]
          : String(merged[days] ?? "").split(",")
      )
        .map((x: string) => WEEK.indexOf(x.trim()) + 1)
        .filter((x: number) => x > 0);
      return [
        {
          slot: i + 1,
          employee_id: id,
          weekdays: wd,
          week_period: PERIODS[merged[period]] ?? 1,
        },
      ];
    });
  }
  return o;
};
const clientsAdapter: Adapter = {
  list: async () => {
    if (!employees.length) await loadEmployees().catch(() => []);
    return (await http<{ items: any[] }>("/clients?limit=10000")).items.map(
      clientRow,
    );
  },
  create: async (d) =>
    clientRow(await http("/clients", { method: "POST", json: clientBody(d) })),
  update: async (id, patch) => {
    // закрепления агентов сливаются с актуальной версией с сервера, а не с кэшем страницы
    const touchesAgents =
      AGENT_KEYS.some((k) => k.some((f) => f in patch)) || "day" in patch;
    const current = touchesAgents
      ? clientRow(await http(`/clients/${id}`))
      : undefined;
    return clientRow(
      await http(`/clients/${id}`, {
        method: "PATCH",
        json: clientBody(patch, current),
      }),
    );
  },
  remove: async () => {
    throw new ApiError(
      409,
      "no_delete",
      "Клиенты не удаляются — деактивируйте их",
    );
  },
};

// ---------- профиль компании ----------
const COMPANY_SETTINGS = [
  "qtyButtons",
  "telegramBot",
  "appUrl",
  "showBonusButton",
];
export async function loadCompany(): Promise<Row> {
  const c = await http<any | null>("/company");
  const row: Row = { id: "co", name: "", vat: 12 };
  if (c) {
    Object.assign(row, {
      name: c.name,
      legalName: str(c.legal_name),
      region: str(c.region),
      phone: str(c.phone),
      supportPhone: str(c.support_phone),
      email: str(c.email),
      address: str(c.address),
      director: str(c.director),
      bank: str(c.bank),
      vat: Number(c.vat_rate),
    });
    for (const k of COMPANY_SETTINGS) row[k] = c.settings?.[k] ?? "";
  }
  return row;
}
export async function saveCompany(v: Row): Promise<Row> {
  const settings = Object.fromEntries(
    COMPANY_SETTINGS.map((k) => [k, v[k] ?? null]),
  );
  await http("/company", {
    method: "PUT",
    json: {
      name: v.name,
      legal_name: blank(v.legalName),
      region: blank(v.region),
      phone: blank(v.phone),
      support_phone: blank(v.supportPhone),
      email: blank(v.email),
      address: blank(v.address),
      director: blank(v.director),
      bank: blank(v.bank),
      vat_rate: Number(v.vat) || 0,
      settings,
    },
  });
  return loadCompany();
}

export const REF_ADAPTERS: Record<string, Adapter> = {
  ...Object.fromEntries(
    Object.entries(DICTS).map(([c, cfg]) => [c, dictAdapter(c, cfg)]),
  ),
  ...Object.fromEntries(Object.keys(EMP_KINDS).map((c) => [c, empAdapter(c)])),
  warehouses: crud("/warehouses", whRow, whBody),
  suppliers: crud("/suppliers", supRow, supBody),
  products: productsAdapter,
  clients: clientsAdapter,
};

/**
 * Серверный режим: заменить mock-данные этих коллекций серверными. Порядок важен —
 * сначала справочники (по ним строятся названия), затем сотрудники, затем остальное.
 * Коллекция, к которой нет доступа, остаётся пустой — mock-данные не показываются.
 */
export async function preloadServerData(groups: Record<string, Adapter>[] = []) {
  const fill = async (names: string[], adapters: Record<string, Adapter>) =>
    Promise.all(
      names.map(async (c) => {
        try {
          db[c] = await adapters[c].list();
        } catch {
          db[c] = [];
        }
      }),
    );
  await fill(Object.keys(DICTS), REF_ADAPTERS);
  await loadEmployees().catch(() => (employees = []));
  await fill(Object.keys(EMP_KINDS), REF_ADAPTERS);
  await fill(["warehouses", "suppliers", "products", "clients"], REF_ADAPTERS);
  await Promise.all(groups.map((g) => fill(Object.keys(g), g))); // группы независимы — грузим параллельно
  try {
    db.company = [await loadCompany()];
  } catch {
    /* профиль компании останется по умолчанию */
  }
}
