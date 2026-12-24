import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BookingContextService } from '../integrations/booking-context.service';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from './notifications.service';

/** Longest look-ahead the `notification.boarding_reminder_hours` key allows. */
const MAX_LOOKAHEAD_HOURS = 72;

@Injectable()
export class BoardingReminderService {
  private readonly logger = new Logger(BoardingReminderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ConfigEngine,
    private readonly notifications: NotificationsService,
    private readonly bookingContext: BookingContextService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async scheduled() {
    try {
      const res = await this.run();
      if (res.sent) this.logger.log(`Boarding reminders sent: ${res.sent}`);
    } catch (err) {
      this.logger.error(`Boarding reminder run failed: ${(err as Error).message}`);
    }
  }

  /** Idempotent: each booking is reminded once (claimed atomically by a marker in Notification.data). */
  async run(now = new Date()): Promise<{ candidates: number; sent: number }> {
    const candidates = await this.prisma.booking.findMany({
      where: { status: 'CONFIRMED', trip: { departureTime: { gt: now, lte: new Date(now.getTime() + MAX_LOOKAHEAD_HOURS * 3_600_000) } } },
      select: { id: true, ownerId: true, trip: { select: { departureTime: true } } },
      orderBy: { trip: { departureTime: 'asc' } },
      take: 2000,
    });
    const hoursByOwner = new Map<string, number>();
    let sent = 0;
    for (const c of candidates) {
      if (!hoursByOwner.has(c.ownerId)) {
        hoursByOwner.set(c.ownerId, Number(await this.engine.get('notification.boarding_reminder_hours', { ownerId: c.ownerId })));
      }
      const hours = hoursByOwner.get(c.ownerId)!;
      if (hours <= 0 || c.trip.departureTime.getTime() - now.getTime() > hours * 3_600_000) continue;
      try {
        if (await this.remind(c.id, hours)) sent += 1;
      } catch (err) {
        this.logger.error(`Boarding reminder for booking ${c.id} failed: ${(err as Error).message}`);
      }
    }
    return { candidates: candidates.length, sent };
  }

  private async remind(bookingId: string, hours: number): Promise<boolean> {
    const ctx = await this.bookingContext.load(bookingId);
    if (!ctx || ctx.booking.status !== 'CONFIRMED') return false;
    const { booking } = ctx;
    const res = await this.notifications.dispatch({
      code: 'boarding_reminder',
      ownerId: ctx.ownerId,
      userId: booking.userId,
      email: booking.contactEmail,
      phone: booking.contactPhone,
      vars: { ...ctx.vars, hours },
      data: { bookingId },
      dedupeKey: `boarding_reminder:${bookingId}`,
    });
    return !res.duplicate;
  }
}
