import { api, type Page } from '@/lib/api';

export type Money = number;

export interface DashboardMetricDefinition {
  label: string;
  dateBasis: string;
  definition: string;
}

export interface TrendBucket {
  date: string;
  bookings: number;
  bookedSales: number;
  cancellations: number;
  trips: number;
  seatCapacity: number;
  seatsBooked: number;
  occupancyPercent: number;
}

export interface PostingGroup {
  byStatus: Record<string, { count: number; amount: Money }>;
  posted: { count: number; amount: Money };
  notApplicable: { count: number; amount: Money };
  notPosted: { count: number; amount: Money };
}

export interface FinanceOverview {
  collectionsPosted: Money;
  refundsPosted: Money;
  platformCommission: Money;
  commissionTax: Money;
  otherPlatformFees: Money;
  ledgerTransactions: number;
  ownerPayable: { outstandingPayable: Money; outstandingReceivable: Money; net: Money; availableForSettlement: Money; onHold: Money; owners: number };
  unposted: { collections: PostingGroup; refunds: PostingGroup };
}

export interface PendingApprovalItem {
  key: string;
  label: string;
  count: number;
  /** null when there is no screen for the decision yet. */
  link: string | null;
}

export interface DashboardOverview {
  generatedAt: string;
  period: { from: string; to: string; timezone: string; granularity: 'DAY' | 'MONTH'; days: number };
  currency: string;
  filters: { ownerId: string | null; routeId: string | null; busId: string | null };
  definitions: Record<string, DashboardMetricDefinition>;
  operations: {
    bookings: number;
    cancellations: number;
    bookedSales: Money;
    refundsProcessed: { count: number; amount: Money };
    occupancy: { percent: number; seatsBooked: number; seatCapacity: number; trips: number };
    upcoming: { trips: number; bookableSeats: number; seatsBooked: number; availableSeats: number; occupancyPercent: number };
    activeOwners: number;
    activeBuses: number;
  };
  trends: {
    buckets: TrendBucket[];
    routes: Array<{ routeId: string; route: string; bookings: number; passengers: number; bookedSales: Money; occupancyPercent: number }>;
  };
  upcomingTrips: Array<{ id: string; route: string; bus: string; departureTime: string; seatsBooked: number; bookableSeats: number; availableSeats: number }>;
  pendingApprovals: PendingApprovalItem[];
  finance: FinanceOverview | null;
}

export interface OverviewParams {
  from?: string;
  to?: string;
  ownerId?: string;
  routeId?: string;
  busId?: string;
}

export const dashboardApi = {
  overview: (params: OverviewParams, signal?: AbortSignal) => api.get<DashboardOverview>('/admin/dashboard/overview', { ...params }, signal),
};

export type { Page };
