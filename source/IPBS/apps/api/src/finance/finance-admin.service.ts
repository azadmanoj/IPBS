import { ConflictException, Injectable } from '@nestjs/common';
import { AuthUser } from '../common/decorators';
import { ownerFilter } from '../common/owner-scope';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { AdjustmentDto } from './dto/ledger.dto';
import { dayRange } from './finance.types';
import { LedgerService } from './ledger.service';
import { PostingService } from './posting.service';
import { ReconciliationService } from './reconciliation.service';
import { SubscriptionBilling } from './subscription-billing.service';

const DETAIL_CAP = 200;

/** Sensitive manual operations on the ledger – always with a reason, always audited. */
@Injectable()
export class FinanceAdminService {
  constructor(
    private readonly posting: PostingService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly reconciliation: ReconciliationService,
    private readonly subscriptions: SubscriptionBilling,
    private readonly engine: ConfigEngine,
  ) {}

  private async scope(q: { ownerId?: string; from?: string; to?: string }) {
    const r = dayRange(q.from, q.to, await this.engine.get('platform.timezone', { ownerId: q.ownerId }));
    return { ownerId: q.ownerId, from: r.gte, to: r.lt };
  }

  async adjust(user: AuthUser, dto: AdjustmentDto) {
    // Adjustments normally go through the maker-checker workflow (POST /admin/reconciliation/adjustment-requests).
    if (!(await this.engine.get('finance.direct_adjustments_enabled'))) {
      throw new ConflictException({ code: 'DIRECT_ADJUSTMENT_DISABLED', message: 'Direct adjustments are disabled: request the adjustment so an independent approver can post it.' });
    }
    const ownerId = ownerFilter(user, dto.ownerId)!;
    const key = dto.idempotencyKey ? `adjustment:client:${ownerId}:${dto.idempotencyKey}` : undefined;
    const r = await this.posting.postAdjustment({ ...dto, ownerId, actor: user, key });
    if (r.created) {
      await this.audit.log({
        actor: user,
        action: 'FINANCE_ADJUSTMENT_POSTED',
        entityType: 'FinancialTransaction',
        entityId: r.transaction.id,
        ownerId,
        after: { direction: dto.direction, amount: dto.amount },
        reason: dto.reason,
      });
    }
    return { transactionId: r.transaction.id, created: r.created, kind: r.transaction.kind };
  }

  async reverse(user: AuthUser, transactionId: string, reason: string) {
    const r = await this.ledger.reverse(transactionId, reason, user, { allowedOwnerId: user.ownerId ?? undefined });
    return { transactionId: r.transaction.id, reversalOf: transactionId, created: r.created };
  }

  /** The summary counts are exact; the detail lists are capped (the exceptions list and repair work from the full data). */
  async reconcile(user: AuthUser, q: { ownerId?: string; from?: string; to?: string }) {
    const r = await this.reconciliation.report(await this.scope({ ...q, ownerId: ownerFilter(user, q.ownerId) }));
    const cap = <T>(rows: T[]) => rows.slice(0, DETAIL_CAP);
    const truncated = r.unposted.collections.length > DETAIL_CAP || r.unposted.refunds.length > DETAIL_CAP || r.unposted.expenses.length > DETAIL_CAP || r.mismatches.length > DETAIL_CAP || r.failedPostings.length > DETAIL_CAP;
    return {
      ...r,
      truncated,
      detailLimit: DETAIL_CAP,
      unposted: { collections: cap(r.unposted.collections), refunds: cap(r.unposted.refunds), expenses: cap(r.unposted.expenses) },
      failedPostings: cap(r.failedPostings),
      mismatches: cap(r.mismatches),
      ownerBalances: cap(r.ownerBalances),
    };
  }

  async runRepair(q: { ownerId?: string; from?: string; to?: string }) {
    return this.reconciliation.repair(await this.scope(q), { force: true }); // a manual run retries now, ignoring back-off
  }

  async runSubscriptions(at?: Date) {
    return this.subscriptions.run(at);
  }
}
