// Telegram-бот (сервер: /api/telegram/*).
import { http } from './http';

export type PartyType = 'client' | 'employee';
export type TgStatus = { configured: boolean; username: string | null; bindings: Record<PartyType, number>; pending: number; failed: number; sent_24h: number };
export type TgBinding = { id: string; party_type: PartyType; party_id: string; username: string | null; first_name: string | null; created_at: string };
export type TgLink = { code: string; url: string | null; expires_at: string };
export type TgMessage = { id: string; event: string; status: 'pending' | 'sent' | 'failed'; attempts: number; error: string | null; created_at: string; sent_at: string | null; party_type: PartyType | null; party_id: string | null };

export const TG_EVENT: Record<string, string> = {
  payment_created: 'Оплата → клиенту',
  payment_disputed: 'Клиент не согласен с оплатой',
  order_pending: 'Заказ на одобрение',
  statement: 'Акт сверки',
};
export const TG_STATUS: Record<string, string> = { pending: 'В очереди', sent: 'Отправлено', failed: 'Ошибка' };

export const tgApi = {
  status: () => http<TgStatus>('/telegram/status'),
  link: (party_type: PartyType, party_id: string) => http<TgLink>('/telegram/links', { method: 'POST', json: { party_type, party_id } }),
  bindings: (party_type: PartyType, party_id?: string) => http<TgBinding[]>(`/telegram/bindings?party_type=${party_type}${party_id ? `&party_id=${party_id}` : ''}`),
  unbind: (id: string) => http(`/telegram/bindings/${id}`, { method: 'DELETE' }),
  messages: () => http<TgMessage[]>('/telegram/messages?limit=200'),
  retry: (id: string) => http<TgMessage>(`/telegram/messages/${id}/retry`, { method: 'POST' }),
  sendAct: (client_id: string, date_from: string, date_to: string) => http<{ queued: number }>('/telegram/send-act', { method: 'POST', json: { client_id, date_from, date_to } }),
};
