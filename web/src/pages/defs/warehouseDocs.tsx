import { useMemo, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  Check,
  Download,
  History,
  Pencil,
  Printer,
  Trash2,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { FieldDef, Row } from "@/components/types";
import { DocumentEditor, type DocLine } from "@/components/DocumentEditor";
import { DataTable } from "@/components/DataTable";
import { Badge, Modal, useToast } from "@/components/ui";
import { db, newId } from "@/mocks/db";
import { options } from "@/api/client";
import { dateTime, downloadCsv, money } from "@/format";
import { openPrint } from "@/lib/print";
import { isServerMode } from "@/api/auth";
import { errorText } from "@/api/http";
import { DOC_COLL, stockDocsApi } from "@/api/stockDocs";

export type DocKind =
  "purchase" | "transfer" | "adjustment" | "writeoff" | "supplierReturn";

type DocCfg = {
  name: string; // «Приход», «Перемещение»…
  newTitle: string;
  base: string; // /warehouse/purchases
  coll: string;
  prefix: string;
  fields: FieldDef[];
  labels: string[];
  expiry: boolean;
  head: [string, (d: Row) => ReactNode][];
};

const statusOf = (label: string) =>
  label.includes("черновик")
    ? "Черновик"
    : label.includes("подтвержд")
      ? "На подтверждении"
      : "Подтверждён";

export const DOC_CFG: Record<DocKind, DocCfg> = {
  purchase: {
    name: "Приход",
    newTitle: "Новое поступление",
    base: "/warehouse/purchases",
    coll: "purchases",
    prefix: "PU",
    fields: [
      {
        key: "date",
        label: "Дата поступления",
        type: "datetime",
        required: true,
      },
      {
        key: "supplier",
        label: "Поставщик",
        type: "select",
        options: () => options("suppliers"),
        required: true,
      },
      {
        key: "warehouse",
        label: "Склад",
        type: "select",
        options: () => options("warehouses"),
        required: true,
      },
      {
        key: "priceType",
        label: "Тип цены (закуп)",
        type: "select",
        options: () => options("priceTypes"),
        default: "Закупочная",
      },
      {
        key: "salePriceType",
        label: "Тип цены (продажа) — для автонаценки",
        type: "select",
        options: () => options("priceTypes"),
      },
      {
        key: "extraCost",
        label: "Доп. расход (доставка и т.п.)",
        type: "money",
      },
    ],
    labels: ["Сохранить черновик", "Отправить на подтверждение"],
    expiry: true,
    head: [
      ["Дата прихода", (d) => dateTime(d.date)],
      ["Поставщик", (d) => d.supplier],
      ["Склад", (d) => d.warehouse],
      ["Тип цены", (d) => d.priceType ?? "Закупочная"],
      ["Доп. расход", (d) => (d.extraCost ? money(d.extraCost) : "—")],
    ],
  },
  transfer: {
    name: "Перемещение",
    newTitle: "Новое перемещение",
    base: "/warehouse/transfers",
    coll: "transfers",
    prefix: "TF",
    fields: [
      { key: "date", label: "Дата", type: "datetime", required: true },
      {
        key: "from",
        label: "Со склада",
        type: "select",
        options: () => options("warehouses"),
        required: true,
      },
      {
        key: "to",
        label: "На склад",
        type: "select",
        options: () => options("warehouses"),
        required: true,
      },
      {
        key: "kind",
        label: "Тип перемещения",
        type: "select",
        options: ["Обычное", "Загрузка машины", "Выгрузка машины"],
        default: "Обычное",
      },
    ],
    labels: ["Сохранить черновик", "Провести"],
    expiry: false,
    head: [
      ["Дата перемещения", (d) => dateTime(d.date)],
      ["Со склада", (d) => d.from],
      ["На склад", (d) => d.to],
      ["Тип перемещения", (d) => d.kind],
    ],
  },
  adjustment: {
    name: "Корректировка",
    newTitle: "Новая корректировка (инвентаризация)",
    base: "/warehouse/adjustments",
    coll: "adjustments",
    prefix: "ADJ",
    fields: [
      { key: "date", label: "Дата", type: "datetime", required: true },
      {
        key: "warehouse",
        label: "Склад",
        type: "select",
        options: () => options("warehouses"),
        required: true,
      },
      { key: "comment", label: "Основание", default: "Инвентаризация" },
    ],
    labels: ["Провести"],
    expiry: false,
    head: [
      ["Дата", (d) => dateTime(d.date)],
      ["Склад", (d) => d.warehouse],
    ],
  },
  writeoff: {
    name: "Списание",
    newTitle: "Новое списание",
    base: "/warehouse/writeoffs",
    coll: "writeoffs",
    prefix: "WO",
    fields: [
      { key: "date", label: "Дата списания", type: "datetime", required: true },
      {
        key: "warehouse",
        label: "Склад",
        type: "select",
        options: () => options("warehouses"),
        required: true,
      },
      {
        key: "priceType",
        label: "Оценка по типу цены",
        type: "select",
        options: () => options("priceTypes"),
        default: "Закупочная",
      },
      {
        key: "comment",
        label: "Причина",
        type: "select",
        options: () => options("returnReasons"),
      },
    ],
    labels: ["Провести"],
    expiry: false,
    head: [
      ["Дата списания", (d) => dateTime(d.date)],
      ["Склад", (d) => d.warehouse],
      ["Оценка", (d) => d.priceType ?? "Закупочная"],
    ],
  },
  supplierReturn: {
    name: "Возврат поставщику",
    newTitle: "Возврат поставщику",
    base: "/warehouse/supplier-returns",
    coll: "supplierReturns",
    prefix: "SR",
    fields: [
      { key: "date", label: "Дата", type: "datetime", required: true },
      {
        key: "supplier",
        label: "Поставщик",
        type: "select",
        options: () => options("suppliers"),
        required: true,
      },
      {
        key: "warehouse",
        label: "Склад",
        type: "select",
        options: () => options("warehouses"),
        required: true,
      },
    ],
    labels: ["Провести"],
    expiry: false,
    head: [
      ["Дата", (d) => dateTime(d.date)],
      ["Поставщик", (d) => d.supplier],
      ["Склад", (d) => d.warehouse],
    ],
  },
};

const docLines = (id: string) => db.docLines.filter((l) => l.docId === id);
const snapshot = (d: Row) => ({
  at: d.updatedAt ?? d.createdAt ?? d.date,
  by: d.updatedBy ?? d.createdBy ?? "Администратор",
  head: { ...d, history: undefined },
  lines: docLines(d.id).map((l) => ({ ...l })),
});

/** Документ и строки: с сервера или из демо-данных. */
function useDoc(kind: DocKind, id?: string) {
  const server = isServerMode();
  const q = useQuery({
    queryKey: [DOC_COLL[kind], "doc", id],
    queryFn: () => stockDocsApi.get(id!),
    enabled: server && !!id,
  });
  if (!id) return { loading: false, doc: undefined, lines: [] as Row[] };
  if (server)
    return {
      loading: q.isLoading,
      error: q.error,
      doc: q.data?.doc,
      lines: q.data?.lines ?? [],
    };
  const doc = db[DOC_CFG[kind].coll].find((d) => d.id === id);
  return { loading: false, doc, lines: doc ? docLines(doc.id) : [] };
}

// ---------- создание / редактирование ----------
export function DocPage({ kind, editId }: { kind: DocKind; editId?: string }) {
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const cfg = DOC_CFG[kind];
  const server = isServerMode();
  const loaded = useDoc(kind, editId);
  const doc = loaded.doc;
  if (loaded.loading) return <div className="empty">Загрузка…</div>;
  if (editId && !doc)
    return (
      <div className="empty">
        {loaded.error ? errorText(loaded.error) : "Документ не найден"}
      </div>
    );
  if (doc && server && !["Черновик", "На подтверждении"].includes(doc.status))
    return <div className="empty">Проведённый документ не редактируется</div>;
  const initialLines: DocLine[] | undefined = doc
    ? loaded.lines.map((l) => {
        const p = db.products.find((x) => x.id === l.productId) ?? {
          id: l.productId,
          name: l.product,
          category: l.category,
          inBlock: 1,
        };
        const blocks = Math.trunc(l.qty / p.inBlock);
        return {
          productId: p.id,
          name: p.name,
          category: p.category,
          price: l.price,
          blocks,
          qty: l.qty - blocks * p.inBlock,
          inBlock: p.inBlock,
          discount: 0,
          stock:
            db.stock.find(
              (s) =>
                s.productId === p.id &&
                (!doc.warehouse ||
                  s.warehouse === doc.warehouse ||
                  s.warehouse === doc.from),
            )?.available ?? 0,
          expires: String(l.expiresAt ?? "").slice(0, 10),
        };
      })
    : undefined;
  return (
    <DocumentEditor
      title={doc ? `${cfg.name} ${doc.code}: изменить` : cfg.newTitle}
      back={doc ? `${cfg.base}/${doc.id}` : cfg.base}
      priceOf={(p) => p.cost}
      showStock={kind !== "purchase"}
      headerFields={cfg.fields}
      initial={
        doc
          ? { ...doc, date: String(doc.date).slice(0, 16) }
          : {
              date: new Date().toISOString().slice(0, 16),
              ...Object.fromEntries(
                cfg.fields
                  .filter((f) => f.default !== undefined)
                  .map((f) => [f.key, f.default]),
              ),
            }
      }
      initialLines={initialLines}
      submitLabels={doc ? ["Сохранить изменения"] : cfg.labels}
      extraLineCols={
        cfg.expiry
          ? [
              {
                title: "Срок годности",
                render: (l, _i, set) => (
                  <input
                    className="input"
                    type="date"
                    style={{ height: 32, width: 150 }}
                    value={l.expires ?? ""}
                    onChange={(e) => set({ expires: e.target.value })}
                    aria-label="Срок годности"
                  />
                ),
              },
            ]
          : undefined
      }
      onSubmit={async (label, { values, lines, total }) => {
        if (server) {
          try {
            const saved = await stockDocsApi.save(
              kind,
              values,
              lines,
              label,
              doc?.id,
            );
            qc.invalidateQueries({ queryKey: [cfg.coll] });
            toast(
              saved.status === "Подтверждён"
                ? "Документ проведён, остатки обновлены"
                : doc
                  ? "Изменения сохранены"
                  : "Документ сохранён",
            );
            nav(`${cfg.base}/${saved.id}`);
          } catch (e) {
            toast(errorText(e));
          }
          return;
        }
        const coll = db[cfg.coll];
        const now = new Date().toISOString();
        const head = {
          ...values,
          qty: lines.reduce((s, l) => s + l.blocks * l.inBlock + l.qty, 0),
          blocks: lines.reduce((s, l) => s + l.blocks, 0),
          sum: total,
        };
        let id: string;
        if (doc) {
          doc.history = [...(doc.history ?? []), snapshot(doc)];
          Object.assign(doc, head, {
            updatedAt: now,
            updatedBy: "Администратор",
          });
          id = doc.id;
          db.docLines = db.docLines.filter((l) => l.docId !== id);
        } else {
          id = newId(cfg.prefix);
          coll.unshift({
            id,
            code: `${cfg.prefix}-${String(coll.length + 1).padStart(5, "0")}`,
            ...head,
            createdAt: now,
            createdBy: "Администратор",
            status: statusOf(label),
            history: [],
          });
        }
        lines.forEach((l) => {
          const qty = l.blocks * l.inBlock + l.qty;
          db.docLines.push({
            id: newId("dl"),
            docId: id,
            productId: l.productId,
            product: l.name,
            category: l.category,
            price: l.price,
            blocks: l.blocks,
            qty,
            sum: l.price * qty,
            expiresAt: l.expires ?? "",
          });
        });
        qc.invalidateQueries({ queryKey: [cfg.coll] });
        toast(doc ? "Изменения сохранены" : "Документ сохранён");
        nav(`${cfg.base}/${id}`);
      }}
    />
  );
}

// ---------- просмотр (как «Просмотр прихода» в SD) ----------
export function DocViewPage({ kind }: { kind: DocKind }) {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const cfg = DOC_CFG[kind];
  const [, force] = useState(0);
  const [cat, setCat] = useState("Все товары");
  const [confirm, setConfirm] = useState<
    "delete" | "approve" | "cancel" | null
  >(null);
  const server = isServerMode();
  const loaded = useDoc(kind, id);
  const doc = loaded.doc;
  const lines = useMemo(() => loaded.lines, [loaded.lines, doc?.updatedAt]);
  if (loaded.loading) return <div className="empty">Загрузка…</div>;
  if (!doc)
    return (
      <div className="empty">
        {loaded.error ? errorText(loaded.error) : "Документ не найден"}
      </div>
    );
  const cats = [...new Set(lines.map((l) => l.category))];
  const byCat = cats.map((c) => {
    const ls = lines.filter((l) => l.category === c);
    return {
      id: c,
      category: c,
      qty: ls.reduce((s, l) => s + l.qty, 0),
      blocks: ls.reduce((s, l) => s + l.blocks, 0),
      sum: ls.reduce((s, l) => s + l.sum, 0),
    };
  });
  const shown =
    cat === "Все товары" ? lines : lines.filter((l) => l.category === cat);
  const editable =
    doc.status === "Черновик" || doc.status === "На подтверждении";
  const exportXls = () =>
    downloadCsv(
      `${cfg.name} ${doc.code}`,
      [
        "№",
        "Товар",
        "Категория",
        "Цена",
        "Блоки",
        "Штуки",
        "Сумма",
        ...(cfg.expiry ? ["Годен до"] : []),
      ],
      lines.map((l, i) => [
        i + 1,
        l.product,
        l.category,
        l.price,
        l.blocks,
        l.qty,
        l.sum,
        ...(cfg.expiry ? [String(l.expiresAt).slice(0, 10)] : []),
      ]),
    );
  const done = (msg: string) => {
    qc.invalidateQueries({ queryKey: [cfg.coll] });
    toast(msg);
  };
  return (
    <div className="page">
      <div className="page-head">
        <div className="row">
          <button
            className="icon-btn"
            style={{ border: "1px solid var(--line)", background: "#fff" }}
            onClick={() => nav(cfg.base)}
            aria-label="Назад к списку"
          >
            <ArrowLeft size={18} />
          </button>
          <h1>
            {cfg.name} <span className="muted">#{doc.code}</span>
          </h1>
          <Badge>{doc.status}</Badge>
        </div>
        <div className="row">
          <button className="btn" onClick={exportXls}>
            <Download size={16} /> Экспорт в Excel
          </button>
          <button
            className="btn"
            onClick={() =>
              openPrint("doc", [doc.id], { coll: cfg.coll, name: cfg.name })
            }
          >
            <Printer size={16} /> Печать
          </button>
          <button
            className="btn"
            onClick={() => nav(`${cfg.base}/${doc.id}/edit`)}
            disabled={!editable}
            title={editable ? "" : "Подтверждённый документ не редактируется"}
          >
            <Pencil size={16} /> Редактировать
          </button>
          <button
            className="btn"
            onClick={() => nav(`${cfg.base}/${doc.id}/history`)}
          >
            <History size={16} /> История
          </button>
          {editable && (
            <button
              className="btn primary"
              onClick={() => setConfirm("approve")}
            >
              <Check size={16} /> Подтвердить
            </button>
          )}
          {server && doc.status === "Подтверждён" && (
            <button className="btn" onClick={() => setConfirm("cancel")}>
              Отменить проведение
            </button>
          )}
          <button
            className="btn danger"
            onClick={() => setConfirm("delete")}
            disabled={!editable}
            title={editable ? "" : "Подтверждённый документ не удаляется"}
          >
            <Trash2 size={16} /> Удалить
          </button>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="kv">
            {[
              [
                "Создан",
                `${dateTime(doc.createdAt ?? doc.date)} (${doc.createdBy || "—"})`,
              ] as [string, ReactNode],
              ...(doc.confirmedAt
                ? [
                    [
                      "Проведён",
                      `${dateTime(doc.confirmedAt)} (${doc.confirmedBy || "—"})`,
                    ] as [string, ReactNode],
                  ]
                : []),
              ...(doc.costSum != null
                ? [
                    ["Себестоимость по партиям", money(doc.costSum)] as [
                      string,
                      ReactNode,
                    ],
                  ]
                : []),
              ...cfg.head.map(([k, f]) => [k, f(doc)] as [string, ReactNode]),
              ["Комментарий", doc.comment || "—"] as [string, ReactNode],
            ].map(([k, v]) => [
              <div key={k + "k"}>{k}</div>,
              <div key={k + "v"}>{v}</div>,
            ])}
          </div>
        </div>
        <div className="card">
          <DataTable
            footer={false}
            columns={[
              { key: "category", title: "Категория" },
              { key: "blocks", title: "Блоки", kind: "number", total: true },
              { key: "qty", title: "Кол-во", kind: "number", total: true },
              { key: "sum", title: "Сумма", kind: "money", total: true },
            ]}
            rows={byCat}
          />
        </div>
      </div>

      <div className="card">
        <div className="toolbar">
          {["Все товары", ...cats].map((c) => (
            <button
              key={c}
              className={`chip ${c === cat ? "on" : ""}`}
              onClick={() => setCat(c)}
            >
              {c}
            </button>
          ))}
        </div>
        <DataTable
          pageSize={50}
          columns={[
            { key: "n", title: "#", kind: "number" },
            {
              key: "product",
              title: "Товар",
              link: (r) => `/products/${r.productId}`,
            },
            { key: "category", title: "Категория", hidden: true },
            { key: "price", title: "Цена", kind: "money" },
            { key: "blocks", title: "В блоках", kind: "number", total: true },
            { key: "qty", title: "В штуках", kind: "number", total: true },
            { key: "sum", title: "Сумма", kind: "money", total: true },
            ...(cfg.expiry
              ? [{ key: "expiresAt", title: "Годен до", kind: "date" as const }]
              : []),
          ]}
          rows={shown.map((l, i) => ({ ...l, n: i + 1 }))}
        />
      </div>

      {confirm && (
        <Modal
          title={
            confirm === "delete"
              ? `Удалить ${cfg.name.toLowerCase()} ${doc.code}?`
              : confirm === "cancel"
                ? `Отменить проведение ${doc.code}?`
                : `Подтвердить ${doc.code}?`
          }
          onClose={() => setConfirm(null)}
          footer={
            <>
              <button className="btn" onClick={() => setConfirm(null)}>
                Отмена
              </button>
              <button
                className={`btn ${confirm === "delete" || confirm === "cancel" ? "danger" : "primary"}`}
                onClick={async () => {
                  if (server) {
                    try {
                      if (confirm === "delete")
                        await stockDocsApi.remove(doc.id);
                      else if (confirm === "cancel")
                        await stockDocsApi.cancel(doc.id);
                      else await stockDocsApi.confirm(doc.id);
                      done(
                        confirm === "delete"
                          ? "Документ удалён"
                          : confirm === "cancel"
                            ? "Проведение отменено, остатки возвращены"
                            : "Документ проведён, остатки обновлены",
                      );
                      if (confirm === "delete") nav(cfg.base);
                    } catch (e) {
                      toast(errorText(e));
                    }
                    setConfirm(null);
                    return;
                  }
                  if (confirm === "delete") {
                    db[cfg.coll] = db[cfg.coll].filter((d) => d.id !== doc.id);
                    db.docLines = db.docLines.filter((l) => l.docId !== doc.id);
                    done("Документ удалён");
                    nav(cfg.base);
                  } else {
                    doc.history = [...(doc.history ?? []), snapshot(doc)];
                    Object.assign(doc, {
                      status: "Подтверждён",
                      updatedAt: new Date().toISOString(),
                      updatedBy: "Администратор",
                    });
                    done("Документ подтверждён, остатки обновлены");
                    setConfirm(null);
                    force((x) => x + 1);
                  }
                }}
              >
                {confirm === "delete"
                  ? "Удалить"
                  : confirm === "cancel"
                    ? "Отменить проведение"
                    : "Подтвердить"}
              </button>
            </>
          }
        >
          {confirm === "delete"
            ? "Документ и его строки будут удалены. Действие нельзя отменить."
            : confirm === "cancel"
              ? "Движения документа будут сторнированы. Если товар из этого прихода уже израсходован, отмена невозможна."
              : "После подтверждения остатки на складе изменятся, документ нельзя будет редактировать."}
        </Modal>
      )}
    </div>
  );
}

// ---------- история изменений ----------
export function DocHistoryPage({ kind }: { kind: DocKind }) {
  const { id } = useParams();
  const nav = useNavigate();
  const cfg = DOC_CFG[kind];
  const server = isServerMode();
  const loaded = useDoc(kind, id);
  const hist = useQuery({
    queryKey: [cfg.coll, "history", id],
    queryFn: () => stockDocsApi.history(id!),
    enabled: server && !!id,
  });
  const doc = loaded.doc;
  if (loaded.loading || hist.isLoading)
    return <div className="empty">Загрузка…</div>;
  if (!doc) return <div className="empty">Документ не найден</div>;
  const ACTION: Record<string, string> = {
    create: "Создан",
    update: "Изменён",
    submit: "Отправлен на подтверждение",
    confirm: "Проведён",
    cancel: "Проведение отменено",
  };
  const versions: {
    at: string;
    by: string;
    head: Row;
    lines: Row[];
    action?: string;
  }[] = server
    ? (hist.data ?? [])
        .map((h) => ({
          ...h,
          head: {
            ...doc,
            ...(h.head ?? {}),
            status: h.head?.status ?? doc.status,
          },
          action: ACTION[h.action] ?? h.action,
        }))
        .reverse()
    : [...(doc.history ?? []), snapshot(doc)].reverse();
  return (
    <div className="page">
      <div className="page-head">
        <div className="row">
          <button
            className="icon-btn"
            style={{ border: "1px solid var(--line)", background: "#fff" }}
            onClick={() => nav(`${cfg.base}/${doc.id}`)}
            aria-label="Назад к документу"
          >
            <ArrowLeft size={18} />
          </button>
          <h1>
            История: {cfg.name.toLowerCase()}{" "}
            <span className="muted">#{doc.code}</span>
          </h1>
        </div>
      </div>
      {versions.map((v, i) => (
        <div key={i} className="card" style={{ maxWidth: 760 }}>
          <div className="card-head">
            <h2>
              {v.action ??
                (i === 0 ? "Текущая версия" : `Версия ${versions.length - i}`)}
            </h2>
            <span className="small muted">
              {dateTime(v.at)} · {v.by}
            </span>
          </div>
          <div className="kv">
            {[
              [
                "Создан",
                `${dateTime(v.head.createdAt ?? v.head.date)} (${v.head.createdBy ?? "—"})`,
              ],
              ["Обновлён", v.head.updatedAt ? dateTime(v.head.updatedAt) : "—"],
              ...cfg.head.map(([k, f]) => [k, f(v.head)]),
              ["Статус", v.head.status],
              ["Комментарий", v.head.comment || "—"],
            ].map(([k, val]) => [
              <div key={k + "k"}>{k as string}</div>,
              <div key={k + "v"}>{val as ReactNode}</div>,
            ])}
          </div>
          <DataTable
            footer={false}
            columns={[
              { key: "product", title: "Товар" },
              { key: "qty", title: "Кол-во, шт", kind: "number", total: true },
              { key: "price", title: "Цена", kind: "money" },
              { key: "sum", title: "Сумма", kind: "money", total: true },
            ]}
            rows={v.lines}
            pageSize={100}
          />
        </div>
      ))}
    </div>
  );
}

/** Маршруты карточек: /warehouse/<раздел>/:id, /edit, /history */
export const docRoutes: Record<string, () => ReactNode> = Object.fromEntries(
  (Object.keys(DOC_CFG) as DocKind[]).flatMap((k) => {
    const b = DOC_CFG[k].base;
    return [
      [`${b}/new`, () => <DocPage kind={k} />],
      [`${b}/:id`, () => <DocViewPage kind={k} />],
      [`${b}/:id/edit`, () => <EditRoute kind={k} />],
      [`${b}/:id/history`, () => <DocHistoryPage kind={k} />],
    ];
  }),
);
function EditRoute({ kind }: { kind: DocKind }) {
  const { id } = useParams();
  return <DocPage key={id} kind={kind} editId={id} />;
}
