import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Trash2 } from 'lucide-react';
import type { FieldDef } from './types';
import { FieldGrid } from './Form';
import { Modal, useToast } from './ui';
import { DataTable } from './DataTable';
import { downloadTemplate, parseCsv, readText, toNumber } from '@/lib/files';
import { db } from '@/mocks/db';
import { money } from '@/format';

export type DocLine = { productId: string; name: string; category: string; price: number; blocks: number; qty: number; inBlock: number; discount: number; stock: number; bonus?: boolean; expires?: string };

export function DocumentEditor({
  title,
  back,
  headerFields,
  initial,
  priceOf = (p) => p.price,
  showStock = true,
  showDiscount = false,
  aside,
  submitLabels = ['Сохранить'],
  onSubmit,
  extraLineCols,
  initialLines,
}: {
  title: string;
  back: string;
  headerFields: FieldDef[];
  initial?: Record<string, any>;
  priceOf?: (p: Record<string, any>) => number;
  showStock?: boolean;
  showDiscount?: boolean;
  aside?: (ctx: { lines: DocLine[]; total: number; values: Record<string, any> }) => ReactNode;
  submitLabels?: string[];
  onSubmit?: (label: string, data: { values: Record<string, any>; lines: DocLine[]; total: number }) => void;
  extraLineCols?: { title: string; render: (l: DocLine, i: number, set: (patch: Partial<DocLine>) => void) => ReactNode }[];
  initialLines?: DocLine[];
}) {
  const nav = useNavigate();
  const toast = useToast();
  const [values, setValues] = useState<Record<string, any>>(initial ?? {});
  const [lines, setLines] = useState<DocLine[]>(initialLines ?? []);
  const [q, setQ] = useState('');
  const set = (k: string, v: any) => setValues((s) => ({ ...s, [k]: v }));

  const hits = q.length > 1 ? db.products.filter((p) => p.active !== false && (p.name.toLowerCase().includes(q.toLowerCase()) || p.code.includes(q) || p.barcode.includes(q))).slice(0, 10) : [];
  const add = (p: Record<string, any>) => {
    const stock = db.stock.find((s) => s.productId === p.id)?.available ?? 0;
    setLines((ls) => (ls.some((l) => l.productId === p.id) ? ls : [...ls, { productId: p.id, name: p.name, category: p.category, price: priceOf(p), blocks: 0, qty: 0, inBlock: p.inBlock, discount: 0, stock }]));
    setQ('');
  };
  const [picking, setPicking] = useState(false);
  const lineOf = (p: Record<string, any>, qty = 0, price?: number): DocLine => {
    const blocks = Math.trunc(qty / p.inBlock);
    return { productId: p.id, name: p.name, category: p.category, price: price ?? priceOf(p), blocks, qty: qty - blocks * p.inBlock, inBlock: p.inBlock, discount: 0, stock: db.stock.find((s) => s.productId === p.id)?.available ?? 0 };
  };
  const importFile = async (f?: File) => {
    if (!f) return;
    const { headers, rows } = parseCsv(await readText(f));
    const hCode = headers.find((h) => /код|code|штрих/i.test(h)) ?? headers[0];
    const hQty = headers.find((h) => /кол|qty|шт/i.test(h)) ?? headers[1];
    const hPrice = headers.find((h) => /цена|price/i.test(h));
    const bad: string[] = [];
    const add2: DocLine[] = [];
    rows.forEach((r, i) => {
      const code = (r[hCode] ?? '').trim();
      const p = db.products.find((x) => x.code === code || x.barcode === code);
      const qty = toNumber(r[hQty] ?? '');
      if (!p || !(qty > 0)) return bad.push(String(i + 2));
      const price = hPrice && r[hPrice] ? toNumber(r[hPrice]) : undefined;
      add2.push(lineOf(p, qty, price !== undefined && price >= 0 ? price : undefined));
    });
    setLines((ls) => {
      const m = new Map(ls.map((l) => [l.productId, l]));
      add2.forEach((l) => m.set(l.productId, l));
      return [...m.values()];
    });
    toast(`Добавлено строк: ${add2.length}${bad.length ? `. Пропущены строки файла: ${bad.slice(0, 10).join(', ')}${bad.length > 10 ? '…' : ''}` : ''}`);
  };
  const upd = (i: number, patch: Partial<DocLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const pieces = (l: DocLine) => l.blocks * l.inBlock + l.qty;
  const sum = (l: DocLine) => Math.round(l.price * pieces(l) * (1 - l.discount / 100));
  const total = lines.reduce((s, l) => s + sum(l), 0);
  const byCat = useMemo(() => {
    const m = new Map<string, { qty: number; sum: number }>();
    lines.forEach((l) => {
      const c = m.get(l.category) ?? { qty: 0, sum: 0 };
      c.qty += pieces(l);
      c.sum += sum(l);
      m.set(l.category, c);
    });
    return [...m.entries()];
  }, [lines]);

  const submit = (label: string) => {
    const missing = headerFields.filter((f) => f.required && !values[f.key]);
    if (missing.length) return toast(`Заполните: ${missing.map((f) => f.label).join(', ')}`);
    if (!lines.length) return toast('Добавьте хотя бы один товар');
    if (onSubmit) onSubmit(label, { values, lines, total });
    else {
      toast(`${title}: сохранено`);
      nav(back);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="row">
          <button className="icon-btn" style={{ border: '1px solid var(--line)', background: '#fff' }} onClick={() => nav(back)} aria-label="Назад">
            <ArrowLeft size={18} />
          </button>
          <h1>{title}</h1>
        </div>
        <div className="row">
          {submitLabels.map((l, i) => (
            <button key={l} className={`btn ${i === submitLabels.length - 1 ? 'primary' : ''}`} onClick={() => submit(l)}>
              {l}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
        <div style={{ flex: '999 1 600px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="card card-pad">
            <FieldGrid fields={headerFields} values={values} set={set} />
          </div>
          <div className="card">
            <div className="toolbar" style={{ position: 'relative' }}>
              <input className="input" style={{ flex: '1 1 300px' }} placeholder="Добавить товар: название, код или штрих-код" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск товара" />
              <button className="btn" onClick={() => setPicking(true)}>
                Добавить из списка
              </button>
              <label className="btn">
                Импорт из файла
                <input type="file" accept=".csv,.txt" hidden onChange={(e) => (importFile(e.target.files?.[0]), (e.target.value = ''))} />
              </label>
              <button className="btn ghost" onClick={() => downloadTemplate('Строки документа', ['Код товара', 'Количество', 'Цена'])}>
                Шаблон
              </button>
              {hits.length > 0 && (
                <div className="dropdown-menu" style={{ top: 52, left: 12, right: 12 }}>
                  {hits.map((p) => (
                    <button key={p.id} onClick={() => add(p)}>
                      <span style={{ flex: 1 }}>{p.name}</span>
                      <span className="muted">{money(priceOf(p))}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Товар</th>
                    <th className="r">Цена</th>
                    {showStock && <th className="r">Доступно</th>}
                    <th className="r">Блоки</th>
                    <th className="r">Штуки</th>
                    {showDiscount && <th className="r">Скидка %</th>}
                    {extraLineCols?.map((c) => (
                      <th key={c.title}>{c.title}</th>
                    ))}
                    <th className="r">Сумма</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => (
                    <tr key={l.productId}>
                      <td>{i + 1}</td>
                      <td>
                        {l.name}
                        <div className="small muted">в блоке {l.inBlock}</div>
                      </td>
                      <td className="r">
                        <input className="input" type="number" style={{ width: 110, height: 32, textAlign: 'right' }} value={l.price} onChange={(e) => upd(i, { price: Number(e.target.value) })} aria-label="Цена" />
                      </td>
                      {showStock && <td className={`r ${pieces(l) > l.stock ? 'danger' : ''}`}>{money(l.stock)}</td>}
                      <td className="r">
                        <input className="input" type="number" min={0} style={{ width: 80, height: 32, textAlign: 'right' }} value={l.blocks} onChange={(e) => upd(i, { blocks: Number(e.target.value) })} aria-label="Блоки" />
                      </td>
                      <td className="r">
                        <input className="input" type="number" min={0} style={{ width: 80, height: 32, textAlign: 'right' }} value={l.qty} onChange={(e) => upd(i, { qty: Number(e.target.value) })} aria-label="Штуки" />
                      </td>
                      {showDiscount && (
                        <td className="r">
                          <input className="input" type="number" min={0} max={100} style={{ width: 70, height: 32, textAlign: 'right' }} value={l.discount} onChange={(e) => upd(i, { discount: Number(e.target.value) })} aria-label="Скидка" />
                        </td>
                      )}
                      {extraLineCols?.map((c) => (
                        <td key={c.title}>{c.render(l, i, (patch) => upd(i, patch))}</td>
                      ))}
                      <td className="r">{money(sum(l))}</td>
                      <td>
                        <button className="icon-btn" aria-label="Удалить строку" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                          <Trash2 size={16} />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {!lines.length && (
                    <tr>
                      <td colSpan={10} className="c muted" style={{ padding: 32 }}>
                        Начните вводить название товара в поле поиска
                      </td>
                    </tr>
                  )}
                </tbody>
                {lines.length > 0 && (
                  <tfoot>
                    <tr>
                      <td />
                      <td>Итого</td>
                      <td />
                      {showStock && <td />}
                      <td className="r">{lines.reduce((s, l) => s + l.blocks, 0)}</td>
                      <td className="r">{lines.reduce((s, l) => s + pieces(l), 0)} шт</td>
                      {showDiscount && <td />}
                      {extraLineCols?.map((c) => <td key={c.title} />)}
                      <td className="r">{money(total)}</td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
          <label className="field">
            Комментарий
            <textarea className="textarea" rows={2} value={values.comment ?? ''} onChange={(e) => set('comment', e.target.value)} />
          </label>
        </div>
        <aside style={{ flex: '1 1 300px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="card">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Категория</th>
                  <th className="r">Кол-во</th>
                  <th className="r">Сумма</th>
                </tr>
              </thead>
              <tbody>
                {byCat.map(([c, v]) => (
                  <tr key={c}>
                    <td>{c}</td>
                    <td className="r">{v.qty}</td>
                    <td className="r">{money(v.sum)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Итого</td>
                  <td className="r">{lines.reduce((s, l) => s + pieces(l), 0)}</td>
                  <td className="r">{money(total)} сум</td>
                </tr>
              </tfoot>
            </table>
          </div>
          {aside?.({ lines, total, values })}
        </aside>
      </div>
      {picking && (
        <ProductPicker
          exclude={lines.map((l) => l.productId)}
          onClose={() => setPicking(false)}
          onPick={(ps) => {
            setLines((ls) => [...ls, ...ps.filter((p) => !ls.some((l) => l.productId === p.id)).map((p) => lineOf(p))]);
            setPicking(false);
          }}
        />
      )}
    </div>
  );
}

function ProductPicker({ exclude, onClose, onPick }: { exclude: string[]; onClose: () => void; onPick: (ps: Record<string, any>[]) => void }) {
  const [cat, setCat] = useState('');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  const rows = db.products.filter((p) => p.active !== false && !exclude.includes(p.id) && (!cat || p.category === cat) && (!q || p.name.toLowerCase().includes(q.toLowerCase()) || p.code.includes(q)));
  return (
    <Modal
      wide
      title="Добавить товары из списка"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
          <button className="btn primary" disabled={!sel.length} onClick={() => onPick(db.products.filter((p) => sel.includes(p.id)))}>
            Добавить ({sel.length})
          </button>
        </>
      }
    >
      <div className="row">
        <input className="input" placeholder="Поиск по названию или коду" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск товара" style={{ flex: 1 }} />
        <select className="select" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Категория" style={{ maxWidth: 240 }}>
          <option value="">Все категории</option>
          {db.productCategories.map((c) => (
            <option key={c.id}>{c.name}</option>
          ))}
        </select>
      </div>
      <DataTable
        selectable
        selected={sel}
        onSelect={setSel}
        pageSize={10}
        columns={[
          { key: 'code', title: 'Код' },
          { key: 'name', title: 'Товар' },
          { key: 'category', title: 'Категория' },
          { key: 'inBlock', title: 'В блоке', kind: 'number' },
          { key: 'price', title: 'Цена', kind: 'money' },
        ]}
        rows={rows}
      />
    </Modal>
  );
}
