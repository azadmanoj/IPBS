import { api, type Page } from '@/lib/api';

export type TxnKind = 'TICKET_COLLECTION' | 'REFUND' | 'PLATFORM_COMMISSION' | 'REGISTRATION_FEE' | 'SUBSCRIPTION_FEE' | 'EXPENSE' | 'INCOME' | 'STAFF_PAYMENT' | 'SETTLEMENT_PAYOUT' | 'ADJUSTMENT' | 'REVERSAL';
export const TXN_KINDS: TxnKind[] = ['TICKET_COLLECTION', 'REFUND', 'PLATFORM_COMMISSION', 'REGISTRATION_FEE', 'SUBSCRIPTION_FEE', 'EXPENSE', 'INCOME', 'STAFF_PAYMENT', 'SETTLEMENT_PAYOUT', 'ADJUSTMENT', 'REVERSAL'];

export interface TxnLine { id: string; account: string; direction: 'DEBIT' | 'CREDIT'; amount: number; memo: string | null; ownerId: string | null }
export interface OwnerLedgerEntry { id: string; entryType: string; description: string; amount: number; balanceAfter: number; availableOn: string; occurredAt: string }
export interface Txn {
  id: string;
  kind: TxnKind;
  description: string;
  ownerId: string | null;
  busId: string | null;
  tripId: string | null;
  bookingId: string | null;
  refundId: string | null;
  currency: string;
  occurredAt: string;
  reversalOfId: string | null;
  snapshot: Record<string, unknown> | null;
  lines: TxnLine[];
  ledger: OwnerLedgerEntry[];
}

export interface OwnerBalance { ownerId: string; code: string; displayName: string; currency: string | null; balance: number; availableForSettlement: number; onHold: number; inOpenSettlements: number }
export interface Balances {
  totals: { outstandingPayable: number; outstandingReceivable: number; net: number; availableForSettlement: number; onHold: number; inOpenSettlements: number };
  owners: OwnerBalance[];
}

export interface CommissionRow {
  ownerId: string;
  ownerName: string | null;
  ownerCode: string | null;
  agreementId: string | null;
  agreementName: string | null;
  collections: number;
  collected: number;
  commission: number;
  commissionTax: number;
  commissionReturnedOnRefunds: number;
  otherAgreementFees: number;
}
export interface CommissionSummary {
  items: CommissionRow[];
  totals: { collections: number; collected: number; commission: number; commissionTax: number; commissionReturnedOnRefunds: number; otherAgreementFees: number };
}

export interface Settlement {
  id: string;
  ownerId: string;
  periodStart: string;
  periodEnd: string;
  currency: string;
  grossCollections: number;
  commission: number;
  taxes: number;
  refunds: number;
  expensesDeducted: number;
  adjustments: number;
  netPayable: number;
  status: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'PAYOUT_PENDING' | 'PAID' | 'CANCELLED' | 'REVERSED';
  frequency: string;
  paymentReference: string | null;
  paidAt: string | null;
  approvedAt: string | null;
  owner?: { displayName: string; code: string };
}

export type PostingStatus = 'PENDING' | 'POSTED' | 'FAILED' | 'NOT_APPLICABLE' | 'LEGACY';
export interface Posting {
  id: string;
  kind: 'COLLECTION' | 'REFUND' | 'PROFIT_SHARE';
  status: PostingStatus;
  ownerId: string | null;
  bookingId: string | null;
  pnr: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  attempts: number;
  nextRetryAt: string | null;
  postedAt: string | null;
  note: string | null;
  updatedAt: string;
}

export interface LegacyReport {
  generatedAt: string;
  dryRun: boolean;
  note: string;
  totals: { legacyCollections: number; examined: number; truncated: boolean; legacyRefunds: number; legacyRefundAmount: number; placeholderEraTransactions: number };
  owners: Array<{ ownerId: string; ownerName: string | null; payments: number; amountPaid: number; wouldPostCleanly: number; blockedByReason: Record<string, number>; expectedCommission: number; expectedCommissionTax: number; firstConfirmedAt: string | null; lastConfirmedAt: string | null }>;
}

export interface TxnQuery { page?: number; pageSize?: number; ownerId?: string; kind?: TxnKind | ''; from?: string; to?: string; bookingId?: string }

export const financeApi = {
  transactions: (q: TxnQuery, signal?: AbortSignal): Promise<Page<Txn>> => api.page<Txn>('/admin/finance/transactions', { ...q }, signal),
  transaction: (id: string, signal?: AbortSignal) => api.get<Txn>(`/admin/finance/transactions/${id}`, undefined, signal),
  balances: (ownerId?: string, signal?: AbortSignal) => api.get<Balances>('/admin/finance/balances', { ownerId }, signal),
  ownerLedger: (ownerId: string, q: { page?: number; from?: string; to?: string }, signal?: AbortSignal) => api.page<OwnerLedgerEntry & { transaction: { kind: string; bookingId: string | null } }>(`/admin/finance/owners/${ownerId}/ledger`, { ...q, pageSize: 20, order: 'desc' }, signal),
  statementCsv: (ownerId: string, from: string, to: string) => api.download(`/admin/finance/owners/${ownerId}/statement?format=csv&from=${from}&to=${to}`, `statement-${from}-${to}.csv`),
  commission: (q: { ownerId?: string; from?: string; to?: string }, signal?: AbortSignal) => api.get<CommissionSummary>('/admin/finance/commission/summary', { ...q }, signal),
  settlements: (q: { page?: number; status?: string; ownerId?: string }, signal?: AbortSignal): Promise<Page<Settlement>> => api.page<Settlement>('/admin/finance/settlements', { ...q, pageSize: 20 }, signal),
  postings: (q: { page?: number; status?: string; kind?: string; ownerId?: string }, signal?: AbortSignal): Promise<Page<Posting>> => api.page<Posting>('/admin/finance/postings', { ...q, pageSize: 20 }, signal),
  retryPosting: (id: string) => api.post<{ status: PostingStatus; failureMessage?: string | null }>(`/admin/finance/postings/${id}/retry`),
  legacyReport: (ownerId?: string, signal?: AbortSignal) => api.get<LegacyReport>('/admin/finance/reconciliation/legacy', { ownerId }, signal),
};
