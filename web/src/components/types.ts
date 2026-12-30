import type { ReactNode } from 'react';
import type { Row } from '@/mocks/db';

export type { Row };

export type ColKind = 'text' | 'money' | 'number' | 'date' | 'datetime' | 'status' | 'bool' | 'percent';
export type Column = {
  key: string;
  title: string;
  kind?: ColKind;
  render?: (row: Row) => ReactNode;
  link?: (row: Row) => string;
  total?: boolean; // show sum in footer
  hidden?: boolean; // hidden by default (user can enable)
  width?: string;
};

export type FilterDef = {
  key: string; // row field to filter on
  label: string;
  options?: string[] | (() => string[]);
  type?: 'multi' | 'single' | 'daterange' | 'text';
};

export type FieldType = 'text' | 'number' | 'money' | 'select' | 'multi' | 'date' | 'datetime' | 'checkbox' | 'textarea' | 'phone' | 'weekdays' | 'map' | 'color' | 'file' | 'title' | 'password';
export type FieldDef = {
  key: string;
  label: string;
  type?: FieldType;
  required?: boolean;
  options?: string[] | (() => string[]);
  span?: 1 | 2 | 'all';
  placeholder?: string;
  default?: any;
  hint?: string;
};
export type FormDef = {
  title: string;
  fields?: FieldDef[];
  tabs?: { title: string; fields: FieldDef[] }[];
  wide?: boolean;
};

export type BulkAction = {
  label: string;
  patch?: Record<string, any> | ((ids: string[]) => Record<string, any>);
  onRun?: (ids: string[], rows: Row[], values?: Record<string, any>) => void;
  confirm?: string;
  remove?: boolean;
  /** перед выполнением спросить значения (например, выбрать экспедитора) */
  form?: FieldDef[];
  patchFrom?: (values: Record<string, any>) => Record<string, any>;
};

export type ListDef = {
  title: string;
  tableId?: string; // ключ для запоминания настройки столбцов (по умолчанию collection или title)
  sub?: string;
  collection?: string; // mock collection
  rows?: () => Row[]; // computed rows (reports)
  columns: Column[];
  filters?: FilterDef[];
  dateField?: string; // enables period filter
  tabs?: { title: string; filter: (r: Row) => boolean }[];
  kpis?: (rows: Row[]) => { label: string; value: ReactNode; sub?: ReactNode; color?: string }[];
  create?: FormDef | { href: string; label?: string };
  createLabel?: string;
  createMenu?: { label: string; href: string }[]; // стрелка у кнопки создания (split-кнопка)
  extraButtons?: { label: string; href?: string; onClick?: (rows: Row[], selected: string[]) => void; items?: { label: string; href?: string; onClick?: (rows: Row[], selected: string[]) => void }[] }[];
  importSpec?: import('@/pages/ListPage').ImportSpec;
  bulk?: BulkAction[];
  /** Итог по отмеченным строкам — показывается рядом с «Выбрано: N» */
  selectionSummary?: (rows: Row[]) => ReactNode;
  rowLink?: (row: Row) => string;
  /** после успешного создания (например, показать временный пароль) */
  afterCreate?: (row: Row) => void;
  /** карточка записи в модальном окне по клику на строку */
  detail?: (row: Row, close: () => void) => import('react').ReactNode;
  editable?: boolean; // rows open edit form
  search?: boolean;
  pageSize?: number;
  importExcel?: boolean;
  /** тип серверного импорта (/api/import/{kind}) для кнопки «Импорт» */
  importServer?: string;
  activeToggle?: boolean; // Активные / Неактивные tabs by `active`
  note?: ReactNode;
  chart?: { x: string; y: string; label?: string };
};
