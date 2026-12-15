// Импорт через сервер: файл (.xlsx или .csv) → пробная проверка → импорт корректных строк.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Upload } from 'lucide-react';
import { http, errorText } from '@/api/http';
import { preloadServerData } from '@/api/remoteRef';
import { downloadTemplate } from '@/lib/files';
import { Modal, useToast } from './ui';

type Kind = { kind: string; title: string; headers: string[]; required: string[] };
type Result = { total: number; valid: number; documents: number; errors: { row: number; error: string }[]; imported: number; dry_run: boolean };

export const importKinds = () => http<Kind[]>('/import/kinds');

async function send(kind: string, file: File, dry: boolean) {
  const fd = new FormData();
  fd.append('file', file);
  return http<Result>(`/import/${kind}?dry_run=${dry}`, { method: 'POST', body: fd });
}

export function ServerImportModal({ kind, title, onClose, onDone }: { kind: string; title: string; onClose: () => void; onDone?: (r: { file: string; ok: number; err: number }) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const kinds = useQuery({ queryKey: ['import-kinds'], queryFn: importKinds, staleTime: Infinity });
  const spec = kinds.data?.find((k) => k.kind === kind);
  const [file, setFile] = useState<File | null>(null);
  const [check, setCheck] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const onFile = async (f?: File) => {
    setErr('');
    setCheck(null);
    setFile(f ?? null);
    if (!f) return;
    setBusy(true);
    try {
      setCheck(await send(kind, f, true));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const run = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await send(kind, file, false);
      // новые записи появляются в кэше справочников и списков
      await preloadServerData().catch(() => undefined);
      qc.invalidateQueries();
      onDone?.({ file: file.name, ok: r.imported, err: r.errors.length });
      toast(`Импортировано строк: ${r.imported}${r.errors.length ? `, с ошибками: ${r.errors.length}` : ''}`);
      if (r.errors.length) setCheck(r);
      else onClose();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const done = check && !check.dry_run;
  return (
    <Modal
      wide
      title={`Импорт: ${spec?.title ?? title}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {done ? 'Закрыть' : 'Отмена'}
          </button>
          {!done && (
            <button className="btn primary" disabled={busy || !check?.valid} onClick={run}>
              {busy ? 'Выполняется…' : `Импортировать${check?.valid ? ` (${check.valid})` : ''}`}
            </button>
          )}
        </>
      }
    >
      <div className="alert info">Загрузите файл Excel (.xlsx) или CSV. Сервер проверит каждую строку; импортируются только корректные строки, строки с ошибками пропускаются.</div>
      <div className="row">
        <button className="btn" disabled={!spec} onClick={() => spec && downloadTemplate(spec.title, spec.headers)}>
          <Download size={16} /> Скачать шаблон
        </button>
        <label className="btn">
          <Upload size={16} /> {file?.name || 'Выбрать файл'}
          <input type="file" accept=".xlsx,.csv" hidden onChange={(e) => onFile(e.target.files?.[0])} />
        </label>
        {busy && <span className="small muted">Проверка…</span>}
      </div>
      {spec && (
        <div className="small muted">
          Колонки: {spec.headers.join('; ')}. Обязательные: {spec.required.join(', ')}.
        </div>
      )}
      {err && <div className="alert warn">{err}</div>}
      {check && (
        <>
          <div className="row small">
            <span className="badge gray">Строк: {check.total}</span>
            <span className="badge green">{done ? `Импортировано: ${check.imported}` : `Корректных: ${check.valid}`}</span>
            <span className={`badge ${check.errors.length ? 'red' : 'gray'}`}>С ошибками: {check.errors.length}</span>
            {check.documents > 0 && <span className="badge gray">Запросов/документов: {check.documents}</span>}
          </div>
          {check.errors.length > 0 && (
            <div className="table-wrap" style={{ maxHeight: 300, border: '1px solid var(--line)', borderRadius: 8 }}>
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Строка</th>
                    <th>Ошибка</th>
                  </tr>
                </thead>
                <tbody>
                  {check.errors.slice(0, 200).map((e) => (
                    <tr key={e.row}>
                      <td>{e.row}</td>
                      <td className="danger">{e.error}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
