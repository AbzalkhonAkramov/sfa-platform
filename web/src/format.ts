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
