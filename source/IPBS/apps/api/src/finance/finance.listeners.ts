import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { FinalizationService } from './finalization.service';
import { PostingService } from './posting.service';

/**
 * Finance subscribes to domain events (booking/payments never import finance). Handlers never fail the booking flow:
 * money events go through `FinalizationService`, which records a recoverable FAILED posting (with the reason) when the
 * ledger posting cannot be completed; the reconciliation job retries it with back-off.
 */
@Injectable()
export class FinanceListeners {
  private readonly logger = new Logger(FinanceListeners.name);

  constructor(
    private readonly finalization: FinalizationService,
    private readonly posting: PostingService,
  ) {}

  private async safely(label: string, fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (e) {
      this.logger.error(`Finance posting failed (${label}): ${(e as Error).message}`);
    }
  }

  @OnEvent('booking.confirmed', { async: true })
  onBookingConfirmed(e: { bookingId: string; paymentId: string }) {
    return this.safely(`booking.confirmed ${e?.bookingId}`, () => this.finalization.finalizeCollection(e.paymentId));
  }

  /** Offline / counter payments (and any later partial or balance payment). */
  @OnEvent('payment.recorded', { async: true })
  onPaymentRecorded(e: { paymentId: string }) {
    return this.safely(`payment.recorded ${e?.paymentId}`, () => this.finalization.finalizeCollection(e.paymentId));
  }

  @OnEvent('refund.processed', { async: true })
  onRefundProcessed(e: { refundId: string }) {
    return this.safely(`refund.processed ${e?.refundId}`, () => this.finalization.finalizeRefund(e.refundId));
  }

  /** An approved agreement version: bill its registration fee if it is already in force (otherwise the daily job does on its start date). */
  @OnEvent('agreement.version_approved', { async: true })
  onAgreementVersionApproved(e: { agreementId: string; versionId: string; ownerId: string }) {
    return this.safely(`agreement.version_approved ${e?.versionId}`, () => this.posting.postRegistrationFees(e.agreementId, e.versionId, e.ownerId));
  }
}
