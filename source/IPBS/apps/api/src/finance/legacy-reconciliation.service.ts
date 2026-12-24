import { BadRequestException, Injectable } from '@nestjs/common';
import { FinancialPostingStatus, Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { ownerFilter } from '../common/owner-scope';
import { toPaise, fromPaise } from '../common/utils';
import { AuditService } from '../platform/audit/audit.module';
import { CommissionCalculator } from '../owners/commission.contract';
import { PrismaService } from '../prisma/prisma.service';
import { FinalizationService } from './finalization.service';

export interface ReleaseInput {
  ownerId: string;
  from?: string;
  to?: string;
  limit?: number;
  dryRun?: boolean;
  confirm?: boolean;
  reason?: string;
}

const MAX = 5000;

/**
 * Historical money events (marked LEGACY by the migration) are never posted automatically. This service
 *  - reports on them WITHOUT writing anything (what would be charged under the approved agreements, and why some cannot be), and
 *  - releases a bounded, owner-specific batch into normal posting only on an explicit, confirmed, audited request.
 * It never creates or edits agreements: records whose period has no approved agreement stay LEGACY (or FAILED with the reason).
 */
@Injectable()
export class LegacyReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly calculator: CommissionCalculator,
    private readonly finalization: FinalizationService,
    private readonly audit: AuditService,
  ) {}

  private bookingSelect = {
    pnr: true, tripId: true, confirmedAt: true, currency: true, baseFare: true, discount: true, totalAmount: true, convenienceFee: true, ownerId: true,
    _count: { select: { passengers: true } },
  } satisfies Prisma.BookingSelect;

  /** Dry run. Read-only. */
  async report(user: AuthUser, q: { ownerId?: string; limit?: number }) {
    const ownerId = ownerFilter(user, q.ownerId);
    const limit = Math.min(q.limit ?? 1000, MAX);
    const where = { status: 'LEGACY' as FinancialPostingStatus, ...(ownerId ? { ownerId } : {}) };
    const [collections, refundsAgg, totalCollections, placeholder] = await Promise.all([
      this.prisma.financialPosting.findMany({ where: { ...where, kind: 'COLLECTION' }, orderBy: { createdAt: 'asc' }, take: limit, select: { id: true, ownerId: true, payment: { select: { amount: true, method: true } }, booking: { select: this.bookingSelect } } }),
      this.prisma.refund.aggregate({ where: { financialPostings: { some: { ...where, kind: 'REFUND' } } }, _sum: { amount: true }, _count: true }),
      this.prisma.financialPosting.count({ where: { ...where, kind: 'COLLECTION' } }),
      this.prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM "FinancialTransaction" WHERE snapshot->'commissionResult'->'snapshot'->>'placeholder' = 'true'`,
    ]);

    type Group = { ownerId: string; payments: number; amountPaid: number; wouldBePosted: number; expectedCommission: number; expectedCommissionTax: number; blocked: Record<string, number>; firstConfirmedAt: Date | null; lastConfirmedAt: Date | null };
    const groups = new Map<string, Group>();
    const owners = new Map<string, string>();
    for (const c of collections) {
      const b = c.booking;
      if (!b) continue;
      const key = b.ownerId;
      const g = groups.get(key) ?? { ownerId: key, payments: 0, amountPaid: 0, wouldBePosted: 0, expectedCommission: 0, expectedCommissionTax: 0, blocked: {}, firstConfirmedAt: null, lastConfirmedAt: null };
      groups.set(key, g);
      g.payments += 1;
      g.amountPaid += toPaise(c.payment?.amount ?? 0);
      if (b.confirmedAt) {
        g.firstConfirmedAt = !g.firstConfirmedAt || b.confirmedAt < g.firstConfirmedAt ? b.confirmedAt : g.firstConfirmedAt;
        g.lastConfirmedAt = !g.lastConfirmedAt || b.confirmedAt > g.lastConfirmedAt ? b.confirmedAt : g.lastConfirmedAt;
      }
      try {
        const r = await this.calculator.calculate({
          bookingId: c.id, ownerId: b.ownerId, tripId: b.tripId, at: b.confirmedAt ?? new Date(), currency: b.currency, ticketCount: b._count.passengers,
          ticketFareTotal: Number(b.baseFare), discountTotal: Number(b.discount), bookingTotal: Number(b.totalAmount), convenienceFee: Number(b.convenienceFee),
        });
        g.wouldBePosted += 1;
        g.expectedCommission += toPaise(r.total);
        g.expectedCommissionTax += toPaise(r.totalTax);
      } catch (e) {
        const code = (e as { response?: { code?: string } }).response?.code ?? 'UNEXPECTED_ERROR';
        g.blocked[code] = (g.blocked[code] ?? 0) + 1;
      }
    }
    const ids = [...groups.keys()];
    for (const o of await this.prisma.busOwner.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true } })) owners.set(o.id, o.displayName);

    return {
      generatedAt: new Date(),
      dryRun: true,
      note: 'Nothing was posted or changed. Legacy money events are only posted by an explicit, confirmed release for one owner (POST /admin/finance/legacy/release).',
      totals: {
        legacyCollections: totalCollections, examined: collections.length, truncated: totalCollections > collections.length,
        legacyRefunds: refundsAgg._count, legacyRefundAmount: Number(refundsAgg._sum.amount ?? 0),
        placeholderEraTransactions: Number(placeholder[0]?.n ?? 0),
      },
      owners: [...groups.values()].map((g) => ({
        ownerId: g.ownerId, ownerName: owners.get(g.ownerId) ?? null, payments: g.payments, amountPaid: fromPaise(g.amountPaid), wouldPostCleanly: g.wouldBePosted,
        blockedByReason: g.blocked, expectedCommission: fromPaise(g.expectedCommission), expectedCommissionTax: fromPaise(g.expectedCommissionTax),
        firstConfirmedAt: g.firstConfirmedAt, lastConfirmedAt: g.lastConfirmedAt,
      })),
    };
  }

  /** Controlled release of a bounded batch of one owner's legacy records into normal posting. */
  async release(user: AuthUser, input: ReleaseInput) {
    const dryRun = input.dryRun !== false;
    const limit = Math.min(input.limit ?? 100, 500);
    const range = {
      ...(input.from ? { gte: new Date(`${input.from}T00:00:00.000Z`) } : {}),
      ...(input.to ? { lt: new Date(new Date(`${input.to}T00:00:00.000Z`).getTime() + 86_400_000) } : {}),
    };
    const rows = await this.prisma.financialPosting.findMany({
      where: { status: 'LEGACY', kind: 'COLLECTION', ownerId: input.ownerId, ...(Object.keys(range).length ? { booking: { confirmedAt: range } } : {}) },
      orderBy: { booking: { confirmedAt: 'asc' } }, take: limit, select: { id: true, paymentId: true, bookingId: true, booking: { select: { pnr: true } } },
    });
    if (dryRun) return { dryRun: true, selected: rows.length, limit, sample: rows.slice(0, 10).map((r) => r.booking?.pnr), note: 'No changes made. Repeat with dryRun=false, confirm=true and a reason to post these records.' };
    if (input.confirm !== true) throw new BadRequestException({ code: 'CONFIRMATION_REQUIRED', message: 'Set confirm=true to post legacy records.' });
    if (!input.reason || input.reason.trim().length < 10) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'A reason of at least 10 characters is required.' });

    const result = { selected: rows.length, posted: 0, failed: 0, refundsPosted: 0, refundsFailed: 0, failures: [] as Array<{ pnr: string | undefined; code: string | null | undefined }> };
    for (const r of rows) {
      await this.prisma.financialPosting.updateMany({ where: { id: r.id, status: 'LEGACY' }, data: { status: 'PENDING', note: `Released from legacy by ${user.id}: ${input.reason}` } });
      const out = await this.finalization.finalizeCollection(r.paymentId!, { releaseLegacy: true, force: true });
      if (out.status === 'POSTED') result.posted += 1;
      else if (out.status === 'FAILED') { result.failed += 1; result.failures.push({ pnr: r.booking?.pnr, code: out.failureCode }); }
      const refunds = await this.prisma.financialPosting.findMany({ where: { status: 'LEGACY', kind: 'REFUND', paymentId: r.paymentId }, select: { id: true, refundId: true } });
      for (const rf of refunds) {
        await this.prisma.financialPosting.updateMany({ where: { id: rf.id, status: 'LEGACY' }, data: { status: 'PENDING', note: `Released from legacy by ${user.id}: ${input.reason}` } });
        const o = await this.finalization.finalizeRefund(rf.refundId!, { releaseLegacy: true, force: true });
        if (o.status === 'POSTED') result.refundsPosted += 1;
        else if (o.status === 'FAILED') result.refundsFailed += 1;
      }
    }
    await this.audit.log({ actor: user, action: 'FINANCE_LEGACY_RELEASED', entityType: 'FinancialPosting', ownerId: input.ownerId, after: { ...result, from: input.from, to: input.to }, reason: input.reason });
    return { dryRun: false, ...result };
  }
}
