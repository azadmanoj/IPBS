import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';
import { Layout, RequireAuth } from '@/components/layout/layout';
import { ToastProvider } from '@/components/ui/toast';
import { PublicConfigProvider } from '@/lib/runtime-config';
import HomePage from '@/pages/home';

// Everything except the landing page is loaded on demand, so first paint does not download the booking, account and policy screens.
const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, key: K) => lazy(() => load().then((m) => ({ default: m[key] })));
const authPages = () => import('@/pages/auth');
const miscPages = () => import('@/pages/misc');
const LoginPage = named(authPages, 'LoginPage');
const RegisterPage = named(authPages, 'RegisterPage');
const ForgotPasswordPage = named(authPages, 'ForgotPasswordPage');
const ResetPasswordPage = named(authPages, 'ResetPasswordPage');
const ContactPage = named(miscPages, 'ContactPage');
const NotFoundPage = named(miscPages, 'NotFoundPage');
const PolicyPage = named(miscPages, 'PolicyPage');
const VerifyPage = named(miscPages, 'VerifyPage');
const MyBookingsPage = lazy(() => import('@/pages/my-bookings'));
const PassengersPage = lazy(() => import('@/pages/passengers'));
const PaymentPage = lazy(() => import('@/pages/payment'));
const SearchResultsPage = lazy(() => import('@/pages/search-results'));
const SeatSelectionPage = lazy(() => import('@/pages/seat-selection'));
const SuccessPage = lazy(() => import('@/pages/success'));

const Loading = () => <div role="status" aria-live="polite" className="grid min-h-[40vh] place-items-center text-sm text-slate-500">Loading…</div>;

export default function App() {
  return (
    <PublicConfigProvider>
    <ToastProvider>
      <Suspense fallback={<Loading />}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<HomePage />} />
          <Route path="buses" element={<SearchResultsPage />} />
          <Route path="bus/:tripId/seats" element={<SeatSelectionPage />} />
          <Route path="login" element={<LoginPage />} />
          <Route path="register" element={<RegisterPage />} />
          <Route path="forgot-password" element={<ForgotPasswordPage />} />
          <Route path="reset-password" element={<ResetPasswordPage />} />
          <Route path="contact" element={<ContactPage />} />
          <Route path="verify" element={<VerifyPage />} />
          <Route path="policies/:slug" element={<PolicyPage />} />

          <Route element={<RequireAuth />}>
            <Route path="booking/passengers" element={<PassengersPage />} />
            <Route path="booking/payment" element={<PaymentPage />} />
            <Route path="booking/success" element={<SuccessPage />} />
            <Route path="my-bookings" element={<MyBookingsPage />} />
          </Route>
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
      </Suspense>
    </ToastProvider>
    </PublicConfigProvider>
  );
}
