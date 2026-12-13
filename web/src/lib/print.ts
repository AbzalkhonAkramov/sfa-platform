// Печатные формы открываются в новой вкладке (/print/:kind) и сразу вызывают печать.
export type PrintKind = 'invoice' | 'load-sheet' | 'expeditor-sheet' | 'registry' | 'receipt' | 'doc' | 'reconciliation' | 'qr';
const KEY = 'agentify.print';

export function openPrint(kind: PrintKind, ids: string[], extra: Record<string, any> = {}) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ kind, ids, extra, at: Date.now() }));
  } catch {
    /* без хранилища передаём через адрес (только служебные id) */
  }
  window.open(`/print/${kind}?ids=${encodeURIComponent(ids.slice(0, 50).join(','))}`, '_blank', 'noopener');
}

export function readPrint(): { ids: string[]; extra: Record<string, any> } {
  const fromUrl = new URLSearchParams(location.search).get('ids');
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw);
      if (p.ids?.length || p.extra?.items || p.extra?.rows) return { ids: p.ids ?? [], extra: p.extra ?? {} };
    }
  } catch {
    /* ignore */
  }
  return { ids: fromUrl ? fromUrl.split(',').filter(Boolean) : [], extra: {} };
}
