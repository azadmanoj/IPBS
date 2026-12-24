import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AgreementsService } from './agreements.service';

/** Hourly housekeeping: agreement versions whose end date has passed become EXPIRED. */
@Injectable()
export class AgreementsScheduler {
  private readonly logger = new Logger(AgreementsScheduler.name);

  constructor(private readonly agreements: AgreementsService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async sweep() {
    try {
      const r = await this.agreements.sweepExpired();
      if (r.versionsExpired || r.agreementsExpired) this.logger.log(`Expired ${r.versionsExpired} version(s), ${r.agreementsExpired} agreement(s)`);
    } catch (e) {
      this.logger.error(`Agreement expiry sweep failed: ${(e as Error).message}`);
    }
  }
}
