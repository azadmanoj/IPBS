import { api, type Page } from '@/lib/api';

// ───────────────────────── Payments & refunds ─────────────────────────

export type PaymentStatus = 'CREATED' | 'SUCCESS' | 'FAILED' | 'REFUNDED';
export interface PaymentRow {
  id: string;
  bookingId: string;
  pnr: string;
  ownerId: string | null;
  bookingStatus: string;
  provider: string;
  method: string;
  kind: string;
  status: PaymentStatus;
  amount: number;
  currency: string;
  providerOrderId: string;
  providerPaymentId: string | null;
  failureReason: string | null;
  paidAt: string | null;
  lastCheckedAt: string | null;
  checkAttempts: number;
  createdAt: string;
}
export interface PaymentDetail extends PaymentRow {
  refunds: Array<{ id: string; amount: number; status: RefundStatus; reason: string | null; createdAt: string; processedAt: string | null; failureReason: string | null }>;
  webhookEvents: Array<{ id: string; eventType: string; status: string; attempts: number; error: string | null; receivedAt: string; processedAt: string | null }>;
  transactions: Array<{ id: string; kind: string; occurredAt: string }>;
  financialPostings: Array<{ kind: string; status: string; failureCode: string | null }>;
  refundable: { paid: number; refunded: number; pending: number; refundable: number } | null;
}
export type RecheckOutcome = 'CONFIRMED' | 'MARKED_FAILED' | 'STILL_PENDING' | 'AMOUNT_MISMATCH' | 'NO_REMOTE_RECORD' | 'NOT_CHECKABLE';

export type RefundStatus = 'PENDING' | 'PROCESSED' | 'FAILED';
export interface RefundRow {
  id: string;
  bookingId: string;
  pnr: string;
  ownerId: string | null;
  paymentId: string;
  provider: string;
  amount: number;
  paymentAmount: number;
  currency: string;
  status: RefundStatus;
  reason: string | null;
  failureReason: string | null;
  providerRefundId: string | null;
  manual: boolean;
  requestId: string | null;
  requestStatus: string | null;
  createdAt: string;
  processedAt: string | null;
}

export type RefundRequestStatus = 'PENDING_APPROVAL' | 'PROCESSED' | 'FAILED' | 'REJECTED' | 'CANCELLED';
export interface RefundRequestRow {
  id: string;
  bookingId: string;
  pnr: string | null;
  paymentId: string;
  ownerId: string | null;
  amount: number;
  reason: string;
  status: RefundRequestStatus;
  requestedByUserId: string;
  decidedByUserId: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  refundId: string | null;
  refundStatus: RefundStatus | null;
  createdAt: string;
}

export interface WebhookEventRow { id: string; provider: string; eventId: string; eventType: string; status: string; attempts: number; error: string | null; paymentId: string | null; refundId: string | null; receivedAt: string; processedAt: string | null }

export const paymentsApi = {
  list: (q: { page?: number; status?: string; provider?: string; q?: string; ownerId?: string }, signal?: AbortSignal): Promise<Page<PaymentRow>> => api.page<PaymentRow>('/admin/payments', { ...q, pageSize: 20 }, signal),
  get: (id: string, signal?: AbortSignal) => api.get<PaymentDetail>(`/admin/payments/${id}`, undefined, signal),
  recheck: (id: string) => api.post<{ checked: boolean; outcome: RecheckOutcome; bookingStatus?: string }>(`/admin/payments/${id}/recheck`),
  webhookEvents: (q: { page?: number; status?: string }, signal?: AbortSignal): Promise<Page<WebhookEventRow>> => api.page<WebhookEventRow>('/admin/payments/webhook-events', { ...q, pageSize: 20 }, signal),

  refunds: (q: { page?: number; status?: string; ownerId?: string }, signal?: AbortSignal): Promise<Page<RefundRow>> => api.page<RefundRow>('/admin/refunds', { ...q, pageSize: 20 }, signal),
  syncRefund: (id: string) => api.post<{ checked: boolean; status: string; reason?: string }>(`/admin/refunds/${id}/sync`),
  retryRefund: (id: string) => api.post<RefundRow>(`/admin/refunds/${id}/retry`),
  settleManualRefund: (id: string, reference: string) => api.post<unknown>(`/admin/refunds/${id}/settle-manual`, { reference }),

  requests: (q: { page?: number; status?: string; ownerId?: string }, signal?: AbortSignal): Promise<Page<RefundRequestRow>> => api.page<RefundRequestRow>('/admin/refund-requests', { ...q, pageSize: 20 }, signal),
  createRequest: (body: { bookingId: string; amount: number; reason: string }) => api.post<RefundRequestRow>('/admin/refund-requests', body),
  approveRequest: (id: string, note?: string) => api.post<RefundRequestRow>(`/admin/refund-requests/${id}/approve`, { note }),
  rejectRequest: (id: string, note: string) => api.post<RefundRequestRow>(`/admin/refund-requests/${id}/reject`, { note }),
  cancelRequest: (id: string) => api.post<RefundRequestRow>(`/admin/refund-requests/${id}/cancel`),
  retryRequest: (id: string) => api.post<RefundRequestRow>(`/admin/refund-requests/${id}/retry`),
};

// ───────────────────────── Settlement payouts & statements ─────────────────────────

export type PayoutStatus = 'INITIATED' | 'CONFIRMED' | 'FAILED' | 'REVERSED';
export interface Payout {
  id: string;
  settlementId: string;
  amount: number;
  currency: string;
  status: PayoutStatus;
  method: string;
  reference: string | null;
  bank: { accountHolderName?: string; bankName?: string; accountLast4?: string; ifscOrSwift?: string };
  initiatedByUserId: string;
  confirmedAt: string | null;
  paidOn: string | null;
  failedAt: string | null;
  failureReason: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  createdAt: string;
}

export interface SettlementStatement {
  settlement: { id: string; owner: { id: string; code: string; displayName: string }; periodStart: string; periodEnd: string; currency: string; frequency: string; status: string; paymentReference: string | null };
  breakdown: { grossCollections: number; commission: number; taxes: number; refunds: number; expensesDeducted: number; adjustments: number; netPayable: number };
  bank: { accountHolderName: string; bankName: string; accountLast4: string } | null;
  payouts: Payout[];
  totalsByType: Array<{ entryType: string; entries: number; amount: number }>;
  lines: Array<{ date: string; type: string; bucket: string; description: string; pnr: string | null; amount: number }>;
}

export const settlementsApi = {
  get: (id: string, signal?: AbortSignal) => api.get<{ payouts: Payout[] } & Record<string, unknown>>(`/admin/finance/settlements/${id}`, undefined, signal),
  statement: (id: string, signal?: AbortSignal) => api.get<SettlementStatement>(`/admin/finance/settlements/${id}/statement`, undefined, signal),
  downloadStatement: (id: string, format: 'csv' | 'xlsx', name: string) => api.download(`/admin/finance/settlements/${id}/statement?format=${format}`, `${name}.${format}`),
  generate: (ownerId?: string) => api.post<{ created: number; existing: number; skipped: number; belowMinimum: number }>('/admin/finance/settlements/generate', { ownerId }),
  submit: (id: string) => api.post<unknown>(`/admin/finance/settlements/${id}/submit`),
  approve: (id: string) => api.post<unknown>(`/admin/finance/settlements/${id}/approve`),
  cancel: (id: string, reason: string) => api.post<unknown>(`/admin/finance/settlements/${id}/cancel`, { reason }),
  initiatePayout: (id: string, method: string) => api.post<Payout>(`/admin/finance/settlements/${id}/payouts`, { method }),
  confirmPayout: (payoutId: string, reference: string, paidOn?: string) => api.post<Payout>(`/admin/finance/settlements/payouts/${payoutId}/confirm`, { reference, paidOn }),
  failPayout: (payoutId: string, reason: string) => api.post<Payout>(`/admin/finance/settlements/payouts/${payoutId}/fail`, { reason }),
  reversePayout: (payoutId: string, reason: string) => api.post<Payout>(`/admin/finance/settlements/payouts/${payoutId}/reverse`, { reason }),
  payoutMethods: (signal?: AbortSignal) => api.get<string[]>('/admin/finance/settlements/payout-methods', undefined, signal),
};

// ───────────────────────── Reconciliation ─────────────────────────

export type ExceptionStatus = 'OPEN' | 'ADJUSTMENT_PENDING' | 'RESOLVED' | 'WAIVED';
export interface ReconException {
  id: string;
  kind: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  ownerId: string | null;
  bookingId: string | null;
  paymentId: string | null;
  refundId: string | null;
  settlementId: string | null;
  expectedAmount: number | null;
  actualAmount: number | null;
  difference: number | null;
  message: string;
  status: ExceptionStatus;
  firstSeenAt: string;
  lastSeenAt: string;
  resolutionNote: string | null;
  autoResolved: boolean;
}
export interface AdjustmentRequestRow {
  id: string;
  ownerId: string;
  exceptionId: string | null;
  direction: 'CREDIT_OWNER' | 'DEBIT_OWNER';
  amount: number;
  reason: string;
  status: 'PENDING_APPROVAL' | 'POSTED' | 'REJECTED';
  requestedByUserId: string;
  decidedByUserId: string | null;
  decisionNote: string | null;
  transactionId: string | null;
  createdAt: string;
}
export interface ScanResult { scannedAt: string; detected: number; opened: number; reopened: number; autoResolved: number; open: Record<string, number> }

export const reconciliationApi = {
  /** `meta.summary` carries the number of exceptions per status (for the filter chips). */
  exceptions: (q: { page?: number; status?: string; severity?: string; kind?: string; ownerId?: string }, signal?: AbortSignal): Promise<Page<ReconException> & { meta: { summary?: Record<string, number> } }> =>
    api.page<ReconException>('/admin/reconciliation/exceptions', { ...q, pageSize: 20 }, signal),
  scan: (body: { ownerId?: string; provider?: boolean }) => api.post<ScanResult>('/admin/reconciliation/scan', body),
  repair: (body: { ownerId?: string }) => api.post<{ repaired: { collections: number; refunds: number; expenses: number; failed: number }; scan: ScanResult }>('/admin/reconciliation/repair', body),
  waive: (id: string, note: string) => api.post<ReconException>(`/admin/reconciliation/exceptions/${id}/waive`, { note }),
  adjustments: (q: { page?: number; status?: string }, signal?: AbortSignal): Promise<Page<AdjustmentRequestRow>> => api.page<AdjustmentRequestRow>('/admin/reconciliation/adjustment-requests', { ...q, pageSize: 20 }, signal),
  requestAdjustment: (body: { exceptionId?: string; ownerId?: string; direction: 'CREDIT_OWNER' | 'DEBIT_OWNER'; amount: number; reason: string }) => api.post<AdjustmentRequestRow>('/admin/reconciliation/adjustment-requests', body),
  approveAdjustment: (id: string, note?: string) => api.post<AdjustmentRequestRow>(`/admin/reconciliation/adjustment-requests/${id}/approve`, { note }),
  rejectAdjustment: (id: string, note: string) => api.post<AdjustmentRequestRow>(`/admin/reconciliation/adjustment-requests/${id}/reject`, { note }),
};

// ───────────────────────── Expense receipts ─────────────────────────

export interface Receipt { id: string; fileName: string; mimeType: string; sizeBytes: number; createdAt: string }

export const receiptsApi = {
  list: (expenseId: string, signal?: AbortSignal) => api.get<Receipt[]>(`/admin/finance/expenses/${expenseId}/receipts`, undefined, signal),
  upload: (expenseId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return api.post<Receipt>(`/admin/finance/expenses/${expenseId}/receipts`, form);
  },
  remove: (expenseId: string, receiptId: string) => api.delete<unknown>(`/admin/finance/expenses/${expenseId}/receipts/${receiptId}`),
  download: (expenseId: string, receipt: Receipt) => api.download(`/admin/finance/expenses/${expenseId}/receipts/${receipt.id}/download`, receipt.fileName),
};
