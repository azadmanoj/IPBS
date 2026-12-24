import { Payment, Prisma } from '@prisma/client';
import { fromPaise, toPaise } from '../common/utils';
import { ConfigContext } from '../platform/config/config.types';

export const ctxOf = (t: { ownerId: string; busId: string; routeId: string; id: string }): ConfigContext => ({
  ownerId: t.ownerId,
  busId: t.busId,
  routeId: t.routeId,
  tripId: t.id,
});

/** Outstanding amount (₹) – always derived from total − paid, never stored. */
export const balanceDue = (b: { totalAmount: Prisma.Decimal; amountPaid: Prisma.Decimal }) =>
  fromPaise(Math.max(0, toPaise(b.totalAmount) - toPaise(b.amountPaid)));

export const paymentStatusOf = (b: { totalAmount: Prisma.Decimal; amountPaid: Prisma.Decimal }) =>
  balanceDue(b) <= 0 ? 'PAID' : toPaise(b.amountPaid) > 0 ? 'PARTIAL' : 'UNPAID';

export const paymentDto = (p: Payment) => ({
  id: p.id,
  method: p.method,
  kind: p.kind,
  status: p.status,
  amount: p.amount.toNumber(),
  provider: p.provider,
  reference: ((p.rawPayload ?? {}) as { reference?: string }).reference ?? null,
  recordedByUserId: p.recordedByUserId,
  paidAt: p.paidAt,
  createdAt: p.createdAt,
});

/** Decimal string with two places for a paise amount. */
export const decimalOf = (paise: number) => new Prisma.Decimal((paise / 100).toFixed(2));
