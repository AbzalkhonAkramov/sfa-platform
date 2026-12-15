// Подключение клиента/сотрудника к Telegram-боту: одноразовая ссылка + список подключённых чатов.
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Send, Trash2 } from 'lucide-react';
import { Modal, useToast } from '@/components/ui';
import { dateTime } from '@/format';
import { errorText } from '@/api/http';
import { tgApi, type PartyType, type TgLink } from '@/api/telegram';

export function TelegramLinkModal({ partyType, partyId, name, onClose }: { partyType: PartyType; partyId: string; name: string; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [link, setLink] = useState<TgLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [qr, setQr] = useState('');
  useEffect(() => {
    if (link?.url) QRCode.toDataURL(link.url, { margin: 1, width: 200 }).then(setQr, () => setQr(''));
  }, [link?.url]);
  const b = useQuery({ queryKey: ['tg-bindings', partyType, partyId], queryFn: () => tgApi.bindings(partyType, partyId) });
  const make = async () => {
    setBusy(true);
    try {
      setLink(await tgApi.link(partyType, partyId));
    } catch (e) {
      toast(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const copy = async (s: string) => {
    try {
      await navigator.clipboard.writeText(s);
      toast('Ссылка скопирована');
    } catch {
      toast('Не удалось скопировать — выделите ссылку вручную');
    }
  };
  const unbind = async (id: string) => {
    try {
      await tgApi.unbind(id);
      setConfirmId(null);
      qc.invalidateQueries({ queryKey: ['tg-bindings'] });
      qc.invalidateQueries({ queryKey: ['tg-status'] });
      toast('Чат отключён');
    } catch (e) {
      toast(errorText(e));
    }
  };
  const who = partyType === 'client' ? 'Клиент' : 'Сотрудник';
  return (
    <Modal title={`Telegram: ${name}`} onClose={onClose}>
      <div className="small muted">
        {partyType === 'client'
          ? 'Клиент сможет смотреть баланс, получать акт сверки и подтверждать оплаты, принятые агентами.'
          : 'Сотрудник будет получать заказы на одобрение (если есть право одобрять) и уведомления о спорных оплатах.'}
      </div>
      <strong>Подключённые чаты</strong>
      {b.error && <div className="alert warn">{errorText(b.error)}</div>}
      {b.data && b.data.length === 0 && <div className="muted small">{who} ещё не подключён.</div>}
      {b.data?.map((x) => (
        <div key={x.id} className="row" style={{ justifyContent: 'space-between', border: '1px solid var(--line)', borderRadius: 8, padding: '6px 10px' }}>
          <span>
            {x.first_name || 'Без имени'}
            {x.username ? ` · @${x.username}` : ''} <span className="small muted">с {dateTime(x.created_at)}</span>
          </span>
          {confirmId === x.id ? (
            <span className="row">
              <button className="btn sm" onClick={() => setConfirmId(null)}>
                Нет
              </button>
              <button className="btn sm danger" onClick={() => unbind(x.id)}>
                Отключить
              </button>
            </span>
          ) : (
            <button className="icon-btn" aria-label="Отключить чат" title="Отключить чат" onClick={() => setConfirmId(x.id)}>
              <Trash2 size={16} />
            </button>
          )}
        </div>
      ))}
      <strong>Новая ссылка для подключения</strong>
      {link ? (
        link.url ? (
          <>
            <div className="row">
              <input className="input" readOnly value={link.url} onFocus={(e) => e.target.select()} style={{ flex: 1 }} />
              <button className="btn" onClick={() => copy(link.url!)}>
                <Copy size={14} /> Копировать
              </button>
            </div>
            {qr && <img src={qr} alt="QR-код ссылки на бота" width={200} height={200} style={{ alignSelf: 'center' }} />}
            <div className="small muted">Отправьте ссылку или покажите QR-код {partyType === 'client' ? 'клиенту' : 'сотруднику'}: её нужно открыть в Telegram и нажать «Start». Ссылка одноразовая, действует до {dateTime(link.expires_at)}.</div>
          </>
        ) : (
          <div className="alert warn">
            Не удалось узнать имя бота. Код подключения: <b>{link.code}</b> — в чате с ботом отправьте <code>/start {link.code}</code>.
          </div>
        )
      ) : (
        <button className="btn primary" disabled={busy} onClick={make} style={{ alignSelf: 'flex-start' }}>
          <Send size={14} /> Создать ссылку
        </button>
      )}
    </Modal>
  );
}
