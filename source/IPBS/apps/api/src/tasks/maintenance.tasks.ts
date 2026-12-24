import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BookingsService } from '../bookings/bookings.service';
import { SeatsService } from '../seats/seats.service';

/** Background housekeeping: frees lapsed seat holds, expires unpaid bookings, completes finished journeys. */
@Injectable()
export class MaintenanceTasks {
  private readonly logger = new Logger(MaintenanceTasks.name);

  constructor(
    private readonly seats: SeatsService,
    private readonly bookings: BookingsService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async run() {
    try {
      await this.bookings.expirePendingBookings();
      await this.seats.releaseExpiredLocks();
      await this.bookings.completeFinishedBookings();
    } catch (err) {
      this.logger.error(`Maintenance run failed: ${(err as Error).message}`);
    }
  }
}
