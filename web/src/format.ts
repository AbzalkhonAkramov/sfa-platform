const nf = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
export const money = (v: unknown) => (v === '' || v == null || isNaN(Number(v)) ? '' : nf.format(Number(v) || 0));
export const num = money;
export const date = (v: unknown) => {
  if (!v) return '';
  const d = new Date(String(v));
  return isNaN(+d) ? String(v) : d.toLocaleDateString('ru-RU');
};
export const dateTime = (v: unknown) => {
  if (!v) return '';
  const d = new Date(String(v));
  return isNaN(+d) ? String(v) : `${d.toLocaleDateString('ru-RU')} ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
};
export function downloadCsv(name: string, header: string[], rows: unknown[][]) {
  const esc = (s: unknown) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const csv = '﻿' + [header, ...rows].map((r) => r.map(esc).join(';')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `${name}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** Локальные дата/время для <input type="datetime-local"> (а не UTC из toISOString — в Ташкенте это −5 ч). */
export const localInput = (v: unknown = new Date()) => {
  const d = v instanceof Date ? v : new Date(String(v));
  if (isNaN(d.getTime())) return '';
  return `${d.toLocaleDateString('sv-SE')}T${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
};
/** Локальная дата YYYY-MM-DD; строку без времени возвращает как есть. */
export const localDay = (v: unknown = new Date()) => {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  if (v === '' || v == null) return '';
  const d = v instanceof Date ? v : new Date(String(v));
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString('sv-SE');
};
