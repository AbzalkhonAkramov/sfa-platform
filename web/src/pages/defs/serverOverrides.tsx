// Серверный режим: замены страниц, у которых mock-версия считает данные сама (или из демо-коллекций).
import type { ReactNode } from 'react';
import { loadVisitRows } from '@/api/field';
import { loadSales } from '@/api/reports';
import { PhotosPage, ServerVisitModal } from './field';
import { ServerReport } from './warehouse';
import { plansServerPages } from './plansServer';

export const SERVER_PAGES: Record<string, () => ReactNode> = {
  ...plansServerPages,
  // отказы = визиты с результатом «Отказ» (мобильное приложение, /field/visits)
  '/orders/rejects': () => (
    <ServerReport
      period
      load={async (from, to) => (await loadVisitRows(from, to)).filter((v) => v.result === 'Отказ')}
      def={{
        title: 'Отказы',
        sub: 'Визиты без заказа с указанием причины',
        columns: [
          { key: 'date', title: 'Дата', kind: 'datetime' },
          { key: 'client', title: 'Клиент' },
          { key: 'agent', title: 'Агент' },
          { key: 'reason', title: 'Причина' },
          { key: 'photos', title: 'Фото', kind: 'number' },
          { key: 'comment', title: 'Комментарий' },
        ],
        filters: [{ key: 'agent', label: 'Агент' }, { key: 'reason', label: 'Причина' }],
        dateField: 'none',
        detail: (r, close) => <ServerVisitModal id={String(r.id)} onClose={close} />,
      }}
    />
  ),
  '/audit/merch': () => <PhotosPage title="Мерчандайзинг (фотоотчёты)" />,
  // валовая прибыль по категориям — себестоимость FIFO из строк отгруженных заказов
  '/warehouse/profit': () => (
    <ServerReport
      period
      load={async (from, to) =>
        (await loadSales({ dims: ['category'], from, to, kind: ['sale', 'shelf_return'] })).map((r) => ({
          id: r.id,
          category: r.name,
          qty: r.qty,
          sales: r.sum,
          cost: r.cost,
          gross: r.margin,
          margin: r.marginPct,
        }))
      }
      def={{
        title: 'Склад: финансовый отчёт',
        sub: 'По дате отгрузки; себестоимость — по партиям FIFO. Без права «себестоимость» колонки пустые.',
        columns: [
          { key: 'category', title: 'Категория' },
          { key: 'qty', title: 'Продано, шт', kind: 'number', total: true },
          { key: 'sales', title: 'Выручка', kind: 'money', total: true },
          { key: 'cost', title: 'Себестоимость', kind: 'money', total: true },
          { key: 'gross', title: 'Валовая прибыль', kind: 'money', total: true },
          { key: 'margin', title: 'Маржа', kind: 'percent' },
        ],
        dateField: 'none',
      }}
    />
  ),
  '/warehouse/daily': () => (
    <ServerReport
      period
      load={async (from, to) =>
        (await loadSales({ dims: ['day'], from, to, kind: ['sale'] }))
          .map((r) => ({ id: r.id, date: `${r.keyId}T12:00:00`, qty: r.qty, sales: r.sum, orders: r.orders, akb: r.akb }))
          .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      }
      def={{
        title: 'Продажи по дням',
        sub: 'По дате отгрузки. Остатки на дату — в отчёте «Остатки на дату».',
        columns: [
          { key: 'date', title: 'Дата', kind: 'date' },
          { key: 'orders', title: 'Заказов', kind: 'number', total: true },
          { key: 'akb', title: 'АКБ', kind: 'number' },
          { key: 'qty', title: 'Продано, шт', kind: 'number', total: true },
          { key: 'sales', title: 'Продажи, сум', kind: 'money', total: true },
        ],
        dateField: 'none',
      }}
    />
  ),
};
