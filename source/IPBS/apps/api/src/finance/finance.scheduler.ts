import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ProfitShareBilling } from './profit-share-billing.service';
import { ReconciliationService } from './reconciliation.service';
import { SubscriptionBilling } from './subscription-billing.service';

/** Background jobs of the finance domain (settlement generation lives in SettlementsService). All are idempotent. */
@Injectable()
export class FinanceScheduler {
  private readonly logger = new Logger(FinanceScheduler.name);

  constructor(
    private readonly reconciliation: ReconciliationService,
    private readonly subscriptions: SubscriptionBilling,
    private readonly profitShare: ProfitShareBilling,
  ) {}

  /**
   * Retries postings a missed event or an earlier failure left unposted (ignores payments younger than 2 minutes – their handler may
   * still be running; honours the back-off of FAILED postings; never touches LEGACY money events).
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async reconcile() {
    try {
      const r = await this.reconciliation.repair({ graceSeconds: 120 });
      if (r.collections || r.refunds || r.expenses || r.errors.length) this.logger.warn(`Reconciliation repaired ${JSON.stringify(r)}`);
    } catch (e) {
      this.logger.error(`Reconciliation job failed: ${(e as Error).message}`);
    }
  }

  @Cron('0 1 * * *')
  async billSubscriptions() {
    try {
      await this.subscriptions.run();
      await this.profitShare.run();
    } catch (e) {
      this.logger.error(`Subscription billing failed: ${(e as Error).message}`);
    }
  }
}
