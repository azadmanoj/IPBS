export type ReportId = 'revenue-trends' | 'commission' | 'owner-payables' | 'refunds' | 'refund-details' | 'occupancy' | 'expenses-pnl' | 'settlements' | 'reconciliation';

export interface ReportFilters {
  from: string;
  to: string;
  ownerId?: string;
  routeId?: string;
  busId?: string;
  granularity?: 'day' | 'week' | 'month';
  groupBy?: 'owner' | 'bus' | 'route';
}

export interface ReportDef {
  id: ReportId;
  label: string;
  /** What the figures are, and which date they are bucketed by – shown above every report so nothing is ambiguous. */
  basis: string;
  path: string;
  exportName: string;
  filters: Array<'date' | 'owner' | 'route' | 'bus' | 'granularity' | 'groupBy'>;
  groupByOptions?: Array<'owner' | 'bus' | 'route'>;
  /** Extra permission needed to see the report (on top of reports.financial). */
  permission?: string;
}

export const FINANCIAL_REPORTS: ReportDef[] = [
  { id: 'revenue-trends', label: 'Booking & revenue trends', basis: 'Bookings by confirmation time, cancellations by cancellation time, refunds by the time they were processed.', path: '/admin/reports/financial/revenue-trends', exportName: 'revenue-trends', filters: ['date', 'owner', 'route', 'bus', 'granularity'] },
  { id: 'commission', label: 'Platform commission', basis: 'Posted ledger entries by posting time: what the platform earned, not merely what was booked.', path: '/admin/reports/financial/commission', exportName: 'commission', filters: ['date', 'owner', 'route', 'bus', 'granularity'] },
  { id: 'owner-payables', label: 'Owner payables', basis: 'The ledger position right now: held, eligible, in settlements, and paid. Date, route and bus filters do not apply to a running balance.', path: '/admin/reports/financial/owner-payables', exportName: 'owner-payables', filters: ['owner'] },
  { id: 'refunds', label: 'Refunds & cancellations', basis: 'Refunds by the day they were created, with their status; cancellations of paid bookings by cancellation time.', path: '/admin/reports/financial/refunds', exportName: 'refunds-cancellations', filters: ['date', 'owner', 'route', 'bus', 'granularity'] },
  { id: 'refund-details', label: 'Refund details', basis: 'One row per refund created in the period (latest 5,000).', path: '/admin/reports/financial/refund-details', exportName: 'refund-details', filters: ['date', 'owner', 'route', 'bus'] },
  { id: 'occupancy', label: 'Bus & route occupancy', basis: 'Seats booked ÷ seats offered on trips whose journey date falls in the period.', path: '/admin/reports/financial/occupancy', exportName: 'occupancy', filters: ['date', 'owner', 'route', 'bus', 'groupBy'], groupByOptions: ['bus', 'route'] },
  { id: 'expenses-pnl', label: 'Expenses & profit / loss', basis: 'Ticket revenue kept by the owner (after refunds) − commission and fees − approved expenses + approved other income. Ledger entries by posting time, expenses by the day incurred.', path: '/admin/reports/financial/expenses-pnl', exportName: 'expenses-pnl', filters: ['date', 'owner', 'route', 'bus', 'groupBy'], groupByOptions: ['owner', 'bus'] },
  { id: 'settlements', label: 'Settlement history', basis: 'Settlements whose period ends in the range, with their payout reference.', path: '/admin/reports/financial/settlements', exportName: 'settlement-history', filters: ['date', 'owner'] },
  { id: 'reconciliation', label: 'Reconciliation exceptions', basis: 'Open and historical mismatches between payments, bookings, refunds, the ledger and settlements.', path: '/admin/reconciliation/exceptions', exportName: 'reconciliation-exceptions', filters: ['owner'], permission: 'reconciliation.view' },
];

/** Query string parameters for a report: only the filters that report understands (an unsupported filter is never sent). */
export function reportQuery(def: ReportDef, f: ReportFilters, format?: 'csv' | 'xlsx'): Record<string, string> {
  const q: Record<string, string> = {};
  if (def.filters.includes('date')) {
    q.from = f.from;
    q.to = f.to;
  }
  if (def.filters.includes('owner') && f.ownerId) q.ownerId = f.ownerId;
  if (def.filters.includes('route') && f.routeId) q.routeId = f.routeId;
  if (def.filters.includes('bus') && f.busId) q.busId = f.busId;
  if (def.filters.includes('granularity') && f.granularity) q.granularity = f.granularity;
  if (def.filters.includes('groupBy') && f.groupBy && (def.groupByOptions ?? []).includes(f.groupBy)) q.groupBy = f.groupBy;
  if (format) q.format = format;
  return q;
}

const COLUMN_LABELS: Record<string, string> = {
  grossRevenue: 'Gross revenue', netRevenue: 'Net revenue', seatsSold: 'Seats sold', fareCollected: 'Fare collected', fareRefunded: 'Fare refunded', otherFees: 'Other fees',
  taxOnCommission: 'Tax on commission', platformEarnings: 'Platform earnings', pendingApproval: 'Pending approval', approvedPayable: 'Approved payable', paidToDate: 'Paid to date',
  seatsOffered: 'Seats offered', seatsBooked: 'Seats booked', seatsAvailable: 'Seats available', occupancyPercent: 'Occupancy %', ticketRevenue: 'Ticket revenue',
  commissionAndFees: 'Commission & fees', otherIncome: 'Other income', profitOrLoss: 'Profit / loss', expensesDeducted: 'Expenses deducted', netPayable: 'Net payable',
  grossCollections: 'Gross collections', paymentReference: 'Payment reference', payoutMethod: 'Payout method', ownerCode: 'Owner code', paymentAmount: 'Payment amount',
  createdAt: 'Created', processedAt: 'Processed', failureReason: 'Failure reason', periodStart: 'Period start', periodEnd: 'Period end', paidAt: 'Paid',
};

/** Human column header for a report field (`seatsBooked` → "Seats booked"). */
export const columnLabel = (key: string): string => COLUMN_LABELS[key] ?? key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());

const MONEY_COLUMNS = new Set(['grossRevenue', 'netRevenue', 'revenue', 'fareCollected', 'fareRefunded', 'commission', 'otherFees', 'taxOnCommission', 'platformEarnings', 'held', 'eligible', 'pendingApproval', 'approvedPayable', 'balance', 'paidToDate', 'refunds', 'processed', 'pending', 'failed', 'amount', 'paymentAmount', 'ticketRevenue', 'commissionAndFees', 'expenses', 'otherIncome', 'profitOrLoss', 'grossCollections', 'taxes', 'expensesDeducted', 'adjustments', 'netPayable']);
const DATE_COLUMNS = new Set(['createdAt', 'processedAt', 'departure', 'periodStart', 'periodEnd', 'paidAt']);

export const isMoneyColumn = (key: string) => MONEY_COLUMNS.has(key);
export const isDateColumn = (key: string) => DATE_COLUMNS.has(key);
