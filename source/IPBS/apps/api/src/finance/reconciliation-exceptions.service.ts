import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { AdjustmentRequest, Prisma, ReconciliationException } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { assertOwnerAccess, isPlatformUser, ownerFilter } from '../common/owner-scope';
import { toPaise } from '../common/utils';
import { IntegrationRegistry } from '../integrations/integration.registry';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { AdjustmentRequestDto, AdjustmentRequestQuery, ExceptionQuery } from './dto/reconciliation.dto';
import { PostingService } from './posting.service';
import { ReconciliationService } from './reconciliation.service';

type Severity = 'HIGH' | 'MEDIUM' | 'LOW';

interface Detected {
  fingerprint: string;
  kind: string;
  severity: Severity;
  ownerId?: string | null;
  bookingId?: string | null;
  paymentId?: string | null;
  refundId?: string | null;
  settlementId?: string | null;
  transactionId?: string | null;
  expected?: number | null;
  actual?: number | null;
  message: string;
  details?: Record<string, unknown>;
}

export interface ScanOptions {
  ownerId?: string;
  /** Also ask the gateway about recent successful online payments (slower; gateways without a remote record are skipped). */
  provider?: boolean;
}

const LIMIT = 2000;
const D = (v: Prisma.Decimal | number | null | undefined) => (v === null || v === undefined ? null : Number(v.toString()));

/**
 * Compares payments, bookings, refunds, the ledger and settlements, and records every disagreement as a ReconciliationException
 * (one row per distinct problem, however often it is seen). Exceptions are never "fixed" by editing finalised entries: they are
 * cleared by the normal repair path (re-posting what is missing), by an adjustment that an independent approver accepts, by a
 * documented waiver, or they clear themselves once the underlying records agree again.
 */
@Injectable()
export class ReconciliationExceptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly recon: ReconciliationService,
    private readonly posting: PostingService,
    private readonly engine: ConfigEngine,
    private readonly audit: AuditService,
    private readonly registry: IntegrationRegistry,
  ) {}

  // ───────────────────────── Detection ─────────────────────────

  private async ledgerChecks(ownerId?: string): Promise<Detected[]> {
    const report = await this.recon.report({ ownerId, graceSeconds: 60 });
    const out: Detected[] = [];
    // Bookings that pre-date financial finalisation are LEGACY by design (never posted automatically): one summary line per owner
    // pointing at the controlled legacy process, instead of one exception per historical booking.
    const legacyBookings = new Set(
      (await this.prisma.financialPosting.findMany({ where: { kind: 'COLLECTION', status: 'LEGACY', ...(ownerId ? { ownerId } : {}) }, select: { bookingId: true }, take: 100_000 })).map((l) => l.bookingId).filter((b): b is string => !!b),
    );
    const legacyByOwner = new Map<string, { count: number; paid: number }>();
    for (const m of report.mismatches as Array<Record<string, any>>) {
      if (m.type === 'BOOKING_COLLECTION' && legacyBookings.has(m.bookingId)) {
        const cur = legacyByOwner.get(m.ownerId) ?? { count: 0, paid: 0 };
        cur.count += 1;
        cur.paid += Math.round(Number(m.paid) * 100);
        legacyByOwner.set(m.ownerId, cur);
        continue;
      }
      switch (m.type) {
        case 'BOOKING_COLLECTION':
          out.push({ fingerprint: `ledger-collection:${m.bookingId}`, kind: 'LEDGER_COLLECTION_MISMATCH', severity: 'HIGH', ownerId: m.ownerId, bookingId: m.bookingId, expected: m.paid, actual: m.ledgerCollected, message: `Booking ${m.pnr}: customers paid ${m.paid} but the ledger shows ${m.ledgerCollected} collected.` });
          break;
        case 'REFUND':
          out.push({ fingerprint: `ledger-refund:${m.refundId}`, kind: 'LEDGER_REFUND_MISMATCH', severity: 'HIGH', ownerId: m.ownerId, bookingId: m.bookingId, refundId: m.refundId, expected: m.refunded, actual: m.ledgerRefunded, message: `Booking ${m.pnr}: refunded ${m.refunded} but the ledger shows ${m.ledgerRefunded} paid out.` });
          break;
        case 'OWNER_BALANCE':
          out.push({ fingerprint: `owner-balance:${m.ownerId}`, kind: 'OWNER_BALANCE_MISMATCH', severity: 'HIGH', ownerId: m.ownerId, expected: m.statementSum, actual: m.linesSum, message: 'The owner statement does not agree with the owner payable account.', details: m });
          break;
        case 'OWNER_BALANCE_CHAIN':
          out.push({ fingerprint: `owner-chain:${m.ownerId}`, kind: 'OWNER_BALANCE_CHAIN_BREAK', severity: 'HIGH', ownerId: m.ownerId, message: `${m.breaks} running-balance break(s) in the owner statement.`, details: m });
          break;
        case 'UNBALANCED_TRANSACTION':
          out.push({ fingerprint: `unbalanced:${m.transactionId}`, kind: 'UNBALANCED_TRANSACTION', severity: 'HIGH', transactionId: m.transactionId, expected: m.debit, actual: m.credit, message: 'A ledger transaction does not balance (debits ≠ credits).' });
          break;
      }
    }
    for (const [owner, l] of legacyByOwner) {
      out.push({ fingerprint: `legacy-collections:${owner}`, kind: 'LEGACY_UNPOSTED_COLLECTIONS', severity: 'LOW', ownerId: owner, expected: l.paid / 100, actual: 0, message: `${l.count} historical booking(s) (${l.paid / 100} paid) pre-date financial finalisation and are not in the ledger. They are released only through the controlled legacy process (Finance → Legacy reconciliation); nothing is posted automatically.`, details: { bookings: l.count } });
    }
    for (const c of report.unposted.collections) out.push({ fingerprint: `unposted-collection:${c.paymentId}`, kind: 'PAYMENT_NOT_POSTED', severity: 'MEDIUM', ownerId: c.ownerId, bookingId: c.bookingId, paymentId: c.paymentId, actual: c.amount, message: `Payment for ${c.pnr} (${c.amount}) has no ledger posting. Run repair.` });
    for (const r of report.unposted.refunds) out.push({ fingerprint: `unposted-refund:${r.refundId}`, kind: 'REFUND_NOT_POSTED', severity: 'MEDIUM', ownerId: r.ownerId, bookingId: r.bookingId, refundId: r.refundId, actual: r.amount, message: `Processed refund for ${r.pnr} (${r.amount}) has no ledger posting. Run repair.` });
    for (const e of report.unposted.expenses) out.push({ fingerprint: `unposted-expense:${e.expenseId}`, kind: 'EXPENSE_NOT_POSTED', severity: 'LOW', ownerId: e.ownerId, actual: e.amount, message: `Approved expense (${e.amount}) has no ledger posting. Run repair.` });
    for (const f of report.failedPostings as Array<Record<string, any>>) {
      out.push({ fingerprint: `posting-failed:${f.id}`, kind: 'POSTING_FAILED', severity: 'HIGH', ownerId: f.ownerId, bookingId: f.bookingId, paymentId: f.paymentId, refundId: f.refundId, message: `${f.kind} posting failed (${f.failureCode ?? 'error'}): ${f.failureMessage ?? ''}`.trim(), details: { attempts: f.attempts, nextRetryAt: f.nextRetryAt } });
    }
    return out;
  }

  private async paymentChecks(ownerId?: string): Promise<Detected[]> {
    const out: Detected[] = [];
    const [windowH, pendingH] = await Promise.all([this.engine.get('payment.recheck_window_hours'), this.engine.get('payment.refund_pending_alert_hours')]);
    const now = Date.now();
    const bookingOwner = ownerId ? { booking: { ownerId } } : {};

    // Payment started, never confirmed, and past the window in which the gateway is still asked about it.
    const stale = await this.prisma.payment.findMany({
      where: { status: 'CREATED', provider: { not: 'offline' }, createdAt: { lt: new Date(now - windowH * 3_600_000) }, ...bookingOwner },
      select: { id: true, bookingId: true, amount: true, provider: true, booking: { select: { pnr: true, ownerId: true } } },
      take: LIMIT,
    });
    for (const p of stale) out.push({ fingerprint: `payment-stale:${p.id}`, kind: 'PAYMENT_NEVER_CONFIRMED', severity: 'LOW', ownerId: p.booking.ownerId, bookingId: p.bookingId, paymentId: p.id, actual: D(p.amount), message: `Payment for ${p.booking.pnr} was started but never confirmed or failed (${p.provider}).` });

    // Money received but the booking is not confirmed and nothing was refunded.
    const paidNotConfirmed = await this.prisma.payment.findMany({
      where: { status: 'SUCCESS', booking: { status: { in: ['PENDING', 'EXPIRED', 'FAILED'] }, ...(ownerId ? { ownerId } : {}) }, refunds: { none: { status: { in: ['PENDING', 'PROCESSED'] } } } },
      select: { id: true, bookingId: true, amount: true, booking: { select: { pnr: true, ownerId: true, status: true } } },
      take: LIMIT,
    });
    for (const p of paidNotConfirmed) out.push({ fingerprint: `paid-not-confirmed:${p.id}`, kind: 'PAID_BOOKING_NOT_CONFIRMED', severity: 'HIGH', ownerId: p.booking.ownerId, bookingId: p.bookingId, paymentId: p.id, actual: D(p.amount), message: `Payment of ${p.amount} succeeded but booking ${p.booking.pnr} is ${p.booking.status} and no refund exists.` });

    // Confirmed bookings with no successful payment at all.
    const unpaid = await this.prisma.booking.findMany({
      where: { status: { in: ['CONFIRMED', 'COMPLETED'] }, confirmedAt: { not: null }, payments: { none: { status: { in: ['SUCCESS', 'REFUNDED'] } } }, ...(ownerId ? { ownerId } : {}) },
      select: { id: true, pnr: true, ownerId: true, totalAmount: true },
      take: LIMIT,
    });
    for (const b of unpaid) out.push({ fingerprint: `confirmed-unpaid:${b.id}`, kind: 'CONFIRMED_BOOKING_NO_PAYMENT', severity: 'HIGH', ownerId: b.ownerId, bookingId: b.id, expected: D(b.totalAmount), actual: 0, message: `Booking ${b.pnr} is confirmed but has no successful payment.` });

    // Customer paid more than the booking is worth (a duplicate payment that was not refunded).
    const overpaid = await this.prisma.$queryRaw<Array<{ id: string; pnr: string; ownerId: string; total: Prisma.Decimal; paid: Prisma.Decimal; refunded: Prisma.Decimal }>>(Prisma.sql`
      SELECT b.id, b.pnr, b."ownerId", b."totalAmount" AS total,
             COALESCE((SELECT SUM(p.amount) FROM "Payment" p WHERE p."bookingId" = b.id AND p.status IN ('SUCCESS', 'REFUNDED')), 0) AS paid,
             COALESCE((SELECT SUM(r.amount) FROM "Refund" r WHERE r."bookingId" = b.id AND r.status IN ('PENDING', 'PROCESSED')), 0) AS refunded
      FROM "Booking" b
      WHERE b.status IN ('CONFIRMED', 'COMPLETED') ${ownerId ? Prisma.sql`AND b."ownerId" = ${ownerId}::uuid` : Prisma.empty}
        AND (SELECT COUNT(*) FROM "Payment" p WHERE p."bookingId" = b.id AND p.status IN ('SUCCESS', 'REFUNDED')) > 1
      LIMIT ${LIMIT}`);
    for (const b of overpaid) {
      const net = toPaise(b.paid) - toPaise(b.refunded);
      if (net > toPaise(b.total)) out.push({ fingerprint: `duplicate-payment:${b.id}`, kind: 'DUPLICATE_PAYMENT', severity: 'HIGH', ownerId: b.ownerId, bookingId: b.id, expected: D(b.total), actual: net / 100, message: `Booking ${b.pnr}: customers net-paid ${net / 100} for a ${D(b.total)} booking – a duplicate payment is not refunded.` });
    }

    // Refunds above what was paid.
    const overRefunded = await this.prisma.$queryRaw<Array<{ id: string; bookingId: string; ownerId: string; amount: Prisma.Decimal; refunded: Prisma.Decimal }>>(Prisma.sql`
      SELECT p.id, p."bookingId", b."ownerId", p.amount, SUM(r.amount) AS refunded
      FROM "Payment" p JOIN "Refund" r ON r."paymentId" = p.id AND r.status IN ('PENDING', 'PROCESSED') JOIN "Booking" b ON b.id = p."bookingId"
      ${ownerId ? Prisma.sql`WHERE b."ownerId" = ${ownerId}::uuid` : Prisma.empty}
      GROUP BY p.id, p."bookingId", b."ownerId", p.amount HAVING SUM(r.amount) > p.amount`);
    for (const p of overRefunded) out.push({ fingerprint: `over-refunded:${p.id}`, kind: 'REFUND_EXCEEDS_PAYMENT', severity: 'HIGH', ownerId: p.ownerId, bookingId: p.bookingId, paymentId: p.id, expected: D(p.amount), actual: D(p.refunded), message: `Refunds (${D(p.refunded)}) exceed the payment (${D(p.amount)}).` });

    // Refunds that are stuck, or failed and still owed to the customer.
    const refunds = await this.prisma.refund.findMany({
      where: { OR: [{ status: 'FAILED' }, { status: 'PENDING', createdAt: { lt: new Date(now - pendingH * 3_600_000) } }], ...bookingOwner },
      select: { id: true, status: true, amount: true, bookingId: true, failureReason: true, payment: { select: { provider: true } }, booking: { select: { pnr: true, ownerId: true } } },
      take: LIMIT,
    });
    for (const r of refunds) {
      out.push({
        fingerprint: `refund-${r.status.toLowerCase()}:${r.id}`, kind: r.status === 'FAILED' ? 'REFUND_FAILED' : 'REFUND_STUCK_PENDING', severity: 'HIGH', ownerId: r.booking.ownerId, bookingId: r.bookingId, refundId: r.id, actual: D(r.amount),
        message: r.status === 'FAILED' ? `Refund of ${r.amount} for ${r.booking.pnr} failed (${r.failureReason ?? 'no reason recorded'}); the customer is still owed the money.` : `Refund of ${r.amount} for ${r.booking.pnr} has been pending for over ${pendingH}h (${r.payment.provider === 'offline' ? 'awaiting manual payment' : 'gateway'}).`,
      });
    }

    // Gateway callbacks that could not be applied.
    const events = await this.prisma.paymentWebhookEvent.findMany({ where: { OR: [{ status: 'FAILED' }, { status: 'IGNORED', error: { startsWith: 'AMOUNT_MISMATCH' } }] }, orderBy: { receivedAt: 'desc' }, take: 200 });
    for (const e of events) {
      if (ownerId && e.paymentId) {
        const p = await this.prisma.payment.findUnique({ where: { id: e.paymentId }, select: { booking: { select: { ownerId: true } } } });
        if (p?.booking.ownerId !== ownerId) continue;
      } else if (ownerId) continue;
      const owner = e.paymentId ? (await this.prisma.payment.findUnique({ where: { id: e.paymentId }, select: { booking: { select: { ownerId: true } } } }))?.booking.ownerId : null;
      out.push({ fingerprint: `webhook:${e.id}`, kind: e.status === 'FAILED' ? 'WEBHOOK_FAILED' : 'WEBHOOK_AMOUNT_MISMATCH', severity: 'MEDIUM', ownerId: owner, paymentId: e.paymentId, refundId: e.refundId, message: `${e.provider} ${e.eventType}: ${e.error ?? 'not applied'}`, details: { eventId: e.eventId, attempts: e.attempts } });
    }
    return out;
  }

  /** Optional: compare what the gateway says about recent successful payments with our records. */
  private async providerChecks(ownerId?: string): Promise<Detected[]> {
    const out: Detected[] = [];
    const payments = await this.prisma.payment.findMany({
      where: { status: { in: ['SUCCESS', 'REFUNDED'] }, provider: { not: 'offline' }, providerPaymentId: { not: null }, ...(ownerId ? { booking: { ownerId } } : {}) },
      orderBy: { paidAt: 'desc' }, take: 50,
      select: { id: true, bookingId: true, amount: true, provider: true, providerPaymentId: true, booking: { select: { pnr: true, ownerId: true } } },
    });
    for (const p of payments) {
      try {
        const remote = await this.registry.paymentGatewayByKey(p.provider).fetchPayment(p.providerPaymentId!);
        if (!remote) continue;
        const ok = ['captured', 'refunded', 'partially_refunded'].includes(remote.status) && remote.amountPaise === toPaise(p.amount);
        if (!ok) out.push({ fingerprint: `provider-mismatch:${p.id}`, kind: 'PAYMENT_PROVIDER_MISMATCH', severity: 'HIGH', ownerId: p.booking.ownerId, bookingId: p.bookingId, paymentId: p.id, expected: D(p.amount), actual: remote.amountPaise / 100, message: `${p.provider} reports ${remote.status} / ${remote.amountPaise / 100} for the payment on ${p.booking.pnr}, which we hold as ${p.amount}.` });
      } catch {
        /* gateway unreachable – nothing to compare, and not a data problem */
      }
    }
    return out;
  }

  private async settlementChecks(ownerId?: string): Promise<Detected[]> {
    const out: Detected[] = [];
    const scope = ownerId ? { ownerId } : {};
    // Net payable must equal the sum of the entries it settled (the payout's own debit is not part of that).
    const rows = await this.prisma.$queryRaw<Array<{ id: string; ownerId: string; net: Prisma.Decimal; linked: Prisma.Decimal }>>(Prisma.sql`
      SELECT s.id, s."ownerId", s."netPayable" AS net,
             COALESCE((SELECT SUM(l.amount) FROM "SettlementLedgerLink" k JOIN "OwnerLedger" l ON l.id = k."ledgerEntryId" WHERE k."settlementId" = s.id AND l."entryType" <> 'SETTLEMENT_PAYOUT'), 0) AS linked
      FROM "OwnerSettlement" s WHERE s.status NOT IN ('CANCELLED') ${ownerId ? Prisma.sql`AND s."ownerId" = ${ownerId}::uuid` : Prisma.empty}
      ORDER BY s."createdAt" DESC LIMIT ${LIMIT}`);
    for (const s of rows) {
      if (toPaise(s.net) !== toPaise(s.linked)) out.push({ fingerprint: `settlement-net:${s.id}`, kind: 'SETTLEMENT_TOTAL_MISMATCH', severity: 'HIGH', ownerId: s.ownerId, settlementId: s.id, expected: D(s.net), actual: D(s.linked), message: `Settlement net payable ${D(s.net)} differs from the ${D(s.linked)} its ledger entries add up to.` });
    }
    const paid = await this.prisma.ownerSettlement.findMany({ where: { status: 'PAID', ...scope }, select: { id: true, ownerId: true, netPayable: true, payouts: { where: { status: 'CONFIRMED' }, select: { id: true, amount: true, transactionId: true } } }, take: LIMIT });
    for (const s of paid) {
      const p = s.payouts[0];
      if (!p) { out.push({ fingerprint: `paid-no-payout:${s.id}`, kind: 'SETTLEMENT_PAID_WITHOUT_PAYOUT', severity: 'HIGH', ownerId: s.ownerId, settlementId: s.id, message: 'Settlement is PAID but has no confirmed payout record.' }); continue; }
      if (toPaise(p.amount) !== toPaise(s.netPayable)) out.push({ fingerprint: `payout-amount:${p.id}`, kind: 'PAYOUT_AMOUNT_MISMATCH', severity: 'HIGH', ownerId: s.ownerId, settlementId: s.id, expected: D(s.netPayable), actual: D(p.amount), message: 'The confirmed payout differs from the settlement net payable.' });
      const bank = await this.prisma.financialTransactionLine.aggregate({ where: { transactionId: p.transactionId ?? undefined, account: 'BANK', direction: 'CREDIT' }, _sum: { amount: true } });
      if (toPaise(bank._sum.amount ?? 0) !== toPaise(p.amount)) out.push({ fingerprint: `payout-ledger:${p.id}`, kind: 'PAYOUT_LEDGER_MISMATCH', severity: 'HIGH', ownerId: s.ownerId, settlementId: s.id, transactionId: p.transactionId, expected: D(p.amount), actual: D(bank._sum.amount), message: 'The ledger bank credit does not match the confirmed payout amount.' });
    }
    const orphans = await this.prisma.settlementPayout.findMany({ where: { status: 'CONFIRMED', settlement: { status: { not: 'PAID' } }, ...scope }, select: { id: true, ownerId: true, settlementId: true } });
    for (const p of orphans) out.push({ fingerprint: `payout-orphan:${p.id}`, kind: 'PAYOUT_SETTLEMENT_STATE', severity: 'HIGH', ownerId: p.ownerId, settlementId: p.settlementId, message: 'A confirmed payout belongs to a settlement that is not PAID.' });
    return out;
  }

  // ───────────────────────── Scan & persistence ─────────────────────────

  async scan(user: AuthUser | null, opts: ScanOptions = {}) {
    const found = new Map<string, Detected>();
    for (const d of [...(await this.ledgerChecks(opts.ownerId)), ...(await this.paymentChecks(opts.ownerId)), ...(await this.settlementChecks(opts.ownerId)), ...(opts.provider ? await this.providerChecks(opts.ownerId) : [])]) found.set(d.fingerprint, d);

    const now = new Date();
    let opened = 0;
    let reopened = 0;
    for (const d of found.values()) {
      const data = {
        kind: d.kind, severity: d.severity, ownerId: d.ownerId ?? null, bookingId: d.bookingId ?? null, paymentId: d.paymentId ?? null, refundId: d.refundId ?? null,
        settlementId: d.settlementId ?? null, transactionId: d.transactionId ?? null, expectedAmount: d.expected ?? null, actualAmount: d.actual ?? null,
        message: d.message.slice(0, 500), details: (d.details ?? undefined) as Prisma.InputJsonValue | undefined, lastSeenAt: now,
      };
      const existing = await this.prisma.reconciliationException.findUnique({ where: { fingerprint: d.fingerprint } });
      if (!existing) {
        await this.prisma.reconciliationException.create({ data: { fingerprint: d.fingerprint, ...data } });
        opened += 1;
      } else if (existing.status === 'RESOLVED') {
        // It was resolved but the records still disagree: the fix did not hold, so it is open again.
        await this.prisma.reconciliationException.update({ where: { id: existing.id }, data: { ...data, status: 'OPEN', resolvedAt: null, resolvedByUserId: null, autoResolved: false, resolutionNote: `Re-opened: still detected after resolution (${existing.resolutionNote ?? 'no note'})` } });
        reopened += 1;
      } else {
        await this.prisma.reconciliationException.update({ where: { id: existing.id }, data });
      }
    }
    // OPEN exceptions that this (complete) scan no longer sees have cleared themselves.
    const stale = await this.prisma.reconciliationException.updateMany({
      where: { status: 'OPEN', fingerprint: { notIn: [...found.keys()] }, lastSeenAt: { lt: now }, ...(opts.ownerId ? { ownerId: opts.ownerId } : {}), ...(opts.provider ? {} : { kind: { not: 'PAYMENT_PROVIDER_MISMATCH' } }) },
      data: { status: 'RESOLVED', resolvedAt: now, autoResolved: true, resolutionNote: 'No longer detected' },
    });
    const openNow = await this.prisma.reconciliationException.groupBy({ by: ['severity'], where: { status: { in: ['OPEN', 'ADJUSTMENT_PENDING'] }, ...(opts.ownerId ? { ownerId: opts.ownerId } : {}) }, _count: true });
    await this.audit.log({ actor: user, action: 'RECONCILIATION_SCANNED', entityType: 'Reconciliation', entityId: opts.ownerId ?? 'platform', ownerId: opts.ownerId ?? null, after: { detected: found.size, opened, reopened, autoResolved: stale.count } });
    return { scannedAt: now, detected: found.size, opened, reopened, autoResolved: stale.count, open: Object.fromEntries(openNow.map((o) => [o.severity, o._count])) };
  }

  // ───────────────────────── Queries ─────────────────────────

  private view(e: ReconciliationException) {
    const { fingerprint: _fp, expectedAmount, actualAmount, ...rest } = e;
    return { ...rest, expectedAmount: D(expectedAmount), actualAmount: D(actualAmount), difference: expectedAmount !== null && actualAmount !== null ? (toPaise(actualAmount) - toPaise(expectedAmount)) / 100 : null };
  }

  async list(user: AuthUser, q: ExceptionQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    const where: Prisma.ReconciliationExceptionWhereInput = {
      ...(ownerId ? { ownerId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.severity ? { severity: q.severity } : {}),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total, counts] = await Promise.all([
      this.prisma.reconciliationException.findMany({ where, orderBy: [{ status: 'asc' }, { severity: 'asc' }, { lastSeenAt: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.reconciliationException.count({ where }),
      this.prisma.reconciliationException.groupBy({ by: ['status'], where: ownerId ? { ownerId } : {}, _count: true }),
    ]);
    const p = paginate(rows.map((r) => this.view(r)), total, page, pageSize);
    return { ...p, meta: { ...p.meta, summary: Object.fromEntries(counts.map((c) => [c.status, c._count])) } };
  }

  private async load(user: AuthUser, id: string) {
    const e = await this.prisma.reconciliationException.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('Exception not found');
    try {
      assertOwnerAccess(user, e.ownerId);
    } catch {
      throw new NotFoundException('Exception not found');
    }
    return e;
  }

  async get(user: AuthUser, id: string) {
    const e = await this.load(user, id);
    const adjustments = await this.prisma.adjustmentRequest.findMany({ where: { exceptionId: id }, orderBy: { createdAt: 'desc' } });
    return { ...this.view(e), adjustments: adjustments.map((a) => this.adjView(a)) };
  }

  /** Platform finance: documented acceptance of a difference that needs no money movement. */
  async waive(user: AuthUser, id: string, note: string) {
    if (!isPlatformUser(user)) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only platform finance can waive an exception.' });
    const e = await this.load(user, id);
    const res = await this.prisma.reconciliationException.updateMany({ where: { id, status: { in: ['OPEN', 'ADJUSTMENT_PENDING'] } }, data: { status: 'WAIVED', resolvedAt: new Date(), resolvedByUserId: user.id, resolutionNote: note } });
    if (!res.count) throw new ConflictException({ code: 'INVALID_STATE', message: `A ${e.status} exception cannot be waived.` });
    await this.audit.log({ actor: user, action: 'RECONCILIATION_EXCEPTION_WAIVED', entityType: 'ReconciliationException', entityId: id, ownerId: e.ownerId, before: { status: e.status, kind: e.kind }, reason: note });
    return this.view(await this.load(user, id));
  }

  // ───────────────────────── Controlled adjustments (maker-checker) ─────────────────────────

  private adjView(a: AdjustmentRequest) {
    return { id: a.id, ownerId: a.ownerId, exceptionId: a.exceptionId, direction: a.direction, amount: D(a.amount), reason: a.reason, bookingId: a.bookingId, status: a.status, requestedByUserId: a.requestedByUserId, decidedByUserId: a.decidedByUserId, decidedAt: a.decidedAt, decisionNote: a.decisionNote, transactionId: a.transactionId, createdAt: a.createdAt };
  }

  async requestAdjustment(user: AuthUser, dto: AdjustmentRequestDto) {
    if (!isPlatformUser(user)) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Financial adjustments are requested by platform finance.' });
    let ownerId = dto.ownerId;
    let bookingId = dto.bookingId ?? null;
    if (dto.exceptionId) {
      const ex = await this.prisma.reconciliationException.findUnique({ where: { id: dto.exceptionId } });
      if (!ex) throw new NotFoundException('Exception not found');
      if (!['OPEN', 'ADJUSTMENT_PENDING'].includes(ex.status)) throw new ConflictException({ code: 'INVALID_STATE', message: `A ${ex.status} exception cannot take an adjustment.` });
      if (ownerId && ex.ownerId && ownerId !== ex.ownerId) throw new UnprocessableEntityException({ code: 'OWNER_MISMATCH', message: 'The adjustment owner differs from the exception owner.' });
      ownerId = ownerId ?? ex.ownerId ?? undefined;
      bookingId = bookingId ?? ex.bookingId;
    }
    if (!ownerId) throw new UnprocessableEntityException({ code: 'OWNER_REQUIRED', message: 'An adjustment needs the owner whose payable it corrects.' });
    if (!(await this.prisma.busOwner.findUnique({ where: { id: ownerId }, select: { id: true } }))) throw new NotFoundException('Owner not found');
    const req = await this.prisma.$transaction(async (tx) => {
      const created = await tx.adjustmentRequest.create({ data: { ownerId: ownerId!, exceptionId: dto.exceptionId ?? null, direction: dto.direction, amount: dto.amount, reason: dto.reason, bookingId, requestedByUserId: user.id } });
      if (dto.exceptionId) await tx.reconciliationException.updateMany({ where: { id: dto.exceptionId, status: 'OPEN' }, data: { status: 'ADJUSTMENT_PENDING' } });
      return created;
    });
    await this.audit.log({ actor: user, action: 'ADJUSTMENT_REQUESTED', entityType: 'AdjustmentRequest', entityId: req.id, ownerId, after: { direction: dto.direction, amount: dto.amount, exceptionId: dto.exceptionId ?? null }, reason: dto.reason });
    return this.adjView(req);
  }

  async decideAdjustment(user: AuthUser, id: string, approve: boolean, note?: string) {
    if (!isPlatformUser(user)) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Financial adjustments are decided by platform finance.' });
    const req = await this.prisma.adjustmentRequest.findUnique({ where: { id } });
    if (!req) throw new NotFoundException('Adjustment request not found');
    if (approve) await this.engine.assertIndependentApprover(req.requestedByUserId, user.id, 'adjustment');
    // Claim first so two deciders cannot both act; a failed posting puts the request back.
    const claim = await this.prisma.adjustmentRequest.updateMany({ where: { id, status: 'PENDING_APPROVAL' }, data: { status: approve ? 'POSTED' : 'REJECTED', decidedByUserId: user.id, decidedAt: new Date(), decisionNote: note ?? null } });
    if (!claim.count) throw new ConflictException({ code: 'INVALID_STATE', message: `This request is already ${req.status.toLowerCase().replace('_', ' ')}.` });
    if (!approve) {
      if (req.exceptionId) await this.prisma.reconciliationException.updateMany({ where: { id: req.exceptionId, status: 'ADJUSTMENT_PENDING' }, data: { status: 'OPEN' } });
      await this.audit.log({ actor: user, action: 'ADJUSTMENT_REJECTED', entityType: 'AdjustmentRequest', entityId: id, ownerId: req.ownerId, reason: note });
      return this.adjView(await this.prisma.adjustmentRequest.findUniqueOrThrow({ where: { id } }));
    }
    try {
      const posted = await this.posting.postAdjustment({
        ownerId: req.ownerId, direction: req.direction as 'CREDIT_OWNER' | 'DEBIT_OWNER', amount: Number(req.amount.toString()), reason: req.reason, bookingId: req.bookingId, actor: user, key: `adjustment:request:${id}`,
      });
      await this.prisma.adjustmentRequest.update({ where: { id }, data: { transactionId: posted.transaction.id } });
      if (req.exceptionId) await this.prisma.reconciliationException.updateMany({ where: { id: req.exceptionId, status: 'ADJUSTMENT_PENDING' }, data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedByUserId: user.id, resolutionNote: `Adjustment ${id} posted` } });
      await this.audit.log({ actor: user, action: 'ADJUSTMENT_APPROVED', entityType: 'AdjustmentRequest', entityId: id, ownerId: req.ownerId, after: { transactionId: posted.transaction.id, amount: Number(req.amount.toString()), direction: req.direction }, reason: note });
    } catch (e) {
      await this.prisma.adjustmentRequest.update({ where: { id }, data: { status: 'PENDING_APPROVAL', decidedByUserId: null, decidedAt: null, decisionNote: null } });
      throw e;
    }
    return this.adjView(await this.prisma.adjustmentRequest.findUniqueOrThrow({ where: { id } }));
  }

  async listAdjustments(user: AuthUser, q: AdjustmentRequestQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    const where: Prisma.AdjustmentRequestWhereInput = { ...(ownerId ? { ownerId } : {}), ...(q.status ? { status: q.status } : {}) };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.adjustmentRequest.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.adjustmentRequest.count({ where }),
    ]);
    return paginate(rows.map((r) => this.adjView(r)), total, page, pageSize);
  }
}
