import { ConflictException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma, Refund } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { fromPaise, toPaise } from '../common/utils';
import { IntegrationRegistry } from '../integrations/integration.registry';
import { AuditService } from '../platform/audit/audit.module';
import { PrismaService } from '../prisma/prisma.service';
import { RefundQuery } from './dto/payments.dto';

export interface IssueRefundInput {
  paymentId: string;
  amountPaise: number;
  reason: string;
  calculation?: Record<string, unknown>;
  /** Issuing the same key twice returns the first refund (automatic flows and approved requests each have their own key). */
  key?: string;
  /** Automatic flows give back "what is left" instead of failing when an earlier partial refund already used part of the payment. */
  clamp?: boolean;
  actor?: AuthUser | null;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/**
 * Single place where refunds are created and finished.
 *  - The refundable amount is `payment − (PENDING + PROCESSED refunds)`, checked under a row lock on the payment, so concurrent
 *    refund attempts can never add up to more than the customer paid.
 *  - Counter (offline) payments stay PENDING until staff hand the money back; gateway refunds are PROCESSED immediately or, when
 *    the gateway settles later, stay PENDING until a webhook / status sync finishes them.
 *  - Ledger reversals are posted by the `refund.processed` listener from the refund's PROCESSED state; nothing here edits the ledger.
 */
@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: IntegrationRegistry,
    private readonly events: EventEmitter2,
    private readonly audit: AuditService,
  ) {}

  /** What can still be refunded for a payment (paise). Failed refunds do not count – their money was never returned. */
  async refundable(paymentId: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const payment = await db.payment.findUnique({ where: { id: paymentId }, select: { amount: true } });
    if (!payment) throw new NotFoundException('Payment not found');
    const rows = await db.refund.groupBy({ by: ['status'], where: { paymentId, status: { in: ['PENDING', 'PROCESSED'] } }, _sum: { amount: true } });
    const sum = (s: string) => toPaise(rows.find((r) => r.status === s)?._sum.amount ?? 0);
    const paid = toPaise(payment.amount);
    const processed = sum('PROCESSED');
    const pending = sum('PENDING');
    return { paidPaise: paid, processedPaise: processed, pendingPaise: pending, refundablePaise: Math.max(0, paid - processed - pending) };
  }

  async issue(input: IssueRefundInput): Promise<Refund | null> {
    const res = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${input.paymentId}::uuid FOR UPDATE`;
      const payment = await tx.payment.findUnique({ where: { id: input.paymentId } });
      if (!payment) throw new NotFoundException('Payment not found');
      if (input.key) {
        const existing = await tx.refund.findUnique({ where: { idempotencyKey: input.key } });
        if (existing) return { refund: existing, payment, created: false };
      }
      if (!['SUCCESS', 'REFUNDED'].includes(payment.status)) {
        throw new ConflictException({ code: 'PAYMENT_NOT_REFUNDABLE', message: `A ${payment.status} payment has nothing to refund.` });
      }
      const { refundablePaise } = await this.refundable(input.paymentId, tx);
      let amount = input.amountPaise;
      if (amount > refundablePaise) {
        if (!input.clamp) {
          throw new UnprocessableEntityException({
            code: 'REFUND_EXCEEDS_REFUNDABLE',
            message: `Only ${fromPaise(refundablePaise)} ${payment.currency} can still be refunded for this payment (requested ${fromPaise(amount)}).`,
            details: { refundable: fromPaise(refundablePaise), requested: fromPaise(amount) },
          });
        }
        amount = refundablePaise;
      }
      if (amount <= 0) return { refund: null, payment, created: false };
      const refund = await tx.refund.create({
        data: {
          paymentId: payment.id, bookingId: payment.bookingId, amount: fromPaise(amount), reason: input.reason,
          calculation: (input.calculation ?? {}) as Prisma.InputJsonValue, idempotencyKey: input.key ?? null,
        },
      });
      return { refund, payment, created: true };
    });
    if (!res.refund || !res.created) return res.refund;
    await this.audit.log({ actor: input.actor ?? null, action: 'REFUND_INITIATED', entityType: 'Refund', entityId: res.refund.id, after: { paymentId: input.paymentId, amount: fromPaise(toPaise(res.refund.amount)), reason: input.reason } });
    return this.dispatch(res.refund, res.payment);
  }

  /** Sends a PENDING refund to the gateway (counter payments stay PENDING: the money is handed back by staff). */
  private async dispatch(refund: Refund, payment: { id: string; provider: string; providerPaymentId: string | null }): Promise<Refund> {
    if (payment.provider === 'offline') {
      this.logger.log(`Refund ${refund.id} for counter payment ${payment.id} awaits manual settlement`);
      return refund;
    }
    try {
      const gateway = this.registry.paymentGatewayByKey(payment.provider);
      const r = await gateway.refund({ providerPaymentId: payment.providerPaymentId, amountPaise: toPaise(refund.amount), reason: refund.reason ?? 'Refund' });
      if (r.status === 'PENDING') return this.prisma.refund.update({ where: { id: refund.id }, data: { providerRefundId: r.refundId, failureReason: null } });
      return (await this.complete(refund.id, r.refundId)) ?? this.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    } catch (err) {
      this.logger.error(`Refund ${refund.id} failed at the gateway: ${message(err)}`);
      await this.audit.log({ actor: null, action: 'REFUND_FAILED', entityType: 'Refund', entityId: refund.id, after: { reason: message(err) } });
      return this.prisma.refund.update({ where: { id: refund.id }, data: { status: 'FAILED', failureReason: message(err) } });
    }
  }

  /** PENDING → PROCESSED exactly once; emits `refund.processed` (which posts the ledger reversal) only for the call that made the change. */
  private async complete(refundId: string, providerRefundId: string | null): Promise<Refund | null> {
    const done = await this.prisma.refund.updateMany({
      where: { id: refundId, status: 'PENDING' },
      data: { status: 'PROCESSED', processedAt: new Date(), failureReason: null, ...(providerRefundId ? { providerRefundId } : {}) },
    });
    const refund = await this.prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
    if (!done.count) return refund;
    await this.markPaymentRefundedIfFull(refund.paymentId);
    this.events.emit('refund.processed', { refundId });
    return refund;
  }

  /** A payment whose PROCESSED refunds add up to the amount paid becomes REFUNDED. */
  async markPaymentRefundedIfFull(paymentId: string): Promise<void> {
    const { paidPaise, processedPaise } = await this.refundable(paymentId);
    if (processedPaise >= paidPaise) await this.prisma.payment.updateMany({ where: { id: paymentId, status: 'SUCCESS' }, data: { status: 'REFUNDED' } });
  }

  /** Applies a gateway-reported refund outcome (webhook or status sync). Late or repeated reports are harmless. */
  async applyProviderOutcome(refundId: string, outcome: 'PROCESSED' | 'FAILED', info: { providerRefundId?: string | null; reason?: string | null } = {}): Promise<{ changed: boolean; conflict?: string }> {
    const refund = await this.prisma.refund.findUnique({ where: { id: refundId } });
    if (!refund) throw new NotFoundException('Refund not found');
    if (outcome === 'PROCESSED') {
      if (refund.status === 'PROCESSED') return { changed: false };
      // A refund we already wrote off as FAILED must be looked at by a person: re-opening it could exceed the refundable amount.
      if (refund.status === 'FAILED') return { changed: false, conflict: 'Gateway reports this refund as processed but it was recorded as FAILED – review in reconciliation.' };
      const done = await this.complete(refundId, info.providerRefundId ?? null);
      return { changed: !!done && done.status === 'PROCESSED' };
    }
    const res = await this.prisma.refund.updateMany({ where: { id: refundId, status: 'PENDING' }, data: { status: 'FAILED', failureReason: (info.reason ?? 'Refund failed at the gateway').slice(0, 300) } });
    if (res.count) await this.audit.log({ actor: null, action: 'REFUND_FAILED', entityType: 'Refund', entityId: refundId, after: { reason: info.reason ?? null } });
    return { changed: res.count > 0 };
  }

  /** Asks the gateway for the current state of a PENDING refund. */
  async sync(refundId: string) {
    const refund = await this.prisma.refund.findUnique({ where: { id: refundId }, include: { payment: true } });
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.status !== 'PENDING' || refund.payment.provider === 'offline' || !refund.providerRefundId) {
      return { checked: false, status: refund.status, reason: refund.payment.provider === 'offline' ? 'Counter refunds are settled by hand.' : 'Nothing to check.' };
    }
    const gateway = this.registry.paymentGatewayByKey(refund.payment.provider);
    const remote = await gateway.fetchRefund(refund.providerRefundId, refund.payment.providerPaymentId);
    await this.prisma.refund.update({ where: { id: refundId }, data: { lastCheckedAt: new Date() } });
    if (!remote) return { checked: false, status: refund.status, reason: 'The gateway keeps no remote record.' };
    if (remote.amountPaise !== toPaise(refund.amount)) return { checked: true, status: refund.status, mismatch: true, reason: 'Gateway amount differs from the refund amount.' };
    if (remote.status !== 'PENDING') await this.applyProviderOutcome(refundId, remote.status);
    return { checked: true, status: (await this.prisma.refund.findUniqueOrThrow({ where: { id: refundId } })).status };
  }

  /** Re-tries a FAILED gateway refund (against the cap again). A refund the gateway may already hold is synced instead of re-sent. */
  async retry(refundId: string, actor: AuthUser) {
    const refund = await this.prisma.refund.findUnique({ where: { id: refundId }, include: { payment: true } });
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.payment.provider === 'offline') throw new ConflictException({ code: 'NOT_GATEWAY_REFUND', message: 'Counter refunds are settled by hand, not retried.' });
    if (refund.status !== 'FAILED') throw new ConflictException({ code: 'REFUND_NOT_FAILED', message: `Only a failed refund can be retried (this one is ${refund.status}).` });
    if (refund.providerRefundId) {
      const gw = this.registry.paymentGatewayByKey(refund.payment.provider);
      const remote = await gw.fetchRefund(refund.providerRefundId, refund.payment.providerPaymentId);
      if (remote && remote.status !== 'FAILED') {
        throw new ConflictException({ code: 'REFUND_EXISTS_AT_GATEWAY', message: `The gateway already holds this refund as ${remote.status}; reconcile instead of re-sending.` });
      }
    }
    const reopened = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${refund.paymentId}::uuid FOR UPDATE`;
      const { refundablePaise } = await this.refundable(refund.paymentId, tx);
      if (toPaise(refund.amount) > refundablePaise) {
        throw new UnprocessableEntityException({ code: 'REFUND_EXCEEDS_REFUNDABLE', message: `Only ${fromPaise(refundablePaise)} can still be refunded; this refund is ${refund.amount}.` });
      }
      const res = await tx.refund.updateMany({ where: { id: refundId, status: 'FAILED' }, data: { status: 'PENDING', failureReason: null, providerRefundId: null } });
      return res.count === 1;
    });
    if (!reopened) throw new ConflictException({ code: 'REFUND_NOT_FAILED', message: 'The refund was already retried.' });
    await this.audit.log({ actor, action: 'REFUND_RETRIED', entityType: 'Refund', entityId: refundId, ownerId: (await this.ownerOf(refund.bookingId)) });
    const pending = await this.prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
    return this.dispatch(pending, refund.payment);
  }

  private async ownerOf(bookingId: string) {
    return (await this.prisma.booking.findUnique({ where: { id: bookingId }, select: { ownerId: true } }))?.ownerId ?? null;
  }

  // ───────────────────────── Reads (owner-isolated) ─────────────────────────

  private view(r: Refund & { booking: { pnr: string; ownerId: string | null; currency: string }; payment: { provider: string; amount: Prisma.Decimal }; request?: { id: string; status: string } | null }) {
    return {
      id: r.id, bookingId: r.bookingId, pnr: r.booking.pnr, ownerId: r.booking.ownerId, paymentId: r.paymentId, provider: r.payment.provider,
      amount: toPaise(r.amount) / 100, paymentAmount: toPaise(r.payment.amount) / 100, currency: r.booking.currency, status: r.status,
      reason: r.reason, failureReason: r.failureReason, providerRefundId: r.providerRefundId, manual: r.payment.provider === 'offline',
      requestId: r.request?.id ?? null, requestStatus: r.request?.status ?? null, createdAt: r.createdAt, processedAt: r.processedAt,
    };
  }

  private include = { booking: { select: { pnr: true, ownerId: true, currency: true } }, payment: { select: { provider: true, amount: true } }, request: { select: { id: true, status: true } } } as const;

  async list(user: AuthUser, q: RefundQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    const where: Prisma.RefundWhereInput = {
      ...(ownerId ? { booking: { ownerId } } : {}),
      ...(q.bookingId ? { bookingId: q.bookingId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00.000Z`) } : {}), ...(q.to ? { lt: new Date(Date.parse(`${q.to}T00:00:00.000Z`) + 86_400_000) } : {}) } } : {}),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.refund.findMany({ where, include: this.include, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.refund.count({ where }),
    ]);
    return paginate(rows.map((r) => this.view(r)), total, page, pageSize);
  }

  async get(user: AuthUser, id: string) {
    const r = await this.prisma.refund.findUnique({ where: { id }, include: this.include });
    if (!r) throw new NotFoundException('Refund not found');
    try {
      assertOwnerAccess(user, r.booking.ownerId);
    } catch {
      throw new NotFoundException('Refund not found');
    }
    const transactions = await this.prisma.financialTransaction.findMany({ where: { refundId: id }, select: { id: true, kind: true, occurredAt: true } });
    return { ...this.view(r), transactions };
  }
}
