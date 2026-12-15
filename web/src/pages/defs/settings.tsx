import { useEffect, useState, type ReactNode } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { mobileApi } from "@/api/mobile";
import { ServerAppConfigModal } from "./team";
import { ServerTelegramPanel } from "./telegram";
import { ServerClosingPage } from "./closingServer";
import QRCode from "qrcode";
import type {
  Column,
  FieldDef,
  FormDef,
  ListDef,
  Row,
} from "@/components/types";
import { ImportModal, ListPage } from "@/pages/ListPage";
import { openPrint } from "@/lib/print";
import { toNumber } from "@/lib/files";
import { SETTINGS_MENU } from "@/nav/menu";
import { db, newId, ROLES } from "@/mocks/db";
import { options } from "@/api/client";
import {
  Badge,
  Kpi,
  Modal,
  MultiSelect,
  PageHeader,
  Tabs,
  useToast,
} from "@/components/ui";
import { openModal } from "@/components/ModalHost";
import { isServerMode } from "@/api/auth";
import { resetUserPassword } from "@/api/remote";
import { saveCompany } from "@/api/remoteRef";
import { errorText } from "@/api/http";
import { FieldGrid, FormModal } from "@/components/Form";
import { DataTable } from "@/components/DataTable";
import { downloadCsv, money } from "@/format";

export function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="settings">
      <nav className="settings-nav" aria-label="Настройки">
        {SETTINGS_MENU.map((s, i) => (
          <NavLink key={s.path} to={s.path}>
            {i + 1}. {s.title}
          </NavLink>
        ))}
      </nav>
      <div className="settings-body">{children}</div>
    </div>
  );
}

const S = (node: ReactNode) => () => <SettingsLayout>{node}</SettingsLayout>;

// generic dictionary: code, name, sort, active
const dictCols = (extra: Column[] = []): Column[] => [
  { key: "code", title: "Код", width: "90px" },
  { key: "name", title: "Название" },
  ...extra,
  { key: "sort", title: "Сортировка", kind: "number" },
  { key: "active", title: "Активный", kind: "bool" },
];
const dictForm = (title: string, extra: FieldDef[] = []): FormDef => ({
  title,
  fields: [
    { key: "name", label: "Название", required: true },
    { key: "code", label: "Код" },
    ...extra,
    { key: "sort", label: "Сортировка", type: "number", default: 500 },
    { key: "active", label: "Активный", type: "checkbox", default: true },
  ],
});
const dict = (
  title: string,
  collection: string,
  extraCols: Column[] = [],
  extraFields: FieldDef[] = [],
  sub?: string,
): ListDef => ({
  title,
  sub,
  collection,
  columns: dictCols(extraCols),
  create: dictForm(title, extraFields),
  editable: true,
  activeToggle: true,
  importExcel: true,
  bulk: [
    { label: "Активировать", patch: { active: true } },
    { label: "Деактивировать", patch: { active: false } },
  ],
});

// ---------- товар ----------
export const productForm: FormDef = {
  title: "Товар",
  wide: true,
  tabs: [
    {
      title: "Основное",
      fields: [
        { key: "name", label: "Название", required: true, span: 2 },
        {
          key: "category",
          label: "Категория",
          type: "select",
          options: () => options("productCategories"),
          required: true,
        },
        {
          key: "direction",
          label: "Направление торговли",
          type: "select",
          options: () => options("tradeDirections"),
          required: true,
        },
        { key: "subcategory", label: "Подкатегория" },
        {
          key: "unit",
          label: "Единица измерения",
          type: "select",
          options: () => options("units"),
          default: "шт",
        },
        { key: "volume", label: "Объём", type: "number", default: 1 },
        { key: "weight", label: "Вес (кг)", type: "number", default: 1 },
        {
          key: "inBlock",
          label: "Кол-во штук в блоке",
          type: "number",
          default: 1,
        },
        {
          key: "blocksInBox",
          label: "Кол-во блоков в коробке",
          type: "number",
          default: 1,
        },
      ],
    },
    {
      title: "Дополнительное",
      fields: [
        { key: "sort", label: "Сортировка", type: "number", default: 500 },
        { key: "shelfLife", label: "Срок хранения (дней)", type: "number" },
        { key: "barcode", label: "Штрих-код" },
        { key: "gtin", label: "GTIN" },
        { key: "sku", label: "Артикул" },
        { key: "sapCode", label: "SAP-код" },
        { key: "code", label: "Код" },
        { key: "nameUz", label: "Название (узбекский)" },
        { key: "active", label: "Активный", type: "checkbox", default: true },
        {
          key: "sellByBlock",
          label: "Продажа только блоками",
          type: "checkbox",
        },
        {
          key: "mml",
          label: "ММЛ (обязательный ассортимент)",
          type: "checkbox",
        },
        { key: "powerSku", label: "POWER SKU", type: "checkbox" },
      ],
    },
    {
      title: "Аудит",
      fields: [
        {
          key: "brand",
          label: "Бренд",
          type: "select",
          options: () => options("brands"),
        },
        {
          key: "group",
          label: "Группа",
          type: "select",
          options: () => options("productGroups"),
        },
        { key: "segment", label: "Сегмент" },
        {
          key: "manufacturer",
          label: "Производитель",
          type: "select",
          options: () => options("manufacturers"),
        },
      ],
    },
    {
      title: "ИКПУ",
      fields: [
        { key: "ikpu", label: "Код ИКПУ (17 знаков)" },
        { key: "ikpuPackage", label: "Код упаковки (ИКПУ)" },
        { key: "ikpuUnit", label: "Код условной единицы (ИКПУ)" },
      ],
    },
    {
      title: "Фото",
      fields: [
        { key: "photo", label: "Фотографии товара", type: "file", span: "all" },
      ],
    },
    {
      title: "Упаковка",
      fields: [
        {
          key: "boxType",
          label: "Тип упаковки",
          type: "select",
          options: () => options("boxTypes"),
        },
        { key: "boxW", label: "Ширина, мм", type: "number" },
        { key: "boxL", label: "Длина, мм", type: "number" },
        { key: "boxH", label: "Высота, мм", type: "number" },
        { key: "boxBarcode", label: "Штрих-код упаковки" },
      ],
    },
  ],
};
const productsDef: ListDef = {
  title: "Товары",
  collection: "products",
  columns: [
    { key: "code", title: "Код" },
    { key: "name", title: "Название" },
    { key: "category", title: "Категория" },
    { key: "direction", title: "Направление" },
    { key: "brand", title: "Бренд" },
    { key: "barcode", title: "Штрих-код" },
    { key: "sku", title: "Артикул" },
    { key: "volume", title: "Объём", kind: "number", hidden: true },
    { key: "weight", title: "Вес", kind: "number", hidden: true },
    { key: "inBlock", title: "Шт в блоке", kind: "number" },
    { key: "blocksInBox", title: "Блоков в коробке", kind: "number" },
    { key: "createdAt", title: "Создан", kind: "date", hidden: true },
    { key: "createdBy", title: "Кем создан", hidden: true },
  ],
  filters: [
    { key: "category", label: "Категория" },
    { key: "direction", label: "Направление торговли" },
    { key: "brand", label: "Бренд" },
    { key: "group", label: "Группа" },
  ],
  create: productForm,
  createLabel: "Новый товар",
  editable: true,
  activeToggle: true,
  importExcel: true,
  importServer: "products",
  extraButtons: [
    {
      label: "Связанные товары",
      onClick: () =>
        openModal((close) => <RelatedProductsModal onClose={close} />),
    },
  ],
  bulk: [
    { label: "Активировать", patch: { active: true } },
    { label: "Деактивировать", patch: { active: false } },
    {
      label: "Групповое редактирование",
      form: [
        {
          key: "category",
          label: "Категория",
          type: "select",
          options: () => ["", ...options("productCategories")],
        },
        {
          key: "brand",
          label: "Бренд",
          type: "select",
          options: () => ["", ...options("brands")],
        },
        {
          key: "direction",
          label: "Направление торговли",
          type: "select",
          options: () => ["", ...options("tradeDirections")],
        },
        { key: "inBlock", label: "Штук в блоке", type: "number" },
      ],
      patchFrom: (v) =>
        Object.fromEntries(
          Object.entries(v).filter(
            ([, x]) => x !== "" && x !== undefined && x !== null,
          ),
        ),
    },
  ],
};

// ---------- связанные товары ----------
function RelatedProductsModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [main, setMain] = useState(db.products[0]?.id ?? "");
  const p = db.products.find((x) => x.id === main);
  const [related, setRelated] = useState<string[]>(p?.related ?? []);
  const pick = (id: string) => {
    setMain(id);
    setRelated(db.products.find((x) => x.id === id)?.related ?? []);
  };
  return (
    <Modal
      wide
      title="Связанные товары"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Закрыть
          </button>
          <button
            className="btn primary"
            onClick={() => {
              if (p) p.related = related;
              toast(`Связанных товаров: ${related.length}`);
            }}
          >
            Сохранить
          </button>
        </>
      }
    >
      <div className="small muted">
        Агент увидит связанные товары как подсказку «Часто берут вместе» при
        добавлении основного товара в заказ.
      </div>
      <label className="field">
        Основной товар
        <select
          className="select"
          value={main}
          onChange={(e) => pick(e.target.value)}
        >
          {db.products.map((x) => (
            <option key={x.id} value={x.id}>
              {x.code} · {x.name}
            </option>
          ))}
        </select>
      </label>
      <div className="field">
        Связанные товары
        <MultiSelect
          label="Выберите товары"
          options={db.products.filter((x) => x.id !== main).map((x) => x.name)}
          value={related.map(
            (id) => db.products.find((x) => x.id === id)?.name ?? "",
          )}
          onChange={(names) =>
            setRelated(
              names.map((n) => db.products.find((x) => x.name === n)!.id),
            )
          }
        />
      </div>
      {related.length > 0 && (
        <DataTable
          footer={false}
          columns={[
            { key: "code", title: "Код" },
            { key: "name", title: "Товар" },
            { key: "category", title: "Категория" },
          ]}
          rows={db.products.filter((x) => related.includes(x.id))}
        />
      )}
    </Modal>
  );
}

// ---------- профиль компании ----------
function AppQrModal({ onClose }: { onClose: () => void }) {
  const url = String(db.company[0]?.appUrl ?? '');
  const [src, setSrc] = useState("");
  useEffect(() => {
    QRCode.toDataURL(url, { margin: 1, width: 280 }).then(setSrc, () =>
      setSrc(""),
    );
  }, [url]);
  return (
    <Modal
      title="QR для скачивания приложения агента"
      onClose={onClose}
      footer={
        <>
          <button
            className="btn"
            onClick={() => navigator.clipboard?.writeText(url)}
          >
            Скопировать ссылку
          </button>
          <button
            className="btn primary"
            onClick={() =>
              openPrint("qr", [], {
                title: "Приложение Agentify для агентов",
                items: [
                  {
                    value: url,
                    title: "Agentify — приложение агента",
                    sub: "Отсканируйте камерой телефона",
                  },
                ],
              })
            }
          >
            Печать
          </button>
        </>
      }
    >
      <div style={{ display: "grid", placeItems: "center", gap: 8 }}>
        {src ? (
          <img
            src={src}
            width={220}
            height={220}
            alt="QR-код ссылки на приложение"
          />
        ) : (
          <div style={{ width: 220, height: 220 }} />
        )}
        <code className="small">{url}</code>
        <span className="small muted">
          Ссылка задаётся в поле «Ссылка на приложение».
        </span>
      </div>
    </Modal>
  );
}

function CompanyPage() {
  const toast = useToast();
  const [edit, setEdit] = useState(false);
  const [qr, setQr] = useState(false);
  const [v, setV] = useState<Record<string, any>>(() => ({ ...db.company[0] }));
  const fields: FieldDef[] = [
    { key: "name", label: "Название", required: true },
    { key: "legalName", label: "Юридическое название" },
    { key: "region", label: "Регион" },
    { key: "phone", label: "Телефон", type: "phone" },
    {
      key: "supportPhone",
      label: "Телефон поддержки (для меню «Помощь»)",
      type: "phone",
    },
    { key: "email", label: "Email" },
    { key: "address", label: "Адрес", span: 2 },
    { key: "director", label: "Руководитель" },
    { key: "bank", label: "Банк, Р/С, МФО", span: 2 },
    { key: "vat", label: "Ставка НДС, %", type: "number" },
    { key: "other", label: "Другие настройки", type: "title" },
    {
      key: "qtyButtons",
      label: "Кнопки количества в приложении",
      type: "select",
      options: ["Шт", "Шт + Бл", "Бл", "+1", "+4", "−1"],
    },
    {
      key: "telegramBot",
      label: "Telegram-бот (токен задаётся на сервере)",
      placeholder: "@имя_бота",
    },
    { key: "appUrl", label: "Ссылка на приложение (APK / магазин)", span: 2 },
    {
      key: "showBonusButton",
      label: "Показывать кнопку бонуса в приложении",
      type: "checkbox",
    },
    { key: "logo", label: "Логотип для печати", type: "file" },
  ];
  return (
    <div className="page">
      <PageHeader title="Профиль компании">
        <button className="btn" onClick={() => setQr(true)}>
          QR для скачивания приложения
        </button>
        {edit ? (
          <>
            <button
              className="btn"
              onClick={() => (setV({ ...db.company[0] }), setEdit(false))}
            >
              Отмена
            </button>
            <button
              className="btn primary"
              disabled={!String(v.name ?? "").trim()}
              onClick={async () => {
                try {
                  const saved = isServerMode()
                    ? await saveCompany({ id: "co", ...v })
                    : v;
                  Object.assign(db.company[0], saved);
                  setV({ ...db.company[0] });
                  setEdit(false);
                  toast("Сохранено");
                } catch (e) {
                  toast(errorText(e));
                }
              }}
            >
              Сохранить
            </button>
          </>
        ) : (
          <button className="btn primary" onClick={() => setEdit(true)}>
            Изменить данные
          </button>
        )}
      </PageHeader>
      <div className="card card-pad">
        {edit ? (
          <FieldGrid
            fields={fields}
            values={v}
            set={(k, val) => setV((s) => ({ ...s, [k]: val }))}
          />
        ) : (
          <div className="kv">
            {fields
              .filter((f) => f.type !== "title" && f.type !== "file")
              .map((f) => [
                <div key={f.key + "k"}>{f.label}</div>,
                <div key={f.key + "v"}>
                  {typeof v[f.key] === "boolean"
                    ? v[f.key]
                      ? "Да"
                      : "Нет"
                    : v[f.key] || "—"}
                </div>,
              ])}
          </div>
        )}
      </div>
      {qr && <AppQrModal onClose={() => setQr(false)} />}
    </div>
  );
}

// ---------- цены ----------
const PRICE_TABS = ["Продажа", "Оптовая", "Закуп"] as const;
type PriceTab = (typeof PRICE_TABS)[number];
const priceOf = (p: Row, t: PriceTab): number =>
  t === "Закуп"
    ? p.cost
    : t === "Оптовая"
      ? (p.wholesale ?? Math.round((p.price * 0.95) / 100) * 100)
      : p.price;
const setPriceOf = (p: Row, t: PriceTab, v: number) => {
  if (t === "Закуп") p.cost = v;
  else if (t === "Оптовая") p.wholesale = v;
  else p.price = v;
};
const tabOfType = (type: string): PriceTab =>
  /закуп/i.test(type) ? "Закуп" : /опт/i.test(type) ? "Оптовая" : "Продажа";
db.priceHistory = db.priceHistory ?? [
  {
    id: "ph1",
    date: "2026-12-07T19:44:00",
    type: "Продажа",
    count: db.products.length,
    by: "Администратор",
    how: "Прайс-лист",
  },
  {
    id: "ph2",
    date: "2026-11-01T09:00:00",
    type: "Закуп",
    count: db.products.length,
    by: "Администратор",
    how: "Прайс-лист",
  },
];

function PricesPage() {
  const toast = useToast();
  const qc = useQueryClient();
  const [tab, setTab] = useState("Продажа");
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [from, setFrom] = useState("2026-12-14T00:00");
  const [markup, setMarkup] = useState(false);
  const [importing, setImporting] = useState(false);
  const [, force] = useState(0);
  const pt = (PRICE_TABS as readonly string[]).includes(tab)
    ? (tab as PriceTab)
    : "Продажа";
  const rows = db.products.map((p) => {
    const price = priceOf(p, pt);
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      category: p.category,
      cost: p.cost,
      price,
      margin: p.cost ? Math.round(((price - p.cost) / p.cost) * 100) : 0,
    };
  });
  const log = (type: string, count: number, how: string) => {
    db.priceHistory.unshift({
      id: newId("ph"),
      date: new Date().toISOString(),
      type,
      count,
      by: "Администратор",
      how,
    });
    qc.invalidateQueries({ queryKey: ["products"] });
    force((x) => x + 1);
  };
  const changed = draft
    ? Object.entries(draft).filter(
        ([id, val]) =>
          val !== "" &&
          Number(val) !==
            priceOf(
              db.products.find((p) => p.id === id)!,
              pt,
            ),
      )
    : [];
  return (
    <div className="page">
      <PageHeader
        title="Цены"
        sub="Цены задаются прайс-листом на дату. История сохраняется."
      >
        <button
          className="btn"
          onClick={() =>
            downloadCsv(
              `Шаблон цен — ${pt}`,
              ["Код", "Товар", "Цена"],
              db.products.map((p) => [p.code, p.name, priceOf(p, pt)]),
            )
          }
        >
          Скачать шаблон
        </button>
        <button className="btn" onClick={() => setImporting(true)}>
          Импорт цен
        </button>
        <button className="btn" onClick={() => setMarkup(true)}>
          Установить наценку
        </button>
        <button
          className="btn primary"
          onClick={() => (setTab(pt), setDraft({}))}
          disabled={!!draft}
        >
          Установить цены
        </button>
      </PageHeader>
      <div className="card">
        <div style={{ padding: "0 12px" }}>
          <Tabs
            tabs={draft ? [pt] : ["Продажа", "Оптовая", "Закуп", "История"]}
            value={tab}
            onChange={setTab}
          />
        </div>
        {tab === "История" ? (
          <DataTable
            columns={[
              { key: "date", title: "Действует с", kind: "datetime" },
              { key: "type", title: "Тип цены" },
              { key: "count", title: "Товаров", kind: "number" },
              { key: "how", title: "Способ" },
              { key: "by", title: "Кто установил" },
            ]}
            rows={db.priceHistory}
          />
        ) : (
          <DataTable
            columns={[
              { key: "code", title: "Код" },
              { key: "name", title: "Товар" },
              { key: "category", title: "Категория" },
              { key: "cost", title: "Закупочная", kind: "money" },
              {
                key: "price",
                title: `Цена (${pt})`,
                kind: "money",
                render: (r) =>
                  draft ? (
                    <input
                      className="input"
                      style={{ height: 30, width: 120, textAlign: "right" }}
                      value={draft[r.id] ?? String(r.price)}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, [r.id]: e.target.value }))
                      }
                      type="number"
                      min={0}
                      aria-label={`Цена: ${r.name}`}
                    />
                  ) : (
                    money(r.price)
                  ),
              },
              { key: "margin", title: "Наценка", kind: "percent" },
            ]}
            rows={rows}
            pageSize={50}
          />
        )}
      </div>
      {draft && (
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <span className="small muted">Изменено цен: {changed.length}</span>
          <label className="field" style={{ width: 220 }}>
            Действует с
            <input
              className="input"
              type="datetime-local"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <button className="btn" onClick={() => setDraft(null)}>
            Отмена
          </button>
          <button
            className="btn primary"
            disabled={!changed.length}
            onClick={() => {
              changed.forEach(([id, val]) =>
                setPriceOf(
                  db.products.find((p) => p.id === id)!,
                  pt,
                  Number(val),
                ),
              );
              log(pt, changed.length, `Прайс-лист с ${from.replace("T", " ")}`);
              setDraft(null);
              toast(`Прайс-лист сохранён: ${changed.length} цен`);
            }}
          >
            Сохранить прайс-лист
          </button>
        </div>
      )}
      {markup && (
        <FormModal
          def={{
            title: "Установить наценку от закупочной цены",
            fields: [
              {
                key: "priceType",
                label: "Тип цены",
                type: "select",
                options: () =>
                  options("priceTypes").filter((x) => !/закуп/i.test(x)),
                required: true,
              },
              {
                key: "category",
                label: "Категории (пусто — все)",
                type: "multi",
                options: () => options("productCategories"),
              },
              {
                key: "percent",
                label: "Наценка, %",
                type: "number",
                required: true,
              },
              {
                key: "round",
                label: "Округлить до",
                type: "select",
                options: ["1", "100", "500", "1000"],
                default: "100",
              },
            ],
          }}
          onClose={() => setMarkup(false)}
          onSave={(v) => {
            const t = tabOfType(v.priceType);
            const r = Number(v.round) || 1;
            const cats: string[] = v.category ?? [];
            const target = db.products.filter(
              (p) => !cats.length || cats.includes(p.category),
            );
            target.forEach((p) =>
              setPriceOf(
                p,
                t,
                Math.round((p.cost * (1 + Number(v.percent) / 100)) / r) * r,
              ),
            );
            log(t, target.length, `Наценка ${v.percent}%`);
            setMarkup(false);
            setTab(t);
            toast(`Цены пересчитаны: ${target.length} товаров`);
          }}
        />
      )}
      {importing && (
        <ImportModal
          title={`Цены (${pt})`}
          onClose={() => setImporting(false)}
          spec={{
            server: "prices",
            headers: ["Код", "Цена"],
            apply: (row, dry) => {
              const p = db.products.find((x) => x.code === row["Код"]);
              if (!p) return `Товар с кодом «${row["Код"]}» не найден`;
              const v = toNumber(row["Цена"]);
              if (!(v >= 0)) return "Цена должна быть числом";
              if (!dry) setPriceOf(p, pt, v);
              return null;
            },
          }}
        />
      )}
    </div>
  );
}

// ---------- бонусы и скидки ----------
function BonusesPage() {
  const nav = useNavigate();
  const [tab, setTab] = useState("Бонусы");
  const [sub, setSub] = useState("Активные");
  const bonusCols: Column[] = [
    { key: "name", title: "Название" },
    { key: "kind", title: "Тип" },
    { key: "mode", title: "Режим" },
    { key: "condition", title: "Условие", kind: "number" },
    { key: "bonus", title: "Бонус", kind: "number" },
    { key: "from", title: "С", kind: "date" },
    { key: "to", title: "По", kind: "date" },
    { key: "budget", title: "Бюджет" },
    {
      key: "active",
      title: "Активность",
      render: (r) => <Badge>{r.active ? "Активный" : "Неактивный"}</Badge>,
    },
  ];
  const discCols: Column[] = [
    { key: "name", title: "Название" },
    { key: "kind", title: "Тип скидки" },
    { key: "percent", title: "Скидка", kind: "percent" },
    { key: "from", title: "С", kind: "date" },
    { key: "to", title: "По", kind: "date" },
    { key: "budget", title: "Бюджет" },
    { key: "used", title: "Использовано" },
    { key: "agents", title: "Агенты" },
    { key: "products", title: "Товары" },
  ];
  const isDisc = tab.includes("кидк");
  const base = isDisc
    ? db.discounts.filter((d) =>
        tab === "Авто-скидки" ? d.kind === "Авто" : d.kind === "Ручная",
      )
    : db.bonuses.filter((b) =>
        tab === "Ручные бонусы"
          ? b.mode === "Ручной"
          : tab === "Накопительный бонус"
            ? false
            : b.mode !== "Ручной",
      );
  const rows = base.filter((r) => (sub === "Активные" ? r.active : !r.active));
  return (
    <div className="page">
      <PageHeader title="Бонусы и скидки">
        <button
          className="btn primary"
          onClick={() => nav("/settings/bonuses/new")}
        >
          Создать бонус
        </button>
        <button
          className="btn"
          onClick={() => nav("/settings/bonuses/new?mode=manual")}
        >
          Создать ручной бонус
        </button>
        <button
          className="btn"
          onClick={() => nav("/settings/bonuses/new?kind=discount")}
        >
          Создать авто-скидку
        </button>
        <button
          className="btn"
          onClick={() => nav("/settings/bonuses/new?kind=manual-discount")}
        >
          Создать ручную скидку
        </button>
      </PageHeader>
      <div className="card">
        <div style={{ padding: "0 12px" }}>
          <Tabs
            tabs={[
              "Бонусы",
              "Ручные бонусы",
              "Авто-скидки",
              "Ручные скидки",
              "Накопительный бонус",
            ]}
            value={tab}
            onChange={setTab}
          />
        </div>
        <div className="toolbar">
          <div className="seg">
            {["Активные", "Неактивные"].map((s) => (
              <button
                key={s}
                className={s === sub ? "on" : ""}
                onClick={() => setSub(s)}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
        <DataTable
          columns={isDisc ? discCols : bonusCols}
          rows={rows}
          onRowClick={(r) =>
            nav(
              `/settings/bonuses/new?${isDisc ? "kind=discount&" : ""}id=${r.id}`,
            )
          }
        />
      </div>
    </div>
  );
}

const BONUS_KINDS = [
  "Бонус за количество",
  "Бонус за сумму заказа",
  "Бонус за объём",
  "MML товары (по мин. кол-ву)",
  "MML товары (по макс. кол-ву)",
  "MML товары (по общ. кол-ву)",
  "MML категория (по мин. кол-ву)",
  "MML категория (по макс. кол-ву)",
  "MML категория (по общ. кол-ву)",
  "Бонус за блок (целый)",
  "Бонус за блок (общий)",
];
function BonusCreatePage() {
  const nav = useNavigate();
  const toast = useToast();
  const params = new URLSearchParams(location.search);
  const isDisc = params.get("kind")?.includes("discount") ?? false;
  const manual =
    params.get("mode") === "manual" || params.get("kind") === "manual-discount";
  const existing = (isDisc ? db.discounts : db.bonuses).find(
    (x) => x.id === params.get("id"),
  );
  const [v, setV] = useState<Record<string, any>>(() =>
    existing
      ? {
          ...existing,
          from: String(existing.from).slice(0, 10),
          to: String(existing.to).slice(0, 10),
        }
      : { kind: BONUS_KINDS[0], forAll: true },
  );
  const [tiers, setTiers] = useState<Record<string, string>[]>(
    existing?.tiers ?? [{ min: "", max: "", per: "", bonus: "", maxBonus: "" }],
  );
  const [err, setErr] = useState("");
  const save = () => {
    const missing = fields.filter(
      (f) =>
        f.required &&
        (v[f.key] === undefined ||
          v[f.key] === "" ||
          (Array.isArray(v[f.key]) && !v[f.key].length)),
    );
    if (missing.length)
      return setErr(`Заполните: ${missing.map((f) => f.label).join(", ")}`);
    if (v.from > v.to) return setErr("Дата начала позже даты окончания");
    if (!isDisc && !tiers.some((t) => t.per && t.bonus))
      return setErr(
        "Добавьте хотя бы одно условие: «На какое кол-во» и «Кол-во бонуса»",
      );
    const rec = isDisc
      ? {
          ...v,
          kind: manual ? "Ручная" : "Авто",
          budget: v.budget ? money(v.budget) : "—",
          used: existing?.used ?? "0",
          agents: v.agents?.length ? v.agents.length : "Все",
          products: v.products?.length ? v.products.length : "Все",
          active: existing?.active ?? true,
        }
      : {
          ...v,
          mode: manual ? "Ручной" : (existing?.mode ?? "Авто"),
          condition: Number(tiers[0].per) || 0,
          bonus: Number(tiers[0].bonus) || 0,
          tiers,
          budget: v.budget ? money(v.budget) : "—",
          active: existing?.active ?? true,
        };
    if (existing) Object.assign(existing, rec);
    else
      (isDisc ? db.discounts : db.bonuses).unshift({
        id: newId(isDisc ? "ds" : "bn"),
        ...rec,
      });
    toast("Сохранено");
    nav("/settings/bonuses");
  };
  const set = (k: string, val: any) => setV((s) => ({ ...s, [k]: val }));
  const common: FieldDef[] = [
    { key: "name", label: "Название", required: true },
    { key: "from", label: "Действует с", type: "date", required: true },
    { key: "to", label: "Действует по", type: "date", required: true },
    {
      key: "clientCategories",
      label: "Категории клиентов",
      type: "multi",
      options: () => options("clientCategories"),
    },
    {
      key: "clientTypes",
      label: "Типы клиентов",
      type: "multi",
      options: () => options("clientTypes"),
    },
    {
      key: "channels",
      label: "Каналы сбыта",
      type: "multi",
      options: () => options("channels"),
    },
    {
      key: "agents",
      label: "Агенты",
      type: "multi",
      options: () => options("agents"),
    },
    {
      key: "territories",
      label: "Территории",
      type: "multi",
      options: () => options("territories"),
    },
    {
      key: "priceTypes",
      label: "Типы цен",
      type: "multi",
      options: () => options("priceTypes"),
    },
    {
      key: "paymentMethods",
      label: "Способы оплаты",
      type: "multi",
      options: () => options("paymentMethods"),
    },
  ];
  const fields: FieldDef[] = isDisc
    ? [
        ...common,
        { key: "percent", label: "Скидка, %", type: "number", required: true },
        { key: "budget", label: "Бюджет, сум", type: "money" },
        {
          key: "products",
          label: "Товары",
          type: "multi",
          options: () => options("products"),
          span: 2,
        },
      ]
    : [
        {
          key: "kind",
          label: "Тип бонуса",
          type: "select",
          options: BONUS_KINDS,
          required: true,
        },
        ...common,
        { key: "inBlocks", label: "Считать в блоках", type: "checkbox" },
        {
          key: "oncePerClient",
          label: "Только один раз для каждого клиента",
          type: "checkbox",
        },
        { key: "onePlusOne", label: "1+1 в подарок", type: "checkbox" },
        { key: "asSum", label: "Бонус суммой", type: "checkbox" },
        {
          key: "forAll",
          label: "Для всех клиентов (иначе — для избранных)",
          type: "checkbox",
        },
        { key: "budget", label: "Бюджет", type: "money" },
        { key: "t1", label: "Товары", type: "title" },
        {
          key: "products",
          label: "Товары, на которые действует бонус",
          type: "multi",
          options: () => options("products"),
          span: 2,
        },
        {
          key: "gifts",
          label: "Бонусные товары",
          type: "multi",
          options: () => options("products"),
          span: 2,
          required: true,
        },
      ];
  return (
    <div className="page">
      <PageHeader
        title={`${existing ? "Редактирование" : "Создание"} ${isDisc ? (manual ? "ручной скидки" : "скидки") : manual ? "ручного бонуса" : "бонуса"}`}
      >
        <button className="btn" onClick={() => nav("/settings/bonuses")}>
          Вернуться
        </button>
        {existing && (
          <button
            className="btn"
            onClick={() => {
              existing.active = !existing.active;
              toast(existing.active ? "Активировано" : "Деактивировано");
              nav("/settings/bonuses");
            }}
          >
            {existing.active ? "Деактивировать" : "Активировать"}
          </button>
        )}
        <button className="btn primary" onClick={save}>
          Сохранить
        </button>
      </PageHeader>
      {err && <div className="alert warn">{err}</div>}
      <div className="card card-pad">
        <FieldGrid fields={fields} values={v} set={set} />
      </div>
      {!isDisc && (
        <div className="card">
          <div className="card-head">
            <h2>Условия (ступени)</h2>
            <button
              className="btn sm"
              onClick={() =>
                setTiers((t) => [
                  ...t,
                  { min: "", max: "", per: "", bonus: "", maxBonus: "" },
                ])
              }
            >
              + Добавить условие
            </button>
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Мин. кол-во закупа</th>
                  <th>Макс. кол-во закупа</th>
                  <th>На какое кол-во *</th>
                  <th>Кол-во бонуса *</th>
                  <th>Макс. бонуса</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {tiers.map((t, i) => (
                  <tr key={i}>
                    {(["min", "max", "per", "bonus", "maxBonus"] as const).map(
                      (k) => (
                        <td key={k}>
                          <input
                            className="input"
                            type="number"
                            value={t[k]}
                            aria-label={k}
                            onChange={(e) =>
                              setTiers((s) =>
                                s.map((x, j) =>
                                  j === i ? { ...x, [k]: e.target.value } : x,
                                ),
                              )
                            }
                          />
                        </td>
                      ),
                    )}
                    <td>
                      <button
                        className="btn sm ghost"
                        onClick={() =>
                          setTiers((s) => s.filter((_, j) => j !== i))
                        }
                        aria-label="Удалить условие"
                      >
                        ×
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- закрытие периодов ----------
function ClosingSwitch() {
  return isServerMode() ? <ServerClosingPage /> : <ClosingPage />;
}

const CLOSING: Record<string, { date: string; roles: string }> = {};
function ClosingPage() {
  const toast = useToast();
  const areas = [
    "Все нижеуказанные",
    "Продажа — заказ, обмен, возврат",
    "Касса — оплаты и расходы",
    "Склад — поступление",
    "Склад — перемещение",
    "Склад — корректировка",
    "Склад — списание",
    "Склад — возврат поставщику",
  ];
  const [v, setV] = useState<Record<string, { date: string; roles: string }>>(
    () =>
      Object.fromEntries(
        areas.map((a) => [a, CLOSING[a] ?? { date: "", roles: "Все роли" }]),
      ),
  );
  const set = (a: string, patch: Partial<{ date: string; roles: string }>) =>
    setV((s) => {
      const next = { ...s, [a]: { ...s[a], ...patch } };
      if (a === areas[0] && patch.date !== undefined)
        areas
          .slice(1)
          .forEach((x) => (next[x] = { ...next[x], date: patch.date! }));
      return next;
    });
  return (
    <div className="page">
      <PageHeader
        title="Закрытие периодов"
        sub="Документы с датой до закрытия нельзя создавать, менять и удалять (для выбранных ролей)."
      />
      <div className="card">
        <table className="tbl">
          <thead>
            <tr>
              <th>Раздел</th>
              <th>Закрыто по (включительно)</th>
              <th>Для ролей</th>
            </tr>
          </thead>
          <tbody>
            {areas.map((a) => (
              <tr key={a}>
                <td style={{ fontWeight: a.startsWith("Все") ? 700 : 400 }}>
                  {a}
                </td>
                <td>
                  <input
                    className="input"
                    type="date"
                    style={{ maxWidth: 200 }}
                    value={v[a].date}
                    onChange={(e) => set(a, { date: e.target.value })}
                    aria-label={`Дата закрытия: ${a}`}
                  />
                </td>
                <td>
                  <select
                    className="select"
                    style={{ maxWidth: 240 }}
                    value={v[a].roles}
                    onChange={(e) => set(a, { roles: e.target.value })}
                    aria-label={`Роли: ${a}`}
                  >
                    <option>Все роли</option>
                    <option>Все, кроме администратора</option>
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button
          className="btn primary"
          onClick={() => {
            Object.assign(CLOSING, v);
            toast("Закрытие периодов сохранено");
          }}
        >
          Сохранить
        </button>
      </div>
    </div>
  );
}

function IntegrationsPage() {
  const [open, setOpen] = useState<string | null>(null);
  const server = isServerMode();
  const all = [
    {
      name: "Telegram-бот",
      desc: "Уведомления сотрудникам, акт сверки и подтверждение оплат для клиентов",
      status: "Не подключено",
    },
    {
      name: "Экспорт в 1С",
      desc: "Выгрузка заказов, оплат и справочников в 1С (позже, по запросу)",
      status: "Не подключено",
    },
    {
      name: "REST API",
      desc: "Ключи доступа для внешних систем",
      status: "Не подключено",
    },
  ];
  const items = server ? all.filter((i) => i.name !== "Telegram-бот") : all;
  return (
    <div className="page">
      <PageHeader title="Интеграции" />
      {server && <ServerTelegramPanel />}
      <div className="grid-2">
        {items.map((i) => (
          <div
            key={i.name}
            className="card card-pad"
            style={{ display: "flex", flexDirection: "column", gap: 10 }}
          >
            <div className="row" style={{ justifyContent: "space-between" }}>
              <strong>{i.name}</strong>
              <Badge color="gray">{i.status}</Badge>
            </div>
            <div className="muted small">{i.desc}</div>
            <button
              className="btn"
              style={{ alignSelf: "flex-start" }}
              onClick={() => setOpen(i.name)}
            >
              Настроить
            </button>
          </div>
        ))}
      </div>
      {open && (
        <Modal
          title={open}
          onClose={() => setOpen(null)}
          footer={
            <button className="btn primary" onClick={() => setOpen(null)}>
              Готово
            </button>
          }
        >
          <div className="alert info">
            Подключение настраивается после запуска сервера. Секретные ключи
            хранятся только на сервере.
          </div>
        </Modal>
      )}
    </div>
  );
}

function BackupPage() {
  const toast = useToast();
  const [, force] = useState(0);
  const rows = db.backups;
  const create = () => {
    const at = new Date().toISOString();
    const id = newId("bk");
    rows.unshift({
      id,
      date: at,
      size: "—",
      kind: "Ручная",
      status: "В очереди",
      by: "Администратор",
    });
    force((x) => x + 1);
    toast("Создание копии поставлено в очередь");
    setTimeout(() => {
      const r = rows.find((x) => x.id === id);
      if (r)
        Object.assign(r, {
          status: "Готово",
          size: `${(40 + rows.length * 1.7).toFixed(1)} МБ`,
        });
      force((x) => x + 1);
    }, 1500);
  };
  const last = rows.find((r) => r.status === "Готово");
  return (
    <div className="page">
      <PageHeader title="Резервное копирование">
        <button className="btn primary" onClick={create}>
          Создать копию сейчас
        </button>
      </PageHeader>
      <div className="grid-kpi">
        <Kpi
          label="Автоматическая копия"
          value="Ежедневно 03:00"
          sub="хранится 30 дней"
        />
        <Kpi
          label="Последняя копия"
          value={last ? new Date(last.date).toLocaleString("ru-RU") : "—"}
          sub={last ? last.size : "ещё не создавалась"}
        />
      </div>
      <div className="card">
        <DataTable
          columns={[
            { key: "date", title: "Дата", kind: "datetime" },
            { key: "size", title: "Размер" },
            { key: "kind", title: "Тип" },
            { key: "by", title: "Кто создал" },
            { key: "status", title: "Статус", kind: "status" },
          ]}
          rows={rows}
        />
        {rows.length > 0 && (
          <div className="small muted" style={{ padding: 12 }}>
            Скачивание и восстановление копии доступны на сервере (только
            администратору).
          </div>
        )}
      </div>
    </div>
  );
}

function TempPasswordModal({
  items,
  onClose,
}: {
  items: { login: string; password: string }[];
  onClose: () => void;
}) {
  const toast = useToast();
  const text = items.map((i) => `${i.login}: ${i.password}`).join("\n");
  return (
    <Modal
      title={items.length > 1 ? "Временные пароли" : "Временный пароль"}
      onClose={onClose}
      footer={
        <>
          <button
            className="btn"
            onClick={() =>
              navigator.clipboard
                ?.writeText(text)
                .then(() => toast("Скопировано"))
            }
          >
            Скопировать
          </button>
          <button className="btn primary" onClick={onClose}>
            Готово
          </button>
        </>
      }
    >
      <div className="alert warn">
        Пароль показывается один раз. Передайте его сотруднику лично — при
        первом входе система попросит придумать свой.
      </div>
      <table className="tbl">
        <tbody>
          {items.map((i) => (
            <tr key={i.login}>
              <td>{i.login}</td>
              <td>
                <code style={{ fontSize: 16 }}>{i.password}</code>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

const usersDef: ListDef = {
  title: "Пользователи",
  collection: "users",
  columns: [
    { key: "login", title: "Логин" },
    { key: "name", title: "Ф.И.О." },
    {
      key: "role",
      title: "Роль",
      render: (r) => <Badge color="blue">{r.role}</Badge>,
    },
    { key: "phone", title: "Телефон" },
    { key: "email", title: "Email" },
    { key: "active", title: "Активный", kind: "bool" },
    {
      key: "lastLogin",
      title: "Последний вход",
      kind: "datetime",
      hidden: true,
    },
    {
      key: "mustChange",
      title: "Временный пароль",
      kind: "bool",
      hidden: true,
    },
  ],
  filters: [{ key: "role", label: "Роль", options: ROLES }],
  afterCreate: (row) => {
    if (row.tempPassword)
      openModal((close) => (
        <TempPasswordModal
          items={[{ login: row.login, password: row.tempPassword }]}
          onClose={close}
        />
      ));
  },
  bulk: [
    {
      label: "Сбросить пароль",
      confirm:
        "Сбросить пароль выбранным пользователям? Будут выданы временные пароли, все их сеансы завершатся.",
      onRun: async (ids, rows) => {
        if (!isServerMode()) return;
        const items: { login: string; password: string }[] = [];
        for (const id of ids)
          items.push({
            login: rows.find((r) => r.id === id)?.login ?? id,
            password: await resetUserPassword(id),
          });
        openModal((close) => (
          <TempPasswordModal items={items} onClose={close} />
        ));
      },
    },
    {
      label: "Деактивировать",
      patch: { active: false },
      confirm:
        "Деактивировать выбранных пользователей? Они сразу потеряют доступ.",
    },
    { label: "Активировать", patch: { active: true } },
  ],
  create: {
    title: "Пользователь",
    fields: [
      { key: "name", label: "Ф.И.О.", required: true },
      { key: "login", label: "Логин", required: true },
      {
        key: "password",
        label: "Пароль (пусто — выдать временный)",
        type: "password",
        placeholder: "не короче 8 символов, буквы и цифры",
      },
      {
        key: "role",
        label: "Роль",
        type: "select",
        options: ROLES,
        required: true,
      },
      { key: "phone", label: "Телефон", type: "phone" },
      { key: "email", label: "Email" },
      { key: "active", label: "Активный", type: "checkbox", default: true },
    ],
  },
  createLabel: "Добавить пользователя",
  editable: true,
  activeToggle: true,
};

export const settingsPages: Record<string, () => ReactNode> = {
  "/settings/company": S(<CompanyPage />),
  "/settings/payment-methods": S(
    <ListPage
      def={dict(
        "Способы оплаты",
        "paymentMethods",
        [{ key: "title", title: "Отображение" }],
        [
          { key: "title", label: "Отображение" },
          {
            key: "kind",
            label: "Вид",
            type: "select",
            options: ["cash", "transfer", "deferred"],
          },
        ],
        "Валюта одна — сум",
      )}
    />,
  ),
  "/settings/units": S(<ListPage def={dict("Единицы измерения", "units")} />),
  "/settings/territories": S(
    <ListPage
      def={dict(
        "Территории",
        "territories",
        [{ key: "parent", title: "Родитель" }],
        [
          {
            key: "parent",
            label: "Родительская территория",
            type: "select",
            options: () => options("territories"),
          },
        ],
      )}
    />,
  ),
  "/settings/client-categories": S(
    <ListPage def={dict("Категории клиентов", "clientCategories")} />,
  ),
  "/settings/client-types": S(
    <ListPage def={dict("Типы клиентов", "clientTypes")} />,
  ),
  "/settings/product-categories": S(
    <ListPage
      def={dict(
        "Категории товаров",
        "productCategories",
        [{ key: "parent", title: "Родительская категория" }],
        [
          {
            key: "parent",
            label: "Родительская категория",
            type: "select",
            options: () => options("productCategories"),
          },
        ],
      )}
    />,
  ),
  "/settings/products": S(<ListPage def={productsDef} />),
  "/settings/price-types": S(
    <ListPage
      def={dict(
        "Типы цен",
        "priceTypes",
        [
          { key: "kind", title: "Тип" },
          { key: "description", title: "Описание" },
        ],
        [
          {
            key: "kind",
            label: "Тип",
            type: "select",
            options: ["Закуп", "Продажа"],
            required: true,
          },
          {
            key: "manual",
            label: "Ручная цена (агент вводит сам)",
            type: "checkbox",
          },
          {
            key: "description",
            label: "Описание",
            type: "textarea",
            span: "all",
          },
        ],
      )}
    />,
  ),
  "/settings/prices": S(<PricesPage />),
  "/settings/reject-reasons": S(
    <ListPage def={dict("Причины отказа", "rejectReasons")} />,
  ),
  "/settings/return-reasons": S(
    <ListPage def={dict("Причины возврата/обмена", "returnReasons")} />,
  ),
  "/settings/photo-categories": S(
    <ListPage
      def={dict(
        "Категории фотоотчёта",
        "photoCategories",
        [],
        [{ key: "required", label: "Обязательная в визите", type: "checkbox" }],
      )}
    />,
  ),
  "/settings/inventory-types": S(
    <ListPage def={dict("Типы оборудования", "inventoryTypes")} />,
  ),
  "/settings/bonuses": S(<BonusesPage />),
  "/settings/bonuses/new": S(<BonusCreatePage />),
  "/settings/rlp": S(
    <ListPage
      def={{
        title: "RLP-бонусы",
        sub: "Программа лояльности торговых точек — будет реализована на поздних этапах",
        rows: () => [],
        columns: [
          { key: "name", title: "Программа" },
          { key: "from", title: "С", kind: "date" },
          { key: "to", title: "По", kind: "date" },
          { key: "clients", title: "Участников", kind: "number" },
        ],
      }}
    />,
  ),
  "/settings/users": S(<ListPage def={usersDef} />),
  "/settings/partners": S(
    <ListPage
      def={dict(
        "Партнёры",
        "partners",
        [],
        [
          { key: "login", label: "Логин" },
          {
            key: "brands",
            label: "Видит бренды",
            type: "multi",
            options: () => options("brands"),
          },
        ],
      )}
    />,
  ),
  "/settings/order-comments": S(
    <ListPage def={dict("Примечания к заказу", "orderComments")} />,
  ),
  "/settings/closing": S(<ClosingSwitch />),
  "/settings/task-types": S(<ListPage def={dict("Типы задач", "taskTypes")} />),
  "/settings/directions": S(
    <ListPage
      def={dict(
        "Направления торговли",
        "tradeDirections",
        [],
        [],
        "У каждого направления свой основной склад",
      )}
    />,
  ),
  "/settings/channels": S(<ListPage def={dict("Каналы сбыта", "channels")} />),
  "/settings/box-types": S(<ListPage def={dict("Типы коробок", "boxTypes")} />),
  "/settings/knowledge-categories": S(
    <ListPage def={dict("Категории базы знаний", "knowledgeCategories")} />,
  ),
  "/settings/knowledge": S(
    <ListPage
      def={dict(
        "База знаний",
        "knowledgePosts",
        [
          { key: "category", title: "Категория" },
          { key: "author", title: "Автор" },
        ],
        [
          {
            key: "category",
            label: "Категория",
            type: "select",
            options: () => options("knowledgeCategories"),
          },
          { key: "body", label: "Текст статьи", type: "textarea", span: "all" },
          { key: "file", label: "Вложение", type: "file" },
        ],
      )}
    />,
  ),
  "/settings/integrations": S(<IntegrationsPage />),
  "/settings/printers": S(
    <ListPage
      def={dict(
        "Принтеры",
        "printers",
        [],
        [
          {
            key: "width",
            label: "Ширина ленты",
            type: "select",
            options: ["58 мм", "80 мм", "A4"],
          },
        ],
      )}
    />,
  ),
  "/settings/tara": S(
    <ListPage
      def={dict(
        "Тара",
        "tara",
        [],
        [{ key: "price", label: "Залоговая стоимость", type: "money" }],
      )}
    />,
  ),
  "/settings/inventory-groups": S(
    <ListPage def={dict("Группы оборудования", "inventoryGroups")} />,
  ),
  "/settings/tags": S(
    <ListPage
      def={dict(
        "Теги",
        "tags",
        [
          { key: "scope", title: "Для" },
          {
            key: "color",
            title: "Цвет",
            render: (r) => (
              <span
                className="dot"
                style={{ background: r.color, width: 14, height: 14 }}
              />
            ),
          },
        ],
        [
          {
            key: "scope",
            label: "Для",
            type: "select",
            options: ["Клиент", "Заказ"],
          },
          { key: "color", label: "Цвет", type: "color" },
        ],
      )}
    />,
  ),
  "/settings/applications": () =>
    isServerMode() ? (
      <SettingsLayout>
        <MobileDevicesPage />
      </SettingsLayout>
    ) : (
      <SettingsLayout>
        <ListPage
          def={dict(
            "Мобильные приложения",
            "applications",
            [
              { key: "version", title: "Версия" },
              { key: "url", title: "Ссылка" },
            ],
            [
              { key: "version", label: "Версия" },
              { key: "url", label: "Ссылка на скачивание" },
              {
                key: "forceUpdate",
                label: "Обязательное обновление",
                type: "checkbox",
              },
            ],
          )}
        />
      </SettingsLayout>
    ),
  "/settings/backup": S(<BackupPage />),
};

/** Телефоны агентов: версия приложения, последняя синхронизация, неотправленные документы. */
function MobileDevicesPage() {
  const [cfg, setCfg] = useState(false);
  const q = useQuery({
    queryKey: ["mobile-devices"],
    queryFn: mobileApi.devices,
  });
  const rows = (q.data ?? []).map((d) => ({
    id: d.user_id,
    ...d,
    last: d.last_sync_at,
  }));
  return (
    <div className="page">
      <PageHeader
        title="Мобильные приложения"
        sub="Устройства агентов по последней синхронизации"
      >
        <button className="btn primary" onClick={() => setCfg(true)}>
          Настройки приложения
        </button>
      </PageHeader>
      {q.error && <div className="alert warn">{errorText(q.error)}</div>}
      <div className="card">
        <DataTable
          columns={[
            { key: "name", title: "Агент" },
            { key: "device", title: "Устройство" },
            { key: "app_version", title: "Версия" },
            { key: "last", title: "Последняя синхронизация", kind: "datetime" },
            { key: "pending", title: "Не отправлено", kind: "number" },
          ]}
          rows={rows}
        />
      </div>
      {cfg && <ServerAppConfigModal onClose={() => setCfg(false)} />}
    </div>
  );
}
