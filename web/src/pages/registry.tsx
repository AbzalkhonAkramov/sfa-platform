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

// path -> page. Every path from nav/menu.ts must be here (checked in dev, see App.tsx).
export const PAGES: Record<string, () => ReactNode> = {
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
