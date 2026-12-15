// Настройки мобильного приложения агента и устройства (сервер: /api/sync/*).
import { http } from './http';
import type { FieldDef } from '@/components/types';

export type AppCfg = Record<string, Record<string, any>>;
export type CfgResponse = { defaults: AppCfg; config: AppCfg; effective: AppCfg };

export const mobileApi = {
  config: (employeeId?: string) => http<CfgResponse>(`/sync/config${employeeId ? `?employee_id=${employeeId}` : ''}`),
  save: (config: AppCfg, employeeId?: string) =>
    http<CfgResponse>('/sync/config', { method: 'PUT', json: { employee_id: employeeId ?? null, config } }),
  devices: () =>
    http<{ user_id: string; employee_id: string | null; name: string | null; device_id: string; device: string | null; app_version: string | null; pending: number; last_sync_at: string }[]>(
      '/sync/devices',
    ),
};

/** Разделы настроек — ровно те, что понимает приложение (ключ поля = «раздел.параметр»). */
export const SERVER_CFG_SECTIONS: { title: string; fields: FieldDef[] }[] = [
  {
    title: 'Клиент',
    fields: [
      { key: 'client.show_balance', label: 'Показывать баланс клиента', type: 'checkbox' },
      { key: 'client.can_create', label: 'Разрешить добавлять клиентов', type: 'checkbox' },
      { key: 'client.can_edit', label: 'Разрешить редактировать клиентов', type: 'checkbox' },
      { key: 'client.require_location', label: 'Новый клиент: координаты обязательны', type: 'checkbox' },
      { key: 'client.require_phone', label: 'Новый клиент: телефон обязателен', type: 'checkbox' },
      { key: 'client.phone_prefix', label: 'Префикс телефона' },
    ],
  },
  {
    title: 'Заявка',
    fields: [
      { key: 'order.min_sum', label: 'Минимальная сумма заказа, сум', type: 'number' },
      { key: 'order.comment_required', label: 'Комментарий обязателен', type: 'checkbox' },
      { key: 'order.ship_date_required', label: 'Дата отгрузки обязательна', type: 'checkbox' },
      { key: 'order.hide_out_of_stock', label: 'Скрывать товары без остатка', type: 'checkbox' },
      { key: 'order.allow_manual_price_type', label: 'Агент может выбирать тип цены', type: 'checkbox' },
      { key: 'order.allow_shelf_return', label: 'Разрешить возврат с полки', type: 'checkbox' },
      { key: 'order.allow_exchange', label: 'Разрешить обмен', type: 'checkbox' },
    ],
  },
  {
    title: 'Оплата',
    fields: [
      { key: 'payment.allowed', label: 'Агент принимает оплату', type: 'checkbox' },
      { key: 'payment.required', label: 'Оплата обязательна', type: 'checkbox' },
    ],
  },
  {
    title: 'Визит',
    fields: [
      { key: 'visit.geofence_m', label: 'Геозона, м', type: 'number' },
      { key: 'visit.require_gps', label: 'Без GPS не работать', type: 'checkbox' },
      { key: 'visit.min_minutes', label: 'Минимальное время визита, мин', type: 'number' },
    ],
  },
  {
    title: 'GPS',
    fields: [
      { key: 'gps.tracking', label: 'Вести GPS-трек', type: 'checkbox' },
      { key: 'gps.interval_sec', label: 'Интервал, сек', type: 'number' },
      { key: 'gps.min_distance_m', label: 'Минимальное расстояние, м', type: 'number' },
    ],
  },
  {
    title: 'Синхронизация',
    fields: [
      { key: 'sync.mandatory_hours', label: 'Обязательная синхронизация раз в, ч', type: 'number' },
      { key: 'sync.max_pending', label: 'Макс. неотправленных документов', type: 'number' },
    ],
  },
];

export const flatten = (c: AppCfg) =>
  Object.fromEntries(Object.entries(c).flatMap(([s, v]) => Object.entries(v ?? {}).map(([k, x]) => [`${s}.${k}`, x])));

/** Только значения, отличающиеся от базовых (общих настроек или значений по умолчанию). */
export function diff(values: Record<string, any>, base: AppCfg): AppCfg {
  const out: AppCfg = {};
  const flat = flatten(base);
  for (const [k, v] of Object.entries(values)) {
    const val = typeof flat[k] === 'number' ? Number(v) : v;
    if (val === flat[k] || val === undefined || val === '') continue;
    const [s, f] = k.split('.');
    (out[s] ??= {})[f] = val;
  }
  return out;
}
