import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess } from '../common/owner-scope';
import { fromPaise, toPaise } from '../common/utils';
import { AuditService } from '../platform/audit/audit.module';
import { isMockSimulator } from '../integrations/adapters/interfaces';
import { IntegrationRegistry } from '../integrations/integration.registry';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { RefundsService } from './refunds.service';

class SeatsLostError extends Error {}

export interface RefundOptions {
  /** Amount (e.g. a non-refundable convenience fee) removed from the refundable base before the percentage applies. */
  excludeFee?: number;
  calculation?: Record<string, unknown>;
}

export interface ConfirmResult {
  bookingId: string;
  status: 'CONFIRMED' | 'REFUND_INITIATED';
  alreadyConfirmed: boolean;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly events: EventEmitter2,
    private readonly registry: IntegrationRegistry,
    private readonly audit: AuditService,
    private readonly refunds: RefundsService,
  ) {}

  /** Public checkout configuration of the active gateway (`mode` is the gateway key, e.g. "mock" | "razorpay"). */
  async publicConfig() {
    const gateway = await this.registry.paymentGateway();
    return { mode: gateway.key, keyId: gateway.publicConfig().keyId };
  }

  // ───────────────────────── Orders ─────────────────────────

  async createOrder(userId: string, bookingId: string) {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId } });
    if (!booking || booking.userId !== userId) throw new NotFoundException('Booking not found');
    if (booking.status === 'CONFIRMED') {
      throw new BadRequestException({ code: 'ALREADY_PAID', message: 'This booking is already confirmed.' });
    }
    if (booking.status !== 'PENDING' || booking.lockExpiresAt <= new Date()) {
      throw new GoneException({
        code: 'BOOKING_EXPIRED',
        message: 'Your seat hold has expired. Please select your seats again.',
      });
    }

    // Amount always comes from the server-side booking total, never from the client.
    const amountPaise = toPaise(booking.totalAmount);
    const gateway = await this.registry.paymentGateway();
    const provider = gateway.key;

    const existing = await this.prisma.payment.findFirst({
      where: { bookingId, status: 'CREATED', provider },
      orderBy: { createdAt: 'desc' },
    });
    let orderId: string;
    if (existing && toPaise(existing.amount) === amountPaise) {
      orderId = existing.providerOrderId;
    } else {
      ({ orderId } = await gateway.createOrder({
        amountPaise,
        currency: booking.currency, // fixed on the booking from `financial.currency` when it was priced
        receipt: booking.pnr,
        notes: { bookingId, pnr: booking.pnr },
      }));
      await this.prisma.payment.create({
        data: { bookingId, provider, providerOrderId: orderId, amount: booking.totalAmount, currency: booking.currency },
      });
    }
    return {
      mode: provider,
      bookingId,
      orderId,
      amount: amountPaise,
      currency: booking.currency,
      keyId: gateway.publicConfig().keyId,
      pnr: booking.pnr,
      expiresAt: booking.lockExpiresAt,
    };
  }

  // ───────────────────────── Verification ─────────────────────────

  async verify(userId: string | null, orderId: string, paymentId: string, signature: string): Promise<ConfirmResult> {
    const payment = await this.prisma.payment.findUnique({ where: { providerOrderId: orderId }, include: { booking: true } });
    if (!payment) throw new NotFoundException('Payment order not found');
    if (userId && payment.booking.userId !== userId) throw new ForbiddenException();

    // The gateway that created the order verifies it, even if another gateway has become the default since.
    const gateway = this.registry.paymentGatewayByKey(payment.provider);
    if (!gateway.verifySignature(orderId, paymentId, signature)) {
      this.logger.warn(`Invalid payment signature for order ${orderId}`);
      throw new BadRequestException({ code: 'INVALID_SIGNATURE', message: 'Payment verification failed.' });
    }

    let raw: Prisma.InputJsonValue | undefined;
    // Defence in depth: confirm the captured amount directly with the gateway (mock gateway has no remote record).
    const remote = await gateway.fetchPayment(paymentId);
    if (remote) {
      if (remote.orderId !== orderId || remote.amountPaise !== toPaise(payment.amount) || !['captured', 'authorized'].includes(remote.status)) {
        throw new BadRequestException({ code: 'PAYMENT_MISMATCH', message: 'Payment details do not match this order.' });
      }
      raw = remote.raw as Prisma.InputJsonValue;
    }
    return this.confirm(payment.id, paymentId, signature, raw);
  }

  /**
   * Idempotent: any number of calls (client verify, webhook, retries) converge on one CONFIRMED booking.
   * The booking row is locked FOR UPDATE so concurrent confirmations serialise.
   */
  async confirm(
    paymentRowId: string,
    providerPaymentId: string,
    signature: string | null,
    raw?: Prisma.InputJsonValue,
  ): Promise<ConfirmResult> {
    const pre = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentRowId } });
    let outcome: ConfirmResult;
    try {
      outcome = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Booking" WHERE id = ${pre.bookingId}::uuid FOR UPDATE`;
        const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentRowId } });
        const booking = await tx.booking.findUniqueOrThrow({
          where: { id: payment.bookingId },
          include: { passengers: true, trip: true },
        });

        if (booking.status === 'CONFIRMED' || booking.status === 'COMPLETED') {
          if (payment.status !== 'SUCCESS') {
            // A second, different payment for an already-paid booking – keep the money trail and refund it.
            await tx.payment.update({
              where: { id: payment.id },
              data: { status: 'SUCCESS', providerPaymentId, signature, paidAt: new Date(), rawPayload: raw },
            });
            return { bookingId: booking.id, status: 'REFUND_INITIATED' as const, alreadyConfirmed: false, duplicatePaymentId: payment.id } as ConfirmResult & { duplicatePaymentId: string };
          }
          return { bookingId: booking.id, status: 'CONFIRMED' as const, alreadyConfirmed: true };
        }

        await tx.payment.update({
          where: { id: payment.id },
          data: { status: 'SUCCESS', providerPaymentId, signature, paidAt: new Date(), rawPayload: raw },
        });

        if (!['PENDING', 'EXPIRED'].includes(booking.status) || booking.trip.departureTime <= new Date()) {
          throw new SeatsLostError();
        }
        const seatIds = booking.passengers.map((p) => p.tripSeatId);
        const now = new Date();
        const claimed = await tx.tripSeat.updateMany({
          where: {
            id: { in: seatIds },
            OR: [
              { bookingId: booking.id, status: 'LOCKED' },
              { status: 'AVAILABLE' },
              { status: 'LOCKED', lockExpiresAt: { lt: now } },
            ],
          },
          data: { status: 'BOOKED', bookingId: booking.id, lockExpiresAt: null, lockedByUserId: null },
        });
        if (claimed.count !== seatIds.length) throw new SeatsLostError();

        await tx.booking.update({ where: { id: booking.id }, data: { status: 'CONFIRMED', confirmedAt: now, amountPaid: payment.amount } });
        if (booking.couponId) {
          await tx.coupon.update({ where: { id: booking.couponId }, data: { usedCount: { increment: 1 } } });
        }
        return { bookingId: booking.id, status: 'CONFIRMED' as const, alreadyConfirmed: false };
      }, { timeout: 15_000 });
    } catch (e) {
      if (!(e instanceof SeatsLostError)) throw e;
      // Money was captured but the seats are gone – record it, expire the booking, refund in full.
      await this.prisma.$transaction(async (tx) => {
        await tx.payment.update({
          where: { id: paymentRowId },
          data: { status: 'SUCCESS', providerPaymentId, signature, paidAt: new Date(), rawPayload: raw },
        });
        await tx.booking.updateMany({
          where: { id: pre.bookingId, status: { in: ['PENDING', 'EXPIRED'] } },
          data: { status: 'EXPIRED' },
        });
      });
      await this.refundBooking(pre.bookingId, 'Seats were no longer available after payment', 100);
      const b = await this.prisma.booking.findUniqueOrThrow({ where: { id: pre.bookingId } });
      await this.notifications.notify(b.userId, 'Payment refunded', `Seats for ${b.pnr} were released before payment completed. A full refund has been initiated.`, { bookingId: b.id });
      return { bookingId: pre.bookingId, status: 'REFUND_INITIATED', alreadyConfirmed: false };
    }

    const dup = (outcome as ConfirmResult & { duplicatePaymentId?: string }).duplicatePaymentId;
    if (dup) await this.refundPayment(dup, 100, 'Duplicate payment for an already confirmed booking');
    if (outcome.status === 'CONFIRMED' && !outcome.alreadyConfirmed) {
      const b = await this.prisma.booking.findUniqueOrThrow({ where: { id: outcome.bookingId } });
      // Awaited so the templated confirmation (in-app, e-mail, SMS) exists once the payment call returns.
      try {
        await this.events.emitAsync('booking.confirmed', { bookingId: b.id, paymentId: paymentRowId });
      } catch (err) {
        this.logger.error(`booking.confirmed listeners failed for ${b.id}: ${(err as Error).message}`);
      }
    }
    return outcome;
  }

  async markFailed(orderId: string, reason: string, userId?: string) {
    const payment = await this.prisma.payment.findUnique({ where: { providerOrderId: orderId }, include: { booking: true } });
    if (!payment) throw new NotFoundException('Payment order not found');
    if (userId && payment.booking.userId !== userId) throw new ForbiddenException();
    // Only a not-yet-settled payment may fail; a SUCCESS is never downgraded.
    await this.prisma.payment.updateMany({
      where: { id: payment.id, status: 'CREATED' },
      data: { status: 'FAILED', failureReason: reason.slice(0, 200) },
    });
    return { status: 'FAILED', bookingId: payment.bookingId, retryUntil: payment.booking.lockExpiresAt };
  }

  /** Local-only simulation of the gateway checkout. */
  async mockComplete(userId: string, orderId: string, outcome: 'success' | 'failure') {
    const gateway = await this.registry.paymentGateway();
    if (!isMockSimulator(gateway)) throw new NotFoundException();
    if (outcome === 'failure') return this.markFailed(orderId, 'Mock payment declined', userId);
    const { paymentId, signature } = gateway.simulateCheckout(orderId);
    return this.verify(userId, orderId, paymentId, signature);
  }

  // ───────────────────────── Refunds ─────────────────────────
  // Gateway callbacks live in PaymentWebhooksService; refund issuing, caps and retries in RefundsService.
  /** Refund `percent` of what the customer paid for the booking (latest successful payment). */
  async refundBooking(bookingId: string, reason: string, percent: number, opts: RefundOptions = {}) {
    const payment = await this.prisma.payment.findFirst({
      where: { bookingId, status: { in: ['SUCCESS', 'REFUNDED'] } },
      orderBy: { paidAt: 'desc' },
    });
    if (!payment) return null;
    return this.refundPayment(payment.id, percent, reason, opts);
  }

  /**
   * Automatic refund of `percent` of the payment (cancellation, duplicate payment, seats lost). One automatic refund per payment
   * (idempotency key `auto:<paymentId>`); the amount is clamped to what is still refundable so an earlier partial refund can never
   * push the total above what the customer paid.
   */
  async refundPayment(paymentId: string, percent: number, reason: string, opts: RefundOptions = {}) {
    const payment = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const refundableBase = Math.max(0, toPaise(payment.amount) - toPaise(opts.excludeFee ?? 0));
    const amountPaise = Math.round((refundableBase * percent) / 100);
    if (amountPaise <= 0) return null;
    return this.refunds.issue({ paymentId, amountPaise, reason, calculation: opts.calculation ?? { percent }, key: `auto:${paymentId}`, clamp: true });
  }

  /** Staff confirm that a counter-paid refund was handed back. Only PENDING refunds of offline payments qualify; this posts the ledger reversal. */
  async settleManualRefund(refundId: string, actor: AuthUser, reference: string) {
    const refund = await this.prisma.refund.findUnique({ where: { id: refundId }, include: { payment: true, booking: { select: { ownerId: true } } } });
    if (!refund) throw new NotFoundException('Refund not found');
    assertOwnerAccess(actor, refund.booking.ownerId);
    if (refund.payment.provider !== 'offline') throw new ConflictException({ code: 'NOT_MANUAL_REFUND', message: 'This refund is returned through the payment gateway, not by hand.' });
    // A counter refund can only be PENDING (owed). A FAILED one is a leftover from before counter refunds had their own path: it was never
    // paid back, so staff may still settle it – as long as the payment still has that much left to refund.
    const done = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${refund.paymentId}::uuid FOR UPDATE`;
      if (refund.status === 'FAILED') {
        const { refundablePaise } = await this.refunds.refundable(refund.paymentId, tx);
        if (toPaise(refund.amount) > refundablePaise) {
          throw new ConflictException({ code: 'REFUND_EXCEEDS_REFUNDABLE', message: 'Other refunds already cover this payment, so this one can no longer be settled.' });
        }
      }
      return tx.refund.updateMany({
        where: { id: refundId, status: { in: ['PENDING', 'FAILED'] } },
        data: { status: 'PROCESSED', providerRefundId: `manual:${refundId}`, processedAt: new Date(), failureReason: null, reason: `${refund.reason ?? 'Refund'} (paid back: ${reference})` },
      });
    });
    if (!done.count) throw new ConflictException({ code: 'REFUND_NOT_PENDING', message: `This refund is already ${refund.status.toLowerCase()}.` });
    await this.refunds.markPaymentRefundedIfFull(refund.paymentId);
    await this.audit.log({ actor, action: 'REFUND_MANUALLY_SETTLED', entityType: 'Refund', entityId: refundId, ownerId: refund.booking.ownerId, after: { amount: refund.amount.toNumber(), reference }, reason: reference });
    this.events.emit('refund.processed', { refundId });
    return this.prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
  }
}
