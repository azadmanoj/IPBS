import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { AnalyticsService } from '../integrations/analytics.service';
import { BookingContextService } from '../integrations/booking-context.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from './notifications.service';

interface BookingConfirmedEvent { bookingId: string; paymentId?: string }
interface BookingCancelledEvent { bookingId: string; refundId?: string | null; refundPercent?: number; cancelledByUserId?: string | null; reason?: string | null }
interface RefundProcessedEvent { refundId: string }

/** Turns domain events into templated notifications and analytics. Handlers never throw. */
@Injectable()
export class NotificationListeners {
  private readonly logger = new Logger(NotificationListeners.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly bookingContext: BookingContextService,
    private readonly analytics: AnalyticsService,
  ) {}

  @OnEvent('booking.confirmed')
  async onBookingConfirmed(event: BookingConfirmedEvent) {
    await this.safely('booking.confirmed', async () => {
      const ctx = await this.bookingContext.load(event.bookingId);
      if (!ctx) return;
      const { booking } = ctx;
      await this.notifications.dispatch({
        code: 'booking_confirmed',
        ownerId: ctx.ownerId,
        userId: booking.userId,
        email: booking.contactEmail,
        phone: booking.contactPhone,
        vars: ctx.vars,
        data: { bookingId: booking.id },
      });
      await this.analytics.track('booking_confirmed', { bookingId: booking.id, pnr: booking.pnr, amount: Number(booking.totalAmount), currency: booking.currency, source: booking.source }, { ownerId: ctx.ownerId, userId: booking.userId });
    });
  }

  /** The booking service already creates the in-app "Booking cancelled" notification, so IN_APP is excluded here. */
  @OnEvent('booking.cancelled')
  async onBookingCancelled(event: BookingCancelledEvent) {
    await this.safely('booking.cancelled', async () => {
      const ctx = await this.bookingContext.load(event.bookingId);
      if (!ctx) return;
      const { booking } = ctx;
      await this.notifications.dispatch({
        code: 'booking_cancelled',
        ownerId: ctx.ownerId,
        userId: booking.userId,
        email: booking.contactEmail,
        phone: booking.contactPhone,
        exclude: ['IN_APP'],
        vars: { ...ctx.vars, refundPercent: event.refundPercent ?? 0, reason: event.reason ?? 'Not specified' },
        data: { bookingId: booking.id },
      });
      await this.analytics.track('booking_cancelled', { bookingId: booking.id, pnr: booking.pnr, refundPercent: event.refundPercent ?? 0 }, { ownerId: ctx.ownerId, userId: booking.userId });
    });
  }

  @OnEvent('refund.processed')
  async onRefundProcessed(event: RefundProcessedEvent) {
    await this.safely('refund.processed', async () => {
      const refund = await this.prisma.refund.findUnique({ where: { id: event.refundId } });
      if (!refund) return;
      const ctx = await this.bookingContext.load(refund.bookingId);
      if (!ctx) return;
      const { booking } = ctx;
      await this.notifications.dispatch({
        code: 'refund_processed',
        ownerId: ctx.ownerId,
        userId: booking.userId,
        email: booking.contactEmail,
        phone: booking.contactPhone,
        vars: { ...ctx.vars, refundAmount: Number(refund.amount).toFixed(2), refundId: refund.providerRefundId ?? refund.id },
        data: { bookingId: booking.id, refundId: refund.id },
        dedupeKey: `refund_processed:${refund.id}`,
      });
      await this.analytics.track('refund_processed', { bookingId: booking.id, refundId: refund.id, amount: Number(refund.amount) }, { ownerId: ctx.ownerId, userId: booking.userId });
    });
  }

  private async safely(event: string, fn: () => Promise<void>) {
    try {
      await fn();
    } catch (err) {
      this.logger.warn(`Notification handler for ${event} failed: ${(err as Error).message}`);
    }
  }
}
