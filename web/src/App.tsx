import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/layout/AppShell';
import { PAGES } from '@/pages/registry';
import { ALL_NAV } from '@/nav/menu';
import { LoginPage } from '@/pages/defs/misc';
import { PageHeader } from '@/components/ui';
import { PrintPage } from '@/pages/PrintPage';

if (import.meta.env.DEV) {
  const missing = ALL_NAV.filter((n) => !PAGES[n.path]).map((n) => n.path);
  if (missing.length) console.warn('[agentify] нет страниц для путей:', missing);
}

function NotFound() {
  return (
    <div className="page">
      <PageHeader title="Страница не найдена" />
    </div>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/print/:kind" element={<PrintPage />} />
      <Route
        path="*"
        element={
          <AppShell>
            <Routes>
              <Route path="/" element={<Navigate to="/dashboard" replace />} />
              {Object.entries(PAGES).map(([path, Page]) => (
                <Route key={path} path={path} element={<Page />} />
              ))}
              <Route path="*" element={<NotFound />} />
            </Routes>
          </AppShell>
        }
      />
    </Routes>
  );
}
