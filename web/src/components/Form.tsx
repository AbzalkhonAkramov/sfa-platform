import { localDay, localInput } from '@/format';
import { useState } from 'react';
import type { FieldDef, FormDef, Row } from './types';
import { Modal, MultiSelect, Tabs } from './ui';
import { MapView } from './MapView';

const opts = (f: FieldDef) => (typeof f.options === 'function' ? f.options() : f.options ?? []);
const WEEK = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

export function FieldInput({ f, value, onChange }: { f: FieldDef; value: any; onChange: (v: any) => void }) {
  const t = f.type ?? 'text';
  const cls = f.span === 'all' || t === 'map' || t === 'title' ? 'field span-all' : f.span === 2 ? 'field span-2' : 'field';
  if (t === 'title')
    return (
      <div className={cls} style={{ color: 'var(--ink)', fontWeight: 700, fontSize: 14, paddingTop: 6 }}>
        {f.label}
      </div>
    );
  if (t === 'checkbox')
    return (
      <label className="check" style={{ alignSelf: 'end', minHeight: 38 }}>
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />
        {f.label}
      </label>
    );
  const label = (
    <>
      {f.label}
      {f.required && <span className="req"> *</span>}
    </>
  );
  let input: React.ReactNode;
  switch (t) {
    case 'select':
      input = (
        <select className="select" value={value ?? ''} onChange={(e) => onChange(e.target.value)} required={f.required}>
          <option value="">—</option>
          {opts(f).map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      );
      break;
    case 'multi':
      input = <MultiSelect label={f.placeholder ?? 'Выберите'} options={opts(f)} value={Array.isArray(value) ? value : value ? [value] : []} onChange={onChange} />;
      break;
    case 'textarea':
      input = <textarea className="textarea" rows={3} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'weekdays': {
      const v: string[] = Array.isArray(value) ? value : value ? String(value).split(',') : [];
      input = (
        <div className="row" style={{ gap: 4 }}>
          {WEEK.map((d) => (
            <button
              type="button"
              key={d}
              className={`btn sm ${v.includes(d) ? 'primary' : ''}`}
              style={{ width: 40, padding: 0, justifyContent: 'center' }}
              onClick={() => onChange(v.includes(d) ? v.filter((x) => x !== d) : [...v, d])}
            >
              {d}
            </button>
          ))}
        </div>
      );
      break;
    }
    case 'map':
      input = (
        <MapView
          height={260}
          zoom={12}
          points={value?.lat ? [{ id: 'p', lat: value.lat, lng: value.lng, label: 'Точка' }] : []}
          onPick={(lat, lng) => onChange({ lat, lng })}
        />
      );
      break;
    case 'file':
      input = <input className="input" type="file" style={{ paddingTop: 6 }} />;
      break;
    default:
      input = (
        <input
          className="input"
          type={t === 'number' || t === 'money' ? 'number' : t === 'date' ? 'date' : t === 'datetime' ? 'datetime-local' : t === 'color' ? 'color' : t === 'phone' ? 'tel' : t === 'password' ? 'password' : 'text'}
          autoComplete={t === 'password' ? 'new-password' : undefined}
          value={t === 'datetime' && value ? localInput(value) : t === 'date' && value ? localDay(value) : value ?? ''}
          placeholder={f.placeholder ?? (t === 'phone' ? '+998' : '')}
          onChange={(e) => onChange(t === 'number' || t === 'money' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)}
          required={f.required}
        />
      );
  }
  return (
    <label className={cls}>
      {label}
      {input}
      {f.hint && <span className="small muted">{f.hint}</span>}
    </label>
  );
}

export function FieldGrid({ fields, values, set }: { fields: FieldDef[]; values: Row | Record<string, any>; set: (k: string, v: any) => void }) {
  return (
    <div className="grid-form">
      {fields.map((f) => (
        <FieldInput key={f.key} f={f} value={values[f.key]} onChange={(v) => set(f.key, v)} />
      ))}
    </div>
  );
}

export function initialValues(def: FormDef, base?: Record<string, any>) {
  const all = [...(def.fields ?? []), ...(def.tabs ?? []).flatMap((t) => t.fields)];
  const v: Record<string, any> = {};
  all.forEach((f) => f.default !== undefined && (v[f.key] = f.default));
  return { ...v, ...(base ?? {}) };
}

export function FormModal({ def, initial, onSave, onClose }: { def: FormDef; initial?: Record<string, any>; onSave: (v: Record<string, any>, more?: boolean) => void; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, any>>(() => initialValues(def, initial));
  const [tab, setTab] = useState(def.tabs?.[0]?.title ?? '');
  const set = (k: string, v: any) => setValues((s) => ({ ...s, [k]: v }));
  const all = [...(def.fields ?? []), ...(def.tabs ?? []).flatMap((t) => t.fields)];
  const missing = all.filter((f) => f.required && (values[f.key] === undefined || values[f.key] === '' || (Array.isArray(values[f.key]) && !values[f.key].length)));
  const [tried, setTried] = useState(false);
  const save = (more?: boolean) => {
    setTried(true);
    if (missing.length) return;
    onSave(values, more);
    if (more) setValues(initialValues(def));
  };
  return (
    <Modal
      title={def.title}
      onClose={onClose}
      wide={def.wide}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
          {!initial?.id && (
            <button className="btn" onClick={() => save(true)}>
              Сохранить и добавить ещё
            </button>
          )}
          <button className="btn primary" onClick={() => save()}>
            Сохранить
          </button>
        </>
      }
    >
      {def.tabs && <Tabs tabs={def.tabs.map((t) => t.title)} value={tab} onChange={setTab} />}
      {def.fields && <FieldGrid fields={def.fields} values={values} set={set} />}
      {def.tabs?.map((t) => t.title === tab && <FieldGrid key={t.title} fields={t.fields} values={values} set={set} />)}
      {tried && missing.length > 0 && <div className="alert warn">Заполните обязательные поля: {missing.map((f) => f.label).join(', ')}</div>}
    </Modal>
  );
}
