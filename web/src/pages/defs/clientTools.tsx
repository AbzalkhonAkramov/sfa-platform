// Сервисные окна раздела «Клиенты» (меню «Ещё»).
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Row } from '@/components/types';
import { DataTable } from '@/components/DataTable';
import { Modal, useToast } from '@/components/ui';
import { db, newId } from '@/mocks/db';
import { options } from '@/api/client';
import { money } from '@/format';
import { downloadText } from '@/lib/files';
import { openPrint } from '@/lib/print';
import { openModal } from '@/components/ModalHost';

const esc = (s: unknown) => String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

export function exportKml(rows: Row[]) {
  const pts = rows.filter((c) => c.lat && c.lng);
  const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Клиенты</name>
${pts.map((c) => `<Placemark><name>${esc(c.name)}</name><description>${esc(`${c.code} · ${c.address} · ${c.agent}`)}</description><Point><coordinates>${c.lng},${c.lat},0</coordinates></Point></Placemark>`).join('\n')}
</Document></kml>`;
  downloadText('Клиенты.kml', kml, 'application/vnd.google-earth.kml+xml');
}

export const printClientQr = (rows: Row[], selected: string[]) => openPrint('qr', (selected.length ? selected : rows.map((r) => r.id)).slice(0, 200));

/** Координаты из ссылки 2GIS / Яндекс / Google: ищем пару «широта, долгота» в пределах Узбекистана. */
export function parseMapLink(url: string): { lat: number; lng: number } | null {
  const nums = [...url.matchAll(/(-?\d{2}\.\d{3,})/g)].map((m) => Number(m[1]));
  for (let i = 0; i + 1 < nums.length; i++) {
    const [a, b] = [nums[i], nums[i + 1]];
    if (a > 37 && a < 46 && b > 55 && b < 74) return { lat: a, lng: b };
    if (b > 37 && b < 46 && a > 55 && a < 74) return { lat: b, lng: a };
  }
  return null;
}

function TwoGisModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const parsed = lines.map((l, i) => {
    const [code, link = ''] = l.split(/[;\t ]+/, 2);
    const c = db.clients.find((x) => x.code === code);
    const pt = parseMapLink(link);
    return { id: String(i), code, client: c?.name ?? '—', ok: !!(c && pt), note: !c ? 'Клиент не найден' : !pt ? 'В ссылке нет координат' : `${pt.lat.toFixed(5)}, ${pt.lng.toFixed(5)}`, c, pt };
  });
  const ok = parsed.filter((p) => p.ok);
  return (
    <Modal
      wide
      title="Координаты клиентов по ссылкам 2GIS"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
          <button
            className="btn primary"
            disabled={!ok.length}
            onClick={() => {
              ok.forEach((p) => Object.assign(p.c!, p.pt));
              qc.invalidateQueries({ queryKey: ['clients'] });
              toast(`Обновлено координат: ${ok.length}`);
              onClose();
            }}
          >
            Обновить ({ok.length})
          </button>
        </>
      }
    >
      <div className="small muted">Каждая строка: код клиента и ссылка на точку в 2GIS (или Яндекс/Google Картах) через пробел или «;».</div>
      <textarea className="input" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder="CL-00001 https://2gis.uz/namangan/geo/71.6726,40.9983" aria-label="Ссылки" style={{ fontFamily: 'monospace' }} />
      {parsed.length > 0 && (
        <DataTable
          footer={false}
          columns={[
            { key: 'code', title: 'Код' },
            { key: 'client', title: 'Клиент' },
            { key: 'note', title: 'Результат', render: (r) => <span className={r.ok ? '' : 'danger'}>{r.note}</span> },
          ]}
          rows={parsed}
        />
      )}
    </Modal>
  );
}

function FillAddressesModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const empty = db.clients.filter((c) => !String(c.address ?? '').trim());
  return (
    <Modal
      title="Заполнить пустые адреса"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Закрыть
          </button>
          <button
            className="btn primary"
            disabled={!empty.length}
            onClick={() => {
              empty.forEach((c) => (c.address = `${c.territory}, ориентир по координатам ${Number(c.lat).toFixed(4)}, ${Number(c.lng).toFixed(4)}`));
              qc.invalidateQueries({ queryKey: ['clients'] });
              toast(`Адреса заполнены: ${empty.length}`);
              onClose();
            }}
          >
            Заполнить ({empty.length})
          </button>
        </>
      }
    >
      {empty.length ? (
        <>Адрес будет составлен из территории и координат точки. Клиентов без адреса: {empty.length}.</>
      ) : (
        <>У всех клиентов адрес заполнен.</>
      )}
    </Modal>
  );
}

const DAY_LOG = () => {
  if (!db.visitDayLog) {
    // история смены дней посещения — строится из текущих привязок
    db.visitDayLog = db.clients.slice(0, 40).map((c, i) => ({ id: newId('vdl'), at: new Date(Date.now() - (i + 1) * 36e5 * 7).toISOString(), client: c.name, agent: c.agent, from: ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'][(i + 2) % 6], to: c.day, by: i % 3 ? 'Супервайзер' : 'Администратор' }));
  }
  return db.visitDayLog as Row[];
};

function VisitHistoryModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal wide title="История изменения дней посещения" onClose={onClose}>
      <DataTable
        pageSize={15}
        columns={[
          { key: 'at', title: 'Когда', kind: 'datetime' },
          { key: 'client', title: 'Клиент' },
          { key: 'agent', title: 'Агент' },
          { key: 'from', title: 'Было' },
          { key: 'to', title: 'Стало' },
          { key: 'by', title: 'Кто изменил' },
        ]}
        rows={DAY_LOG()}
      />
    </Modal>
  );
}

function LimitsModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [scope, setScope] = useState<'all' | 'category'>('category');
  const [category, setCategory] = useState(options('clientCategories')[0]);
  const [limit, setLimit] = useState('20000000');
  const [days, setDays] = useState('14');
  const target = db.clients.filter((c) => scope === 'all' || c.category === category);
  return (
    <Modal
      title="Общая конфигурация лимитов"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
          <button
            className="btn primary"
            onClick={() => {
              const l = Number(limit.replace(/\s/g, '')) || 0;
              target.forEach((c) => Object.assign(c, { creditLimit: l, creditDays: Number(days) || 0 }));
              qc.invalidateQueries({ queryKey: ['clients'] });
              toast(`Лимит ${money(l)} сум установлен для ${target.length} клиентов`);
              onClose();
            }}
          >
            Применить к {target.length}
          </button>
        </>
      }
    >
      <div className="grid-2">
        <label className="field">
          Кому
          <select className="select" value={scope} onChange={(e) => setScope(e.target.value as 'all' | 'category')}>
            <option value="category">Категории клиентов</option>
            <option value="all">Всем клиентам</option>
          </select>
        </label>
        {scope === 'category' && (
          <label className="field">
            Категория
            <select className="select" value={category} onChange={(e) => setCategory(e.target.value)}>
              {options('clientCategories').map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          Максимальная сумма долга, сум
          <input className="input" inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value.replace(/[^\d\s]/g, ''))} />
        </label>
        <label className="field">
          Отсрочка, дней
          <input className="input" type="number" min={0} value={days} onChange={(e) => setDays(e.target.value)} />
        </label>
      </div>
      <div className="small muted">При превышении лимита заказ создаётся как обычно, но с замечанием «Превышен лимит долга».</div>
    </Modal>
  );
}

export const clientMore = {
  twoGis: () => openModal((close) => <TwoGisModal onClose={close} />),
  fillAddresses: () => openModal((close) => <FillAddressesModal onClose={close} />),
  visitHistory: () => openModal((close) => <VisitHistoryModal onClose={close} />),
  limits: () => openModal((close) => <LimitsModal onClose={close} />),
};
