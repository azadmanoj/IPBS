import { HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { FinancialPostingKind, FinancialPostingStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PostResult } from './ledger.service';
import { PostingService } from './posting.service';

export interface FinalizationOutcome {
  status: FinancialPostingStatus;
  transactionId?: string | null;
  failureCode?: string | null;
  failureMessage?: string | null;
}

export interface RunOptions {
  /** Retry now even when the back-off has not elapsed (manual retry). */
  force?: boolean;
  /** Scheduler runs honour the back-off of FAILED postings. */
  respectBackoff?: boolean;
  /** Controlled legacy release: the posting is allowed to leave the LEGACY state. */
  releaseLegacy?: boolean;
}

interface Ref {
  kind: FinancialPostingKind;
  ownerId?: string | null;
  bookingId?: string | null;
  paymentId?: string | null;
  refundId?: string | null;
}

/** Exponential back-off for failed postings: 1, 2, 4 … 360 minutes. */
export const backoffMinutes = (attempts: number) => Math.min(2 ** Math.max(0, attempts - 1), 360);

export const collectionKey = (paymentId: string) => `payment:${paymentId}:collection`;
export const refundKey = (refundId: string) => `refund:${refundId}`;

/**
 * Financial finalisation of money events, kept apart from booking and payment statuses. A payment that succeeded stays
 * SUCCESS whatever happens here: if the ledger posting cannot be completed (no approved agreement, ambiguous agreements,
 * missing inputs, an unexpected error) the event is recorded as a recoverable FAILED posting with the reason, retried with
 * back-off, and can be retried by hand. Nothing here ever charges the customer or changes the payment.
 */
@Injectable()
export class FinalizationService {
  private readonly logger = new Logger(FinalizationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PostingService,
  ) {}

  private async run(sourceKey: string, ref: Ref, fn: () => Promise<PostResult | null>, opts: RunOptions = {}): Promise<FinalizationOutcome> {
    // Concurrent callbacks for the same event race here: insert-if-absent (ON CONFLICT DO NOTHING) instead of upsert, which can fail with P2002.
    await this.prisma.financialPosting.createMany({ data: [{ sourceKey, ...ref, status: 'PENDING' }], skipDuplicates: true });
    const row = await this.prisma.financialPosting.findUniqueOrThrow({ where: { sourceKey } });
    if (row.status === 'LEGACY' && !opts.releaseLegacy) return { status: 'LEGACY' };
    if (row.status === 'POSTED') return { status: 'POSTED', transactionId: row.transactionId };
    if (opts.respectBackoff && !opts.force && row.status === 'FAILED' && row.nextRetryAt && row.nextRetryAt > new Date()) {
      return { status: 'FAILED', failureCode: row.failureCode, failureMessage: row.failureMessage };
    }
    const now = new Date();
    try {
      const result = await fn();
      if (!result) {
        await this.prisma.financialPosting.update({
          where: { sourceKey }, data: { status: 'NOT_APPLICABLE', attempts: { increment: 1 }, lastAttemptAt: now, failureCode: null, failureMessage: null, nextRetryAt: null, note: 'Nothing to allocate to an owner (unpaid, unconfirmed or duplicate payment)' },
        });
        return { status: 'NOT_APPLICABLE' };
      }
      await this.prisma.financialPosting.update({
        where: { sourceKey },
        data: { status: 'POSTED', transactionId: result.transaction.id, postedAt: now, attempts: { increment: 1 }, lastAttemptAt: now, failureCode: null, failureMessage: null, nextRetryAt: null },
      });
      return { status: 'POSTED', transactionId: result.transaction.id };
    } catch (e) {
      const response = e instanceof HttpException ? (e.getResponse() as { code?: string; message?: string } | string) : null;
      const failureCode = (typeof response === 'object' && response?.code) || (e instanceof HttpException ? `HTTP_${e.getStatus()}` : 'UNEXPECTED_ERROR');
      const failureMessage = ((typeof response === 'object' && response?.message) || (e as Error).message || 'Unknown error').toString().slice(0, 500);
      const attempts = row.attempts + 1;
      if (failureCode === 'UNEXPECTED_ERROR') this.logger.error(`Finalisation of ${sourceKey} failed unexpectedly: ${failureMessage}`);
      else this.logger.warn(`Finalisation of ${sourceKey} postponed (${failureCode}): ${failureMessage}`);
      await this.prisma.financialPosting.update({
        where: { sourceKey },
        data: { status: 'FAILED', attempts: { increment: 1 }, lastAttemptAt: now, failureCode, failureMessage, nextRetryAt: new Date(now.getTime() + backoffMinutes(attempts) * 60_000) },
      });
      return { status: 'FAILED', failureCode, failureMessage };
    }
  }

  /** Finalises the ticket collection of one payment. Safe to call any number of times (duplicate callbacks, retries). */
  async finalizeCollection(paymentId: string, opts: RunOptions = {}): Promise<FinalizationOutcome> {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId }, select: { id: true, bookingId: true, booking: { select: { ownerId: true } } } });
    if (!payment) throw new NotFoundException('Payment not found');
    return this.run(collectionKey(paymentId), { kind: 'COLLECTION', ownerId: payment.booking.ownerId, bookingId: payment.bookingId, paymentId }, () => this.posting.postCollection(paymentId), opts);
  }

  /**
   * Finalises one refund. A refund of money whose collection is still LEGACY stays LEGACY too (its collection has to be
   * released first); otherwise posting a refund would silently back-post the collection it belongs to.
   */
  async finalizeRefund(refundId: string, opts: RunOptions = {}): Promise<FinalizationOutcome> {
    const refund = await this.prisma.refund.findUnique({ where: { id: refundId }, select: { id: true, paymentId: true, bookingId: true, booking: { select: { ownerId: true } } } });
    if (!refund) throw new NotFoundException('Refund not found');
    const ref: Ref = { kind: 'REFUND', ownerId: refund.booking.ownerId, bookingId: refund.bookingId, paymentId: refund.paymentId, refundId };
    const collection = await this.prisma.financialPosting.findUnique({ where: { sourceKey: collectionKey(refund.paymentId) }, select: { status: true } });
    if (collection?.status === 'LEGACY') {
      await this.prisma.financialPosting.createMany({
        data: [{ sourceKey: refundKey(refundId), ...ref, status: 'LEGACY', note: 'Refund of a legacy payment; release the collection first' }], skipDuplicates: true,
      });
      return { status: 'LEGACY' };
    }
    return this.run(refundKey(refundId), ref, () => this.posting.postRefund(refundId), opts);
  }

  /** Records the outcome of an event handled elsewhere (e.g. a profit-share period). */
  async recordPeriodOutcome(sourceKey: string, ref: Ref, outcome: { status: FinancialPostingStatus; transactionId?: string | null; code?: string; message?: string; note?: string }) {
    const now = new Date();
    const failed = outcome.status === 'FAILED';
    const existing = await this.prisma.financialPosting.findUnique({ where: { sourceKey } });
    const attempts = (existing?.attempts ?? 0) + 1;
    await this.prisma.financialPosting.upsert({
      where: { sourceKey },
      create: { sourceKey, ...ref, status: outcome.status, transactionId: outcome.transactionId ?? null, attempts: 1, lastAttemptAt: now, postedAt: outcome.status === 'POSTED' ? now : null, failureCode: outcome.code ?? null, failureMessage: outcome.message ?? null, note: outcome.note ?? null, nextRetryAt: failed ? new Date(now.getTime() + backoffMinutes(1) * 60_000) : null },
      update: { status: outcome.status, transactionId: outcome.transactionId ?? null, attempts, lastAttemptAt: now, postedAt: outcome.status === 'POSTED' ? now : null, failureCode: outcome.code ?? null, failureMessage: outcome.message ?? null, note: outcome.note ?? null, nextRetryAt: failed ? new Date(now.getTime() + backoffMinutes(attempts) * 60_000) : null },
    });
  }
}
