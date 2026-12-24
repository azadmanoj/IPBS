import { FinancialTxnKind, LedgerAccount, Prisma } from '@prisma/client';
import { BusinessClock } from '../common/business-clock';
import { fromPaise } from '../common/utils';

/** Tags prefixed to every ledger line memo (`TAG: text`) – reports classify lines with them. Owner-ledger entry types reuse them. */
export const TAG = {
  CUSTOMER_PAYMENT: 'CUSTOMER_PAYMENT',
  TICKET_FARE: 'TICKET_FARE',
  TAX: 'TAX',
  CONVENIENCE_FEE: 'CONVENIENCE_FEE',
  PLATFORM_DISCOUNT: 'PLATFORM_DISCOUNT',
  COMMISSION: 'COMMISSION',
  COMMISSION_TAX: 'COMMISSION_TAX',
  COMMISSION_REVERSAL: 'COMMISSION_REVERSAL',
  COMMISSION_TAX_REVERSAL: 'COMMISSION_TAX_REVERSAL',
  GATEWAY_FEE: 'GATEWAY_FEE',
  GATEWAY_CLEARING: 'GATEWAY_CLEARING',
  REFUND_PAYOUT: 'REFUND_PAYOUT',
  REFUND_CLEARING: 'REFUND_CLEARING',
  REFUND_FARE: 'REFUND_FARE',
  REGISTRATION_FEE: 'REGISTRATION_FEE',
  FEE_TAX: 'FEE_TAX',
  SUBSCRIPTION_FEE: 'SUBSCRIPTION_FEE',
  PROFIT_SHARE: 'PROFIT_SHARE',
  EXPENSE: 'EXPENSE',
  INCOME: 'INCOME',
  SETTLEMENT_PAYOUT: 'SETTLEMENT_PAYOUT',
  /** The bank returned a paid-out settlement: the amount is owed to the owner again and flows into the next settlement. */
  PAYOUT_REVERSAL: 'PAYOUT_REVERSAL',
  ADJUSTMENT: 'ADJUSTMENT',
} as const;

export const memo = (tag: string, text?: string) => (text ? `${tag}: ${text}` : tag);
export const tagOf = (m: string | null | undefined) => (m ?? '').split(':')[0].trim();

/** Owner-ledger entry types that make up each settlement bucket. */
export const SETTLEMENT_BUCKETS = {
  gross: [TAG.TICKET_FARE],
  commission: [TAG.COMMISSION, TAG.COMMISSION_REVERSAL, TAG.REGISTRATION_FEE, TAG.SUBSCRIPTION_FEE, TAG.PROFIT_SHARE],
  taxes: [TAG.COMMISSION_TAX, TAG.COMMISSION_TAX_REVERSAL, TAG.FEE_TAX],
  refunds: [TAG.REFUND_FARE],
  expenses: [TAG.EXPENSE, TAG.INCOME],
} as const;

export const STAFF_PAYMENT_CATEGORIES = ['DRIVER_PAY', 'CONDUCTOR_PAY'];

export type Direction = 'DEBIT' | 'CREDIT';

/** Integer minor units (paise). */
export interface PostLine {
  account: LedgerAccount;
  direction: Direction;
  amount: number;
  ownerId?: string | null;
  memo: string;
}

/** One OwnerLedger row: signed minor units (+ platform owes owner, − owner owes platform). */
export interface PostLedgerEntry {
  ownerId: string;
  entryType: string;
  description: string;
  amount: number;
  availableOn?: Date;
}

export interface PostInput {
  kind: FinancialTxnKind;
  idempotencyKey: string;
  description: string;
  currency: string;
  ownerId?: string | null;
  busId?: string | null;
  tripId?: string | null;
  bookingId?: string | null;
  paymentId?: string | null;
  refundId?: string | null;
  expenseId?: string | null;
  settlementId?: string | null;
  categoryId?: string | null;
  reversalOfId?: string | null;
  occurredAt?: Date;
  snapshot?: Record<string, unknown>;
  createdByUserId?: string | null;
  lines: PostLine[];
  ledger?: PostLedgerEntry[];
  /** Default eligibility instant for ledger rows without their own `availableOn` (defaults to posting time). */
  availableOn?: Date;
}

export const num = (d: Prisma.Decimal | number | string | null | undefined): number => (d === null || d === undefined ? 0 : Number(d.toString()));

/** Decimal → number for JSON responses. */
export function money(d: Prisma.Decimal | number | string | null | undefined): number {
  return fromPaise(Math.round(num(d) * 100));
}

export function serializeTxn<T extends { lines?: Array<{ amount: Prisma.Decimal }>; ledger?: Array<{ amount: Prisma.Decimal; balanceAfter: Prisma.Decimal }> }>(t: T) {
  return {
    ...t,
    lines: t.lines?.map((l) => ({ ...l, amount: money(l.amount) })),
    ledger: t.ledger?.map((l) => ({ ...l, amount: money(l.amount), balanceAfter: money(l.balanceAfter) })),
  };
}

const nextDay = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Inclusive calendar-day range (business timezone) → [gte, lt) instants. */
export function dayRange(from: string | undefined, to: string | undefined, tz: string): { gte?: Date; lt?: Date } {
  return {
    ...(from ? { gte: BusinessClock.dayStart(from, tz) } : {}),
    ...(to ? { lt: BusinessClock.dayStart(nextDay(to), tz) } : {}),
  };
}
