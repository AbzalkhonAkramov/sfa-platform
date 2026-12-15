import type { ReactNode } from 'react';
import { settingsPages } from './defs/settings';
import { ordersPages } from './defs/orders';
import { warehousePages } from './defs/warehouse';
import { clientsPages } from './defs/clients';
import { teamPages } from './defs/team';
import { plansAuditPages } from './defs/plans-audit';
import { financePages } from './defs/finance';
import { reportsPages } from './defs/reports';
import { miscPages } from './defs/misc';
import { detailPages } from './defs/details';
import { guardPage } from './PageGuard';

// path -> page. Every path from nav/menu.ts must be here (checked in dev, see App.tsx).
const ALL_PAGES: Record<string, () => ReactNode> = {
  ...miscPages,
  ...ordersPages,
  ...warehousePages,
  ...clientsPages,
  ...teamPages,
  ...plansAuditPages,
  ...financePages,
  ...reportsPages,
  ...settingsPages,
  ...detailPages,
};

export const PAGES: Record<string, () => ReactNode> = Object.fromEntries(
  Object.entries(ALL_PAGES).map(([path, page]) => [path, guardPage(path, page)]),
);
