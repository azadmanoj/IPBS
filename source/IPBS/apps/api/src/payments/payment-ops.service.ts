import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { toPaise } from '../common/utils';
import { IntegrationRegistry } from '../integrations/integration.registry';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentQuery, WebhookEventQuery } from './dto/payments.dto';
import { PaymentsService } from './payments.service';
import { RefundsService } from './refunds.service';

export type RecheckOutcome = 'CONFIRMED' | 'MARKED_FAILED' | 'STILL_PENDING' | 'AMOUNT_MISMATCH' | 'NO_REMOTE_RECORD' | 'NOT_CHECKABLE';

/**
 * Delayed-confirmation handling and the payment operations console.
 * A payment can be captured after the customer's browser gave up (closed tab, slow bank, lost callback). The sweep asks the
 * gateway about every payment still CREATED (or marked FAILED by the client) and confirms the ones that were in fact captured
 * for the exact amount; the booking's own confirm() decides whether seats are still free or the money must be refunded.
 */
@Injectable()
export class PaymentOpsService {
  private readonly logger = new Logger(PaymentOpsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: IntegrationRegistry,
    private readonly payments: PaymentsService,
    private readonly refunds: RefundsService,
    private readonly engine: ConfigEngine,
    private readonly audit: AuditService,
  ) {}

  async recheck(paymentId: string, actor?: AuthUser): Promise<{ checked: boolean; outcome: RecheckOutcome; bookingStatus?: string }> {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.provider === 'offline' || !['CREATED', 'FAILED'].includes(payment.status)) return { checked: false, outcome: 'NOT_CHECKABLE' };
    const gateway = this.registry.paymentGatewayByKey(payment.provider);
    const remote = await gateway.fetchOrderPayments(payment.providerOrderId);
    await this.prisma.payment.update({ where: { id: paymentId }, data: { lastCheckedAt: new Date(), checkAttempts: { increment: 1 } } });
    if (remote === null) return { checked: false, outcome: 'NO_REMOTE_RECORD' };

    const captured = remote.filter((p) => p.status === 'captured' && p.orderId === payment.providerOrderId);
    const exact = captured.find((p) => p.amountPaise === toPaise(payment.amount));
    let outcome: RecheckOutcome = 'STILL_PENDING';
    let bookingStatus: string | undefined;
    if (exact) {
      const res = await this.payments.confirm(payment.id, exact.id, null, exact.raw as Prisma.InputJsonValue);
      outcome = 'CONFIRMED';
      bookingStatus = res.status;
    } else if (captured.length) {
      outcome = 'AMOUNT_MISMATCH';
    } else if (payment.status === 'CREATED' && remote.length > 0 && remote.every((p) => p.status === 'failed')) {
      await this.prisma.payment.updateMany({ where: { id: paymentId, status: 'CREATED' }, data: { status: 'FAILED', failureReason: 'Failed at the gateway' } });
      outcome = 'MARKED_FAILED';
    }
    await this.audit.log({ actor: actor ?? null, action: 'PAYMENT_RECHECKED', entityType: 'Payment', entityId: paymentId, after: { outcome, bookingStatus } });
    return { checked: true, outcome, bookingStatus };
  }

  /** Every few minutes: re-check payments that are still waiting for a gateway answer, and ask about refunds still pending. */
  @Cron('*/5 * * * *')
  async scheduled() {
    try {
      await this.sweep();
    } catch (e) {
      this.logger.error(`Payment sweep failed: ${(e as Error).message}`);
    }
  }

  async sweep(now = new Date()) {
    const [afterMin, windowH] = await Promise.all([this.engine.get('payment.recheck_after_minutes'), this.engine.get('payment.recheck_window_hours')]);
    const olderThan = new Date(now.getTime() - afterMin * 60_000);
    const newerThan = new Date(now.getTime() - windowH * 3_600_000);
    const out = { payments: 0, confirmed: 0, refundsChecked: 0, errors: 0 };
    const due = await this.prisma.payment.findMany({
      where: {
        status: { in: ['CREATED', 'FAILED'] }, provider: { not: 'offline' }, createdAt: { gte: newerThan, lte: olderThan },
        OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lte: olderThan } }],
      },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });
    for (const p of due) {
      try {
        const r = await this.recheck(p.id);
        if (r.checked) out.payments += 1;
        if (r.outcome === 'CONFIRMED') out.confirmed += 1;
      } catch (e) {
        out.errors += 1;
        this.logger.warn(`Re-check of payment ${p.id} failed: ${(e as Error).message}`);
      }
    }
    const pendingRefunds = await this.prisma.refund.findMany({
      where: { status: 'PENDING', providerRefundId: { not: null }, payment: { provider: { not: 'offline' } }, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lte: olderThan } }] },
      take: 50,
      select: { id: true },
    });
    for (const r of pendingRefunds) {
      try {
        await this.refunds.sync(r.id);
        out.refundsChecked += 1;
      } catch (e) {
        out.errors += 1;
        this.logger.warn(`Refund ${r.id} status check failed: ${(e as Error).message}`);
      }
    }
    return out;
  }

  // ───────────────────────── Console (owner-isolated reads) ─────────────────────────

  private include = { booking: { select: { pnr: true, ownerId: true, status: true, totalAmount: true } } } as const;

  /** Gateway payloads and signatures are never returned: they can hold card / VPA metadata. */
  private view(p: Prisma.PaymentGetPayload<{ include: { booking: { select: { pnr: true; ownerId: true; status: true; totalAmount: true } } } }>) {
    return {
      id: p.id, bookingId: p.bookingId, pnr: p.booking.pnr, ownerId: p.booking.ownerId, bookingStatus: p.booking.status, provider: p.provider,
      method: p.method, kind: p.kind, status: p.status, amount: toPaise(p.amount) / 100, currency: p.currency, providerOrderId: p.providerOrderId,
      providerPaymentId: p.providerPaymentId, failureReason: p.failureReason, paidAt: p.paidAt, lastCheckedAt: p.lastCheckedAt, checkAttempts: p.checkAttempts, createdAt: p.createdAt,
    };
  }

  async list(user: AuthUser, q: PaymentQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    const where: Prisma.PaymentWhereInput = {
      ...(ownerId ? { booking: { ownerId } } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.provider ? { provider: q.provider } : {}),
      ...(q.q ? { OR: [{ booking: { pnr: { equals: q.q.toUpperCase() } } }, { providerOrderId: { contains: q.q } }, { providerPaymentId: { contains: q.q } }] } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00.000Z`) } : {}), ...(q.to ? { lt: new Date(Date.parse(`${q.to}T00:00:00.000Z`) + 86_400_000) } : {}) } } : {}),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.payment.findMany({ where, include: this.include, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.payment.count({ where }),
    ]);
    return paginate(rows.map((p) => this.view(p)), total, page, pageSize);
  }

  async get(user: AuthUser, id: string) {
    const p = await this.prisma.payment.findUnique({ where: { id }, include: this.include });
    if (!p) throw new NotFoundException('Payment not found');
    try {
      assertOwnerAccess(user, p.booking.ownerId);
    } catch {
      throw new NotFoundException('Payment not found');
    }
    const [refunds, webhookEvents, transactions, financial, refundable] = await Promise.all([
      this.prisma.refund.findMany({ where: { paymentId: id }, orderBy: { createdAt: 'asc' }, select: { id: true, amount: true, status: true, reason: true, createdAt: true, processedAt: true, failureReason: true } }),
      this.prisma.paymentWebhookEvent.findMany({ where: { paymentId: id }, orderBy: { receivedAt: 'desc' }, take: 20, select: { id: true, eventType: true, status: true, attempts: true, error: true, receivedAt: true, processedAt: true } }),
      this.prisma.financialTransaction.findMany({ where: { paymentId: id }, select: { id: true, kind: true, occurredAt: true } }),
      this.prisma.financialPosting.findMany({ where: { paymentId: id }, select: { kind: true, status: true, failureCode: true } }),
      p.status === 'SUCCESS' || p.status === 'REFUNDED' ? this.refunds.refundable(id) : null,
    ]);
    return {
      ...this.view(p),
      refunds: refunds.map((r) => ({ ...r, amount: toPaise(r.amount) / 100 })),
      webhookEvents, transactions, financialPostings: financial,
      refundable: refundable ? { paid: refundable.paidPaise / 100, refunded: refundable.processedPaise / 100, pending: refundable.pendingPaise / 100, refundable: refundable.refundablePaise / 100 } : null,
    };
  }

  /** Platform finance only: re-ask the gateway. */
  async recheckForUser(user: AuthUser, id: string) {
    const p = await this.prisma.payment.findUnique({ where: { id }, select: { id: true } });
    if (!p) throw new NotFoundException('Payment not found');
    if (user.ownerId) throw new ConflictException({ code: 'PLATFORM_ONLY', message: 'Only platform finance can re-check payments with the gateway.' });
    return this.recheck(id, user);
  }

  async webhookEvents(q: WebhookEventQuery) {
    const where: Prisma.PaymentWebhookEventWhereInput = { ...(q.status ? { status: q.status } : {}), ...(q.provider ? { provider: q.provider } : {}) };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.paymentWebhookEvent.findMany({ where, orderBy: { receivedAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize, select: { id: true, provider: true, eventId: true, eventType: true, status: true, attempts: true, error: true, paymentId: true, refundId: true, receivedAt: true, processedAt: true } }),
      this.prisma.paymentWebhookEvent.count({ where }),
    ]);
    return paginate(rows, total, page, pageSize);
  }
}
