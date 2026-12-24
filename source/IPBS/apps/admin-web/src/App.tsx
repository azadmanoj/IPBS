import { Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AdminLayout, RequirePermission, RequireStaff } from '@/components/layout/admin-layout';
import { ToastProvider } from '@/components/ui/toast';
import { PAGE_ROUTES } from '@/page-routes';
import { Skeleton } from '@/components/ui/misc';
import LoginPage from '@/pages/login';

export default function App() {
  return (
    <ToastProvider>
      <Routes>
        <Route path="login" element={<LoginPage />} />
        <Route element={<RequireStaff />}>
          <Route element={<AdminLayout />}>
            {PAGE_ROUTES.map((r) => (
              <Route
                key={r.path || 'index'}
                index={r.path === ''}
                path={r.path === '' ? undefined : r.path}
                element={<RequirePermission anyOf={r.anyOf}><Suspense fallback={<Skeleton className="h-96 rounded-card" />}>{r.element}</Suspense></RequirePermission>}
              />
            ))}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Route>
      </Routes>
    </ToastProvider>
  );
}
