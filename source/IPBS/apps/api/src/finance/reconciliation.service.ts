import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { fromPaise, toPaise } from '../common/utils';
import { PrismaService } from '../prisma/prisma.service';
import { FinalizationService } from './finalization.service';
import { PostingService } from './posting.service';

export interface ReconcileScope {
  ownerId?: string;
  from?: Date;
  to?: Date;
  /** Ignore payments/refunds younger than this many seconds (an in-flight event handler may still be posting them). */
  graceSeconds?: number;
}

const LIMIT = 5000;

/**
 * Safety net for the event-driven postings: finds paid bookings, processed refunds and approved expenses that lack ledger
 * postings (a missed event) and verifies the ledger's internal consistency. `repair` posts what is missing (idempotently).
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PostingService,
    private readonly finalization: FinalizationService,
  ) {}

  private cutoff(scope: ReconcileScope) {
    return scope.graceSeconds ? new Date(Date.now() - scope.graceSeconds * 1000) : undefined;
  }

  /** Eligible payments for many bookings with one query per chunk (was one query per booking). */
  private async eligibleByBooking(bookingIds: string[]) {
    const out = new Map<string, { payments: ReturnType<typeof PostingService.allocate> }>();
    for (let i = 0; i < bookingIds.length; i += 1000) {
      const rows = await this.prisma.booking.findMany({ where: { id: { in: bookingIds.slice(i, i + 1000) } }, include: { payments: true } });
      for (const b of rows) out.set(b.id, { payments: PostingService.allocate(b) });
    }
    return out;
  }

  async unposted(scope: ReconcileScope = {}) {
    const cutoff = this.cutoff(scope);
    const range = (field: 'paidAt' | 'processedAt') => ({
      ...(scope.from || scope.to || cutoff
        ? { [field]: { ...(scope.from ? { gte: scope.from } : {}), ...(scope.to ? { lt: scope.to } : {}), ...(cutoff ? { lte: cutoff } : {}) } }
        : {}),
    });

    const payments = await this.prisma.payment.findMany({
      where: {
        status: { in: ['SUCCESS', 'REFUNDED'] },
        booking: { confirmedAt: { not: null }, ...(scope.ownerId ? { ownerId: scope.ownerId } : {}) },
        transactions: { none: { kind: 'TICKET_COLLECTION' } },
        // LEGACY money events are never posted automatically (see the controlled legacy process).
        financialPostings: { none: { status: 'LEGACY' } },
        ...range('paidAt'),
      },
      select: { id: true, bookingId: true, amount: true, paidAt: true, booking: { select: { pnr: true, ownerId: true } } },
      take: LIMIT,
    });
    const collections: Array<{ paymentId: string; bookingId: string; pnr: string; ownerId: string; amount: number }> = [];
    const eligibleCache = await this.eligibleByBooking([...new Set(payments.map((p) => p.bookingId))]);
    for (const p of payments) {
      if (eligibleCache.get(p.bookingId)?.payments.some((x) => x.payment.id === p.id)) {
        collections.push({ paymentId: p.id, bookingId: p.bookingId, pnr: p.booking.pnr, ownerId: p.booking.ownerId, amount: Number(p.amount) });
      }
    }

    const refunds = await this.prisma.refund.findMany({
      where: {
        status: 'PROCESSED',
        transactions: { none: { kind: 'REFUND' } },
        financialPostings: { none: { status: 'LEGACY' } },
        ...(scope.ownerId ? { booking: { ownerId: scope.ownerId } } : {}),
        ...range('processedAt'),
      },
      select: { id: true, bookingId: true, amount: true, booking: { select: { pnr: true, ownerId: true } } },
      take: LIMIT,
    });
    const expenses = await this.prisma.expense.findMany({
      where: { status: 'APPROVED', transactions: { none: {} }, ...(scope.ownerId ? { ownerId: scope.ownerId } : {}) },
      select: { id: true, ownerId: true, amount: true },
      take: LIMIT,
    });

    return {
      collections,
      refunds: refunds.map((r) => ({ refundId: r.id, bookingId: r.bookingId, pnr: r.booking.pnr, ownerId: r.booking.ownerId, amount: Number(r.amount) })),
      expenses: expenses.map((e) => ({ expenseId: e.id, ownerId: e.ownerId, amount: Number(e.amount) })),
    };
  }

  /** The reconciliation report behind `GET /admin/finance/reconciliation`. */
  async report(scope: ReconcileScope = {}) {
    const unposted = await this.unposted(scope);
    const owner = scope.ownerId ? Prisma.sql`AND t."ownerId" = ${scope.ownerId}::uuid` : Prisma.empty;
    const ownerLedger = scope.ownerId ? Prisma.sql`WHERE "ownerId" = ${scope.ownerId}::uuid` : Prisma.empty;
    const ownerLines = scope.ownerId ? Prisma.sql`AND l."ownerId" = ${scope.ownerId}::uuid` : Prisma.empty;

    // Bookings: money paid (eligible payments) vs customer receipts in the ledger.
    const bookings = await this.prisma.booking.findMany({
      where: {
        confirmedAt: { not: null },
        ...(scope.ownerId ? { ownerId: scope.ownerId } : {}),
        ...(scope.from || scope.to ? { confirmedAt: { not: null, ...(scope.from ? { gte: scope.from } : {}), ...(scope.to ? { lt: scope.to } : {}) } } : {}),
      },
      select: { id: true, pnr: true, ownerId: true },
      orderBy: { confirmedAt: 'desc' },
      take: LIMIT,
    });
    const ids = bookings.map((b) => b.id);
    const ledgerRows = ids.length
      ? await this.prisma.$queryRaw<Array<{ bookingId: string; collected: Prisma.Decimal; reversed: bigint }>>`
          SELECT t."bookingId" AS "bookingId",
                 COALESCE(SUM(l.amount) FILTER (WHERE l.account = 'CUSTOMER_COLLECTIONS' AND l.direction = 'DEBIT' AND l.memo LIKE 'CUSTOMER_PAYMENT%'), 0) AS collected,
                 COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "FinancialTransaction" r WHERE r."reversalOfId" = t.id)) AS reversed
          FROM "FinancialTransaction" t JOIN "FinancialTransactionLine" l ON l."transactionId" = t.id
          WHERE t.kind = 'TICKET_COLLECTION' AND t."bookingId" IN (${Prisma.join(ids.map((i) => Prisma.sql`${i}::uuid`))})
          GROUP BY t."bookingId"`
      : [];
    const ledgerByBooking = new Map(ledgerRows.map((r) => [r.bookingId, r]));
    const mismatches: Array<Record<string, unknown>> = [];
    const eligible = await this.eligibleByBooking(ids);
    for (const b of bookings) {
      const payments = eligible.get(b.id)?.payments ?? [];
      const paid = payments.reduce((n, p) => n + toPaise(p.payment.amount), 0);
      const row = ledgerByBooking.get(b.id);
      if (row && Number(row.reversed) > 0) continue; // an administrator reversed the collection on purpose
      const collected = row ? toPaise(row.collected) : 0;
      if (paid !== collected) {
        mismatches.push({ type: 'BOOKING_COLLECTION', bookingId: b.id, pnr: b.pnr, ownerId: b.ownerId, paid: fromPaise(paid), ledgerCollected: fromPaise(collected), difference: fromPaise(paid - collected) });
      }
    }

    // Refunds: processed refund amount vs customer payouts in the ledger.
    const refundRows = await this.prisma.$queryRaw<Array<{ refundId: string; bookingId: string; pnr: string; ownerId: string; amount: Prisma.Decimal; posted: Prisma.Decimal }>>`
      SELECT r.id AS "refundId", r."bookingId", b.pnr, b."ownerId", r.amount,
             COALESCE((SELECT SUM(l.amount) FROM "FinancialTransaction" t JOIN "FinancialTransactionLine" l ON l."transactionId" = t.id
                       WHERE t."refundId" = r.id AND t.kind = 'REFUND' AND l.account = 'CUSTOMER_COLLECTIONS' AND l.direction = 'CREDIT' AND l.memo LIKE 'REFUND_PAYOUT%'
                         AND NOT EXISTS (SELECT 1 FROM "FinancialTransaction" x WHERE x."reversalOfId" = t.id)), 0) AS posted
      FROM "Refund" r JOIN "Booking" b ON b.id = r."bookingId"
      WHERE r.status = 'PROCESSED' ${scope.ownerId ? Prisma.sql`AND b."ownerId" = ${scope.ownerId}::uuid` : Prisma.empty}
        AND EXISTS (SELECT 1 FROM "FinancialTransaction" t WHERE t."refundId" = r.id AND t.kind = 'REFUND')
      LIMIT ${LIMIT}`;
    for (const r of refundRows) {
      if (toPaise(r.amount) !== toPaise(r.posted)) {
        mismatches.push({ type: 'REFUND', refundId: r.refundId, bookingId: r.bookingId, pnr: r.pnr, ownerId: r.ownerId, refunded: Number(r.amount), ledgerRefunded: Number(r.posted), difference: fromPaise(toPaise(r.amount) - toPaise(r.posted)) });
      }
    }

    // Owner statements: sum of statement rows = last running balance = sum of OWNER_PAYABLE lines.
    const owners = await this.prisma.$queryRaw<Array<{ ownerId: string; entries: bigint; statementSum: Prisma.Decimal; lastBalance: Prisma.Decimal; linesSum: Prisma.Decimal }>>`
      WITH led AS (SELECT "ownerId", SUM(amount) AS s, COUNT(*) AS n FROM "OwnerLedger" ${ownerLedger} GROUP BY "ownerId"),
           last AS (SELECT DISTINCT ON ("ownerId") "ownerId", "balanceAfter" FROM "OwnerLedger" ${ownerLedger} ORDER BY "ownerId", "createdAt" DESC, id DESC),
           ln AS (SELECT l."ownerId", SUM(CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END) AS s
                  FROM "FinancialTransactionLine" l WHERE l.account = 'OWNER_PAYABLE' AND l."ownerId" IS NOT NULL ${ownerLines} GROUP BY l."ownerId")
      SELECT COALESCE(led."ownerId", ln."ownerId") AS "ownerId", COALESCE(led.n, 0) AS entries, COALESCE(led.s, 0) AS "statementSum",
             COALESCE(last."balanceAfter", 0) AS "lastBalance", COALESCE(ln.s, 0) AS "linesSum"
      FROM led FULL JOIN ln ON ln."ownerId" = led."ownerId" LEFT JOIN last ON last."ownerId" = COALESCE(led."ownerId", ln."ownerId")`;
    const ownerBalances = owners.map((o) => {
      const statementSum = toPaise(o.statementSum);
      const lastBalance = toPaise(o.lastBalance);
      const linesSum = toPaise(o.linesSum);
      return { ownerId: o.ownerId, entries: Number(o.entries), statementSum: fromPaise(statementSum), lastBalance: fromPaise(lastBalance), linesSum: fromPaise(linesSum), ok: statementSum === lastBalance && lastBalance === linesSum };
    });
    for (const o of ownerBalances.filter((x) => !x.ok)) mismatches.push({ type: 'OWNER_BALANCE', ...o });

    const chain = await this.prisma.$queryRaw<Array<{ ownerId: string; breaks: bigint }>>`
      SELECT "ownerId", COUNT(*) AS breaks FROM (
        SELECT "ownerId", amount, "balanceAfter", COALESCE(LAG("balanceAfter") OVER (PARTITION BY "ownerId" ORDER BY "createdAt", id), 0) AS prev
        FROM "OwnerLedger" ${ownerLedger}) x
      WHERE prev + amount <> "balanceAfter" GROUP BY "ownerId"`;
    for (const c of chain) mismatches.push({ type: 'OWNER_BALANCE_CHAIN', ownerId: c.ownerId, breaks: Number(c.breaks) });

    const unbalanced = await this.prisma.$queryRaw<Array<{ id: string; debit: Prisma.Decimal; credit: Prisma.Decimal }>>`
      SELECT t.id, SUM(l.amount) FILTER (WHERE l.direction = 'DEBIT') AS debit, SUM(l.amount) FILTER (WHERE l.direction = 'CREDIT') AS credit
      FROM "FinancialTransaction" t JOIN "FinancialTransactionLine" l ON l."transactionId" = t.id
      WHERE true ${owner}
      GROUP BY t.id HAVING COALESCE(SUM(l.amount) FILTER (WHERE l.direction = 'DEBIT'), 0) <> COALESCE(SUM(l.amount) FILTER (WHERE l.direction = 'CREDIT'), 0)
      LIMIT 100`;
    for (const u of unbalanced) mismatches.push({ type: 'UNBALANCED_TRANSACTION', transactionId: u.id, debit: Number(u.debit), credit: Number(u.credit) });

    const failed = await this.prisma.financialPosting.findMany({
      where: { status: 'FAILED', ...(scope.ownerId ? { ownerId: scope.ownerId } : {}) },
      orderBy: { updatedAt: 'desc' }, take: 200,
      select: { id: true, kind: true, ownerId: true, bookingId: true, paymentId: true, refundId: true, failureCode: true, failureMessage: true, attempts: true, nextRetryAt: true, booking: { select: { pnr: true } } },
    });
    const legacy = await this.prisma.financialPosting.groupBy({ by: ['kind'], where: { status: 'LEGACY', ...(scope.ownerId ? { ownerId: scope.ownerId } : {}) }, _count: true });
    const unpostedCount = unposted.collections.length + unposted.refunds.length + unposted.expenses.length;
    return {
      generatedAt: new Date(),
      ok: mismatches.length === 0 && unpostedCount === 0,
      summary: {
        bookingsChecked: bookings.length,
        refundsChecked: refundRows.length,
        ownersChecked: ownerBalances.length,
        unposted: { collections: unposted.collections.length, refunds: unposted.refunds.length, expenses: unposted.expenses.length },
        failedPostings: failed.length,
        legacyExcluded: Object.fromEntries(legacy.map((l) => [l.kind, l._count])),
        mismatches: mismatches.length,
      },
      unposted,
      failedPostings: failed.map((f) => ({ ...f, pnr: f.booking?.pnr ?? null, booking: undefined })),
      mismatches,
      ownerBalances,
    };
  }

  /**
   * Retries every missing collection / refund / expense posting (idempotent). Collections and refunds go through the
   * finalisation layer, so failures stay recorded (with back-off) instead of being lost; LEGACY events are never touched.
   */
  async repair(scope: ReconcileScope = {}, opts: { force?: boolean } = {}) {
    const found = await this.unposted(scope);
    const result = { collections: 0, refunds: 0, expenses: 0, failed: 0, errors: [] as Array<{ type: string; id: string; error: string }> };
    const outcome = async (type: string, id: string, counter: 'collections' | 'refunds', fn: () => Promise<{ status: string; failureMessage?: string | null }>) => {
      try {
        const r = await fn();
        if (r.status === 'POSTED') result[counter] += 1;
        if (r.status === 'FAILED') {
          result.failed += 1;
          result.errors.push({ type, id, error: r.failureMessage ?? 'failed' });
        }
      } catch (e) {
        result.errors.push({ type, id, error: (e as Error).message });
      }
    };
    const run = { respectBackoff: !opts.force, force: opts.force };
    for (const c of found.collections) await outcome('collection', c.paymentId, 'collections', () => this.finalization.finalizeCollection(c.paymentId, run));
    for (const r of found.refunds) await outcome('refund', r.refundId, 'refunds', () => this.finalization.finalizeRefund(r.refundId, run));
    for (const e of found.expenses) {
      try {
        if ((await this.posting.postExpense(e.expenseId)).created) result.expenses += 1;
      } catch (err) {
        this.logger.error(`Reconciliation could not post expense ${e.expenseId}: ${(err as Error).message}`);
        result.errors.push({ type: 'expense', id: e.expenseId, error: (err as Error).message });
      }
    }
    return result;
  }
}
