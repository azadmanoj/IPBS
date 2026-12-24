import { lazy, type ReactElement } from 'react';
const AgreementDetailPage = lazy(() => import('@/pages/agreements/agreement-detail'));
const AgreementsPage = lazy(() => import('@/pages/agreements'));
const NewAgreementPage = lazy(() => import('@/pages/agreements/new'));
const AuditPage = lazy(() => import('@/pages/audit'));
const BookingsPage = lazy(() => import('@/pages/bookings'));
const BusesPage = lazy(() => import('@/pages/buses'));
const ConfigPage = lazy(() => import('@/pages/config'));
const DashboardPage = lazy(() => import('@/pages/dashboard'));
const ExpensesPage = lazy(() => import('@/pages/expenses'));
const ManifestPage = lazy(() => import('@/pages/manifest'));
const SellPage = lazy(() => import('@/pages/sell'));
const FinancePage = lazy(() => import('@/pages/finance'));
const FleetPage = lazy(() => import('@/pages/fleet'));
const LayoutsPage = lazy(() => import('@/pages/layouts'));
const OwnerDetailPage = lazy(() => import('@/pages/owners/owner-detail'));
const OwnersPage = lazy(() => import('@/pages/owners'));
const PaymentsPage = lazy(() => import('@/pages/payments'));
const PricingPage = lazy(() => import('@/pages/pricing'));
const ReportsPage = lazy(() => import('@/pages/reports'));
const RolesPage = lazy(() => import('@/pages/roles'));
const RoutesPage = lazy(() => import('@/pages/routes'));
const StaffPage = lazy(() => import('@/pages/staff'));
const TripSeatsPage = lazy(() => import('@/pages/trip-seats'));
const TripsPage = lazy(() => import('@/pages/trips'));
const UsersPage = lazy(() => import('@/pages/users'));

export interface PageRoute {
  /** Path relative to /admin. Use '' for the index route. */
  path: string;
  element: ReactElement;
  /** User needs ANY of these permissions (empty = any signed-in staff member). */
  anyOf: string[];
}

/** Every screen of the admin console. Append new pages here (and in nav.ts if they belong in the sidebar). */
export const PAGE_ROUTES: PageRoute[] = [
  { path: '', element: <DashboardPage />, anyOf: ['dashboard.view'] },
  { path: 'bookings', element: <BookingsPage />, anyOf: ['bookings.view'] },
  { path: 'trips', element: <TripsPage />, anyOf: ['trips.view'] },
  { path: 'sell', element: <SellPage />, anyOf: ['bookings.create'] },
  { path: 'trips/:tripId/manifest', element: <ManifestPage />, anyOf: ['passengers.view'] },
  { path: 'trips/:tripId/seats', element: <TripSeatsPage />, anyOf: ['seats.view'] },
  { path: 'routes', element: <RoutesPage />, anyOf: ['routes.view'] },
  { path: 'buses', element: <BusesPage />, anyOf: ['buses.view'] },
  { path: 'layouts', element: <LayoutsPage />, anyOf: ['layouts.view'] },
  { path: 'staff', element: <StaffPage />, anyOf: ['staff.view'] },
  { path: 'owners', element: <OwnersPage />, anyOf: ['owners.view', 'owners.self.edit'] },
  { path: 'owners/:id', element: <OwnerDetailPage />, anyOf: ['owners.view', 'owners.self.edit'] },
  { path: 'pricing', element: <PricingPage />, anyOf: ['pricing.view'] },
  { path: 'agreements', element: <AgreementsPage />, anyOf: ['agreements.view'] },
  { path: 'agreements/new', element: <NewAgreementPage />, anyOf: ['agreements.create'] },
  { path: 'agreements/:id', element: <AgreementDetailPage />, anyOf: ['agreements.view'] },
  { path: 'finance', element: <FinancePage />, anyOf: ['finance.view', 'settlements.view'] },
  { path: 'payments', element: <PaymentsPage />, anyOf: ['payments.view', 'refunds.view'] },
  { path: 'expenses', element: <ExpensesPage />, anyOf: ['expenses.create', 'expenses.approve', 'finance.view'] },
  { path: 'fleet', element: <FleetPage />, anyOf: ['fleet.view'] },
  { path: 'reports', element: <ReportsPage />, anyOf: ['reports.view'] },
  { path: 'config', element: <ConfigPage />, anyOf: ['config.view'] },
  { path: 'roles', element: <RolesPage />, anyOf: ['roles.view'] },
  { path: 'users', element: <UsersPage />, anyOf: ['users.manage'] },
  { path: 'audit', element: <AuditPage />, anyOf: ['audit.view'] },
];
