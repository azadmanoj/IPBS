import { ConflictException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { AgreementComponent, AgreementVersion, Payment, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthUser } from '../common/decorators';
import { fromPaise, toPaise } from '../common/utils';
import { CommissionCalculator, CommissionResult } from '../owners/commission.contract';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { LedgerService, PostResult } from './ledger.service';
import { memo, num, PostInput, PostLedgerEntry, PostLine, STAFF_PAYMENT_CATEGORIES, TAG } from './finance.types';

const DAY_MS = 86_400_000;

export interface CollectionComponents {
  paid: number;
  ownerFare: number;
  tax: number;
  fee: number;
  platformDiscount: number;
  commission: number;
  commissionTax: number;
  gateway: number;
}

/**
 * Builds the double-entry postings of the platform (see docs/finance.md for the full tables).
 *
 * Account semantics: CUSTOMER_COLLECTIONS = money moving between customers and the platform (DR received, CR returned/fees
 * withheld by the gateway); OWNER_PAYABLE = what the platform owes the owner (CR increases); PLATFORM_REVENUE = platform income
 * (commission, convenience fee, registration/subscription fees); TAX_PAYABLE = taxes owed to the authorities; DISCOUNTS =
 * platform-funded coupon cost; GATEWAY_FEES = payment gateway charges (platform cost); REFUNDS = clearing account for refunds
 * (nets to zero); OWNER_EXPENSES / OWNER_INCOME = owner operating P&L; BANK = cash leaving/entering the platform bank.
 */
@Injectable()
export class PostingService {
  private readonly logger = new Logger(PostingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly engine: ConfigEngine,
    private readonly commission: CommissionCalculator,
  ) {}

  private async posted(key: string): Promise<PostResult | null> {
    const t = await this.prisma.financialTransaction.findUnique({ where: { idempotencyKey: key } });
    return t ? { transaction: t, created: false, ledger: [] } : null;
  }

  // ───────────────────────── Ticket collection ─────────────────────────

  /** Payments of a booking that count towards the fare, in the order they were taken; duplicates/overpayments are excluded. */
  async eligiblePayments(bookingId: string) {
    const booking = await this.prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { payments: true } });
    return { booking, payments: PostingService.allocate(booking) };
  }

  /** The allocation rule on an already loaded booking (lets reconciliation load many bookings with one query instead of one each). */
  static allocate<B extends { totalAmount: Prisma.Decimal; payments: Payment[] }>(booking: B) {
    const total = toPaise(booking.totalAmount);
    const ordered = booking.payments
      .filter((p) => p.status === 'SUCCESS' || p.status === 'REFUNDED')
      .sort((a, b) => (a.paidAt?.getTime() ?? a.createdAt.getTime()) - (b.paidAt?.getTime() ?? b.createdAt.getTime()) || a.id.localeCompare(b.id));
    const out: Array<{ payment: (typeof ordered)[number]; first: boolean }> = [];
    let running = 0;
    for (const p of ordered) {
      const amt = toPaise(p.amount);
      if (amt <= 0 || running + amt > total) continue;
      out.push({ payment: p, first: out.length === 0 });
      running += amt;
    }
    return out;
  }

  collectionKey(bookingId: string, paymentId: string, first: boolean) {
    return first ? `booking:${bookingId}:collection` : `payment:${paymentId}:collection`;
  }

  async postCollection(paymentId: string): Promise<PostResult | null> {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new NotFoundException('Payment not found');
    const already = await this.prisma.financialTransaction.findFirst({ where: { paymentId, kind: 'TICKET_COLLECTION' } });
    if (already) return { transaction: already, created: false, ledger: [] };

    const { booking, payments } = await this.eligiblePayments(payment.bookingId);
    const slot = payments.find((p) => p.payment.id === paymentId);
    const confirmed = booking.confirmedAt !== null || ['CONFIRMED', 'COMPLETED', 'CANCELLATION_REQUESTED'].includes(booking.status);
    if (!slot || !confirmed) return null; // unpaid, never confirmed (seats lost) or a duplicate payment – nothing to allocate to an owner

    const full = await this.prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
      include: { passengers: { select: { id: true } }, coupon: true, priceSnapshot: true, trip: true },
    });
    const key = this.collectionKey(booking.id, paymentId, slot.first);
    const dup = await this.posted(key);
    if (dup) return dup;

    const ctx = { ownerId: full.ownerId, busId: full.trip.busId, routeId: full.trip.routeId, tripId: full.tripId };
    const [gatewayCfg, holdDays, feeRefundable] = await Promise.all([
      this.engine.get('payment.gateway_fee', ctx),
      this.engine.get('settlement.hold_days', ctx),
      this.engine.get('cancellation.convenience_fee_refundable', ctx),
    ]);

    const total = toPaise(full.totalAmount);
    const paid = Math.min(toPaise(payment.amount), total);
    const scale = (x: number) => (paid >= total ? x : Math.round((x * paid) / total));
    const discount = toPaise(full.discount);
    const platformFunded = discount > 0 && (full.coupon?.fundedBy ?? 'PLATFORM') === 'PLATFORM';

    const commissionResult = await this.commission.calculate({
      bookingId: full.id,
      ownerId: full.ownerId,
      tripId: full.tripId,
      at: full.confirmedAt ?? payment.paidAt ?? new Date(),
      currency: full.currency,
      ticketCount: full.passengers.length,
      ticketFareTotal: num(full.baseFare),
      discountTotal: num(full.discount),
      bookingTotal: num(full.totalAmount),
      convenienceFee: num(full.convenienceFee),
    });

    const comp: CollectionComponents = {
      paid,
      tax: scale(toPaise(full.taxes)),
      fee: scale(toPaise(full.convenienceFee)),
      platformDiscount: platformFunded ? scale(discount) : 0,
      commission: scale(toPaise(commissionResult.total)),
      commissionTax: scale(toPaise(commissionResult.totalTax)),
      gateway: 0,
      ownerFare: 0,
    };
    // Plug: the owner's share is whatever remains so the transaction always balances (also absorbs rounding).
    comp.ownerFare = paid + comp.platformDiscount - comp.tax - comp.fee;
    if (comp.ownerFare < 0) throw new UnprocessableEntityException({ code: 'INCONSISTENT_BOOKING_TOTALS', message: `Booking ${full.pnr} fare components exceed the amount paid.` });
    if (payment.method === 'ONLINE') {
      comp.gateway = payment.gatewayFee.greaterThan(0) ? toPaise(payment.gatewayFee) : Math.round((paid * gatewayCfg.percent) / 100) + toPaise(gatewayCfg.fixed);
    }

    const occurredAt = new Date();
    const availableOn = new Date(occurredAt.getTime() + holdDays * DAY_MS);
    const ownerId = full.ownerId;
    const lines: PostLine[] = [];
    const ledger: PostLedgerEntry[] = [];
    const add = (l: PostLine) => l.amount > 0 && lines.push(l);
    const toOwner = (direction: 'DEBIT' | 'CREDIT', amount: number, tag: string, text: string) => {
      if (amount <= 0) return;
      lines.push({ account: 'OWNER_PAYABLE', direction, amount, ownerId, memo: memo(tag, text) });
      ledger.push({ ownerId, entryType: tag, description: text, amount: direction === 'CREDIT' ? amount : -amount, availableOn });
    };

    add({ account: 'CUSTOMER_COLLECTIONS', direction: 'DEBIT', amount: paid, memo: memo(TAG.CUSTOMER_PAYMENT, `${payment.method} payment ${payment.providerOrderId}`) });
    toOwner('CREDIT', comp.ownerFare, TAG.TICKET_FARE, `Ticket fare ${full.pnr}`);
    add({ account: 'TAX_PAYABLE', direction: 'CREDIT', amount: comp.tax, memo: memo(TAG.TAX, `Taxes collected ${full.pnr}`) });
    add({ account: 'PLATFORM_REVENUE', direction: 'CREDIT', amount: comp.fee, memo: memo(TAG.CONVENIENCE_FEE, `Convenience fee ${full.pnr}`) });
    add({ account: 'DISCOUNTS', direction: 'DEBIT', amount: comp.platformDiscount, memo: memo(TAG.PLATFORM_DISCOUNT, `Platform-funded coupon ${full.coupon?.code ?? ''}`.trim()) });
    const commissionLabel = commissionResult.lines.map((l) => l.label).join(', ') || 'commission';
    toOwner('DEBIT', comp.commission, TAG.COMMISSION, `Commission ${full.pnr} (${commissionLabel})`);
    add({ account: 'PLATFORM_REVENUE', direction: 'CREDIT', amount: comp.commission, memo: memo(TAG.COMMISSION, `Commission ${full.pnr}`) });
    toOwner('DEBIT', comp.commissionTax, TAG.COMMISSION_TAX, `Tax on commission ${full.pnr}`);
    add({ account: 'TAX_PAYABLE', direction: 'CREDIT', amount: comp.commissionTax, memo: memo(TAG.COMMISSION_TAX, `Tax on commission ${full.pnr}`) });
    add({ account: 'GATEWAY_FEES', direction: 'DEBIT', amount: comp.gateway, memo: memo(TAG.GATEWAY_FEE, `Gateway charge ${payment.providerOrderId}`) });
    add({ account: 'CUSTOMER_COLLECTIONS', direction: 'CREDIT', amount: comp.gateway, memo: memo(TAG.GATEWAY_CLEARING, 'Gateway charge withheld') });

    const result = await this.ledger.post({
      kind: 'TICKET_COLLECTION',
      idempotencyKey: key,
      description: `Ticket collection ${full.pnr}`,
      currency: full.currency,
      ownerId,
      busId: full.trip.busId,
      tripId: full.tripId,
      bookingId: full.id,
      paymentId,
      occurredAt,
      availableOn,
      lines,
      ledger,
      snapshot: {
        version: 1,
        pnr: full.pnr,
        components: comp,
        fare: { baseFare: num(full.baseFare), discount: num(full.discount), taxes: num(full.taxes), convenienceFee: num(full.convenienceFee), totalAmount: num(full.totalAmount) },
        paymentShare: { paid: fromPaise(paid), of: num(full.totalAmount) },
        coupon: full.coupon ? { code: full.coupon.code, fundedBy: full.coupon.fundedBy } : null,
        agreement: { agreementId: commissionResult.agreementId, versionId: commissionResult.agreementVersionId },
        commissionResult,
        priceSnapshotId: full.priceSnapshot?.id ?? null,
        config: { gatewayFee: gatewayCfg, holdDays, convenienceFeeRefundable: feeRefundable, currency: full.currency },
      },
    });
    return result;
  }

  // ───────────────────────── Refund ─────────────────────────

  async postRefund(refundId: string): Promise<PostResult | null> {
    const refund = await this.prisma.refund.findUnique({ where: { id: refundId }, include: { payment: true, booking: { include: { trip: true } } } });
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.status !== 'PROCESSED') return null;
    const key = `refund:${refund.id}`;
    const dup = await this.posted(key);
    if (dup) return dup;

    const booking = refund.booking;
    const R = toPaise(refund.amount);
    const base = {
      kind: 'REFUND' as const,
      idempotencyKey: key,
      description: `Refund ${booking.pnr}`,
      currency: booking.currency,
      ownerId: booking.ownerId,
      busId: booking.trip.busId,
      tripId: booking.tripId,
      bookingId: booking.id,
      paymentId: refund.paymentId,
      refundId: refund.id,
      occurredAt: new Date(),
    };

    let collection = await this.prisma.financialTransaction.findFirst({ where: { paymentId: refund.paymentId, kind: 'TICKET_COLLECTION' }, include: { ledger: true } });
    if (!collection) {
      await this.postCollection(refund.paymentId);
      collection = await this.prisma.financialTransaction.findFirst({ where: { paymentId: refund.paymentId, kind: 'TICKET_COLLECTION' }, include: { ledger: true } });
    }

    if (!collection) {
      // Money was captured but never allocated to an owner (seats lost after payment / duplicate payment): receipt and return net to zero.
      return this.ledger.post({
        ...base,
        description: `Refund of unallocated payment ${booking.pnr}`,
        snapshot: { unallocated: true, refundAmount: fromPaise(R), reason: refund.reason },
        lines: [
          { account: 'CUSTOMER_COLLECTIONS', direction: 'DEBIT', amount: R, memo: memo(TAG.CUSTOMER_PAYMENT, 'Unallocated payment received') },
          { account: 'REFUNDS', direction: 'CREDIT', amount: R, memo: memo(TAG.REFUND_CLEARING, 'Unallocated payment') },
          { account: 'REFUNDS', direction: 'DEBIT', amount: R, memo: memo(TAG.REFUND_CLEARING, 'Unallocated payment refunded') },
          { account: 'CUSTOMER_COLLECTIONS', direction: 'CREDIT', amount: R, memo: memo(TAG.REFUND_PAYOUT, 'Refund to customer') },
        ],
      });
    }

    const snap = collection.snapshot as unknown as { components: CollectionComponents; commissionResult?: CommissionResult; config?: { convenienceFeeRefundable?: boolean } };
    const comp = snap.components;
    const ctx = { ownerId: booking.ownerId, busId: booking.trip.busId, routeId: booking.trip.routeId, tripId: booking.tripId };
    const calc = refund.calculation as { feeRefundable?: unknown } | null;
    const feeRefundable = typeof calc?.feeRefundable === 'boolean' ? calc.feeRefundable : await this.engine.get('cancellation.convenience_fee_refundable', ctx);

    // What earlier refunds of the same payment already gave back.
    const prior = await this.prisma.financialTransaction.findMany({ where: { paymentId: refund.paymentId, kind: 'REFUND', refundId: { not: refund.id } }, select: { snapshot: true, reversedBy: { select: { id: true } } } });
    const used = { tax: 0, fee: 0, platformDiscount: 0, commission: 0, commissionTax: 0 };
    for (const p of prior) {
      if (p.reversedBy) continue;
      const r = (p.snapshot as { reversed?: typeof used } | null)?.reversed;
      if (r) for (const k of Object.keys(used) as Array<keyof typeof used>) used[k] += r[k] ?? 0;
    }
    const left = (k: keyof typeof used) => Math.max(0, comp[k] - used[k]);

    const refundBase = comp.paid - (feeRefundable ? 0 : comp.fee);
    const p = refundBase > 0 ? Math.min(1, R / refundBase) : 0;
    const taxRev = Math.min(left('tax'), Math.round(comp.tax * p));
    const feeRev = feeRefundable ? Math.min(left('fee'), Math.round(comp.fee * p)) : 0;
    const discRev = Math.min(left('platformDiscount'), Math.round(comp.platformDiscount * p));
    const ownerRev = R + discRev - taxRev - feeRev;
    if (ownerRev < 0) throw new UnprocessableEntityException({ code: 'INCONSISTENT_REFUND', message: 'Refund is smaller than the taxes and fees it would reverse.' });

    let commissionRev = 0;
    let commissionTaxRev = 0;
    let reversal: CommissionResult | null = null;
    if (snap.commissionResult && (comp.commission > 0 || comp.commissionTax > 0)) {
      reversal = this.commission.reversalFor(snap.commissionResult, num(refund.amount), num(booking.totalAmount));
      commissionRev = Math.min(left('commission'), Math.max(0, toPaise(reversal.total)));
      commissionTaxRev = Math.min(left('commissionTax'), Math.max(0, toPaise(reversal.totalTax)));
    }

    const ownerId = booking.ownerId;
    const availableOn = new Date(Math.max(Date.now(), ...collection.ledger.map((e) => e.availableOn.getTime())));
    const lines: PostLine[] = [];
    const ledger: PostLedgerEntry[] = [];
    const add = (l: PostLine) => l.amount > 0 && lines.push(l);
    const toOwner = (direction: 'DEBIT' | 'CREDIT', amount: number, tag: string, text: string) => {
      if (amount <= 0) return;
      lines.push({ account: 'OWNER_PAYABLE', direction, amount, ownerId, memo: memo(tag, text) });
      ledger.push({ ownerId, entryType: tag, description: text, amount: direction === 'CREDIT' ? amount : -amount, availableOn });
    };
    add({ account: 'REFUNDS', direction: 'DEBIT', amount: R, memo: memo(TAG.REFUND_CLEARING, `Refund ${booking.pnr}`) });
    add({ account: 'CUSTOMER_COLLECTIONS', direction: 'CREDIT', amount: R, memo: memo(TAG.REFUND_PAYOUT, `Refund to customer ${booking.pnr}`) });
    toOwner('DEBIT', ownerRev, TAG.REFUND_FARE, `Refund of ticket fare ${booking.pnr}`);
    add({ account: 'TAX_PAYABLE', direction: 'DEBIT', amount: taxRev, memo: memo(TAG.TAX, `Taxes refunded ${booking.pnr}`) });
    add({ account: 'PLATFORM_REVENUE', direction: 'DEBIT', amount: feeRev, memo: memo(TAG.CONVENIENCE_FEE, `Convenience fee refunded ${booking.pnr}`) });
    add({ account: 'DISCOUNTS', direction: 'CREDIT', amount: discRev, memo: memo(TAG.PLATFORM_DISCOUNT, `Platform-funded coupon reversed ${booking.pnr}`) });
    add({ account: 'REFUNDS', direction: 'CREDIT', amount: R, memo: memo(TAG.REFUND_CLEARING, `Refund allocated ${booking.pnr}`) });
    add({ account: 'PLATFORM_REVENUE', direction: 'DEBIT', amount: commissionRev, memo: memo(TAG.COMMISSION_REVERSAL, `Commission returned ${booking.pnr}`) });
    toOwner('CREDIT', commissionRev, TAG.COMMISSION_REVERSAL, `Commission returned ${booking.pnr}`);
    add({ account: 'TAX_PAYABLE', direction: 'DEBIT', amount: commissionTaxRev, memo: memo(TAG.COMMISSION_TAX_REVERSAL, `Tax on commission returned ${booking.pnr}`) });
    toOwner('CREDIT', commissionTaxRev, TAG.COMMISSION_TAX_REVERSAL, `Tax on commission returned ${booking.pnr}`);

    return this.ledger.post({
      ...base,
      lines,
      ledger,
      availableOn,
      snapshot: {
        version: 1,
        collectionTransactionId: collection.id,
        refundAmount: fromPaise(R),
        ratio: p,
        feeRefundable,
        reason: refund.reason,
        calculation: refund.calculation,
        commissionReversal: reversal,
        reversed: { ownerFare: ownerRev, tax: taxRev, fee: feeRev, platformDiscount: discRev, commission: commissionRev, commissionTax: commissionTaxRev },
      },
    });
  }

  // ───────────────────────── Agreement fees ─────────────────────────

  private async feeTaxes(component: AgreementComponent, amount: number, ownerId: string) {
    if (!component.taxCodes.length) return { total: 0, parts: [] as Array<{ code: string; percent: number; amount: number }> };
    const rules = await this.engine.get('tax.rules', { ownerId });
    const parts = rules.filter((r) => component.taxCodes.includes(r.code)).map((r) => ({ code: r.code, percent: r.percent, amount: Math.round((amount * r.percent) / 100) }));
    return { total: parts.reduce((n, x) => n + x.amount, 0), parts };
  }

  /** One-off or recurring fee charged to an owner by the platform: DR OWNER_PAYABLE / CR PLATFORM_REVENUE (+ TAX_PAYABLE). */
  async postAgreementFee(opts: {
    kind: 'REGISTRATION_FEE' | 'SUBSCRIPTION_FEE';
    key: string;
    ownerId: string;
    version: AgreementVersion;
    component: AgreementComponent;
    period?: string;
  }): Promise<PostResult | null> {
    const dup = await this.posted(opts.key);
    if (dup) return dup;
    const amount = toPaise(opts.component.amount ?? 0);
    if (amount <= 0) return null;
    const tax = await this.feeTaxes(opts.component, amount, opts.ownerId);
    const tag = opts.kind === 'REGISTRATION_FEE' ? TAG.REGISTRATION_FEE : TAG.SUBSCRIPTION_FEE;
    const text = `${opts.component.label}${opts.period ? ` (${opts.period})` : ''}`;
    const ownerId = opts.ownerId;
    const lines: PostLine[] = [
      { account: 'OWNER_PAYABLE', direction: 'DEBIT', amount, ownerId, memo: memo(tag, text) },
      { account: 'PLATFORM_REVENUE', direction: 'CREDIT', amount, memo: memo(tag, text) },
    ];
    const ledger: PostLedgerEntry[] = [{ ownerId, entryType: tag, description: text, amount: -amount }];
    if (tax.total > 0) {
      lines.push({ account: 'OWNER_PAYABLE', direction: 'DEBIT', amount: tax.total, ownerId, memo: memo(TAG.FEE_TAX, `Tax on ${text}`) });
      lines.push({ account: 'TAX_PAYABLE', direction: 'CREDIT', amount: tax.total, memo: memo(TAG.FEE_TAX, `Tax on ${text}`) });
      ledger.push({ ownerId, entryType: TAG.FEE_TAX, description: `Tax on ${text}`, amount: -tax.total });
    }
    return this.ledger.post({
      kind: opts.kind,
      idempotencyKey: opts.key,
      description: text,
      currency: opts.version.currency,
      ownerId,
      lines,
      ledger,
      snapshot: { agreementVersionId: opts.version.id, componentId: opts.component.id, type: opts.component.type, amount: fromPaise(amount), taxes: tax.parts, period: opts.period ?? null, frequency: opts.component.frequency },
    });
  }

  /** Stable identity of a fee across agreement versions (a new version restates its components; it must not bill them again). */
  feeKey(kind: 'registration' | 'subscription', agreementId: string, label: string, period?: string) {
    const slug = label.trim().toLowerCase().replace(/\s+/g, '-');
    return period ? `${kind}:${agreementId}:${slug}:${period}` : `${kind}:${agreementId}:${slug}`;
  }

  /**
   * One-time registration / onboarding fee: due when the version takes effect (never before), once per agreement and fee label.
   * Called when a version is approved and by the daily billing job, so a future-dated version is billed on its start date.
   */
  async postRegistrationFees(agreementId: string, versionId: string, ownerId: string, at = new Date()): Promise<PostResult[]> {
    const version = await this.prisma.agreementVersion.findUnique({ where: { id: versionId }, include: { components: true, agreement: true } });
    if (!version || version.agreementId !== agreementId || version.agreement.ownerId !== ownerId) throw new NotFoundException('Agreement version not found');
    const inForce = version.status === 'ACTIVE' && version.effectiveFrom <= at && (!version.effectiveTo || version.effectiveTo > at);
    if (!inForce) return [];
    const out: PostResult[] = [];
    for (const component of version.components.filter((c) => c.type === 'REGISTRATION_FEE')) {
      const r = await this.postAgreementFee({ kind: 'REGISTRATION_FEE', key: this.feeKey('registration', agreementId, component.label), ownerId, version, component });
      if (r) out.push(r);
    }
    return out;
  }

  // ───────────────────────── Expenses ─────────────────────────

  /** Terms of the agreement version in force for the owner; `deductExpenses: true` charges approved expenses to the owner's payable. */
  async deductsExpenses(ownerId: string, at = new Date()): Promise<boolean> {
    const version = await this.prisma.agreementVersion.findFirst({
      where: { agreement: { ownerId }, status: 'ACTIVE', effectiveFrom: { lte: at }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }] },
      orderBy: { effectiveFrom: 'desc' },
    });
    return (version?.settlementTerms as { deductExpenses?: unknown } | null)?.deductExpenses === true;
  }

  /**
   * Approved expense/income of an owner.
   *  - Default (owner-paid, "books only"): EXPENSE DR OWNER_EXPENSES / CR BANK; INCOME DR BANK / CR OWNER_INCOME – the owner's
   *    operating P&L is kept, the platform payable is untouched.
   *  - Agreement terms `deductExpenses: true` (settled through the platform): EXPENSE DR OWNER_PAYABLE / CR OWNER_EXPENSES and
   *    INCOME DR OWNER_INCOME / CR OWNER_PAYABLE – the owner statement moves and settlements deduct/add it.
   */
  async postExpense(expenseId: string, actor?: AuthUser | null): Promise<PostResult> {
    const key = `expense:${expenseId}:approval`;
    const dup = await this.posted(key);
    if (dup) return dup;
    const expense = await this.prisma.expense.findUnique({ where: { id: expenseId }, include: { category: true } });
    if (!expense) throw new NotFoundException('Expense not found');
    if (expense.status !== 'APPROVED') throw new ConflictException('Only approved expenses are posted.');
    const amount = toPaise(expense.amount);
    const income = expense.category.kind === 'INCOME';
    const kind = income ? 'INCOME' : STAFF_PAYMENT_CATEGORIES.includes(expense.category.code) ? 'STAFF_PAYMENT' : 'EXPENSE';
    const settledThrough = await this.deductsExpenses(expense.ownerId);
    const ownerId = expense.ownerId;
    const text = `${expense.category.name}${expense.payee ? ` – ${expense.payee}` : ''}${expense.description ? `: ${expense.description}` : ''}`;
    const tag = income ? TAG.INCOME : TAG.EXPENSE;
    const lines: PostLine[] = [];
    const ledger: PostLedgerEntry[] = [];
    if (settledThrough) {
      if (income) {
        lines.push({ account: 'OWNER_INCOME', direction: 'DEBIT', amount, ownerId, memo: memo(tag, text) });
        lines.push({ account: 'OWNER_PAYABLE', direction: 'CREDIT', amount, ownerId, memo: memo(tag, text) });
        ledger.push({ ownerId, entryType: tag, description: text, amount });
      } else {
        lines.push({ account: 'OWNER_PAYABLE', direction: 'DEBIT', amount, ownerId, memo: memo(tag, text) });
        lines.push({ account: 'OWNER_EXPENSES', direction: 'CREDIT', amount, ownerId, memo: memo(tag, text) });
        ledger.push({ ownerId, entryType: tag, description: text, amount: -amount });
      }
    } else if (income) {
      lines.push({ account: 'BANK', direction: 'DEBIT', amount, ownerId, memo: memo(tag, text) });
      lines.push({ account: 'OWNER_INCOME', direction: 'CREDIT', amount, ownerId, memo: memo(tag, text) });
    } else {
      lines.push({ account: 'OWNER_EXPENSES', direction: 'DEBIT', amount, ownerId, memo: memo(tag, text) });
      lines.push({ account: 'BANK', direction: 'CREDIT', amount, ownerId, memo: memo(tag, text) });
    }
    return this.ledger.post({
      kind,
      idempotencyKey: key,
      description: `${income ? 'Income' : 'Expense'}: ${text}`,
      currency: expense.currency,
      ownerId,
      busId: expense.busId,
      tripId: expense.tripId,
      expenseId: expense.id,
      categoryId: expense.categoryId,
      occurredAt: new Date(),
      lines,
      ledger,
      createdByUserId: actor?.id ?? expense.approvedByUserId,
      snapshot: { category: { id: expense.categoryId, code: expense.category.code, kind: expense.category.kind }, incurredOn: expense.incurredOn, settledThroughPlatform: settledThrough, amount: fromPaise(amount) },
    });
  }

  // ───────────────────────── Adjustment ─────────────────────────

  /** Manual correction of an owner's payable; the platform revenue account is the counter-entry. */
  async postAdjustment(input: {
    ownerId: string;
    direction: 'CREDIT_OWNER' | 'DEBIT_OWNER';
    amount: number;
    reason: string;
    description?: string;
    busId?: string | null;
    tripId?: string | null;
    bookingId?: string | null;
    actor: AuthUser;
    key?: string;
  }): Promise<PostResult> {
    const amount = toPaise(input.amount);
    const owner = await this.prisma.busOwner.findUnique({ where: { id: input.ownerId }, select: { id: true } });
    if (!owner) throw new NotFoundException('Owner not found');
    const currency = await this.engine.get('financial.currency', { ownerId: input.ownerId });
    const credit = input.direction === 'CREDIT_OWNER';
    const text = input.description ?? input.reason;
    const ownerId = input.ownerId;
    const lines: PostLine[] = [
      { account: 'OWNER_PAYABLE', direction: credit ? 'CREDIT' : 'DEBIT', amount, ownerId, memo: memo(TAG.ADJUSTMENT, text) },
      { account: 'PLATFORM_REVENUE', direction: credit ? 'DEBIT' : 'CREDIT', amount, memo: memo(TAG.ADJUSTMENT, text) },
    ];
    const post: PostInput = {
      kind: 'ADJUSTMENT',
      idempotencyKey: input.key ?? `adjustment:${randomUUID()}`,
      description: `Adjustment: ${text}`,
      currency,
      ownerId,
      busId: input.busId,
      tripId: input.tripId,
      bookingId: input.bookingId,
      lines,
      ledger: [{ ownerId, entryType: TAG.ADJUSTMENT, description: text, amount: credit ? amount : -amount }],
      createdByUserId: input.actor.id,
      snapshot: { reason: input.reason, direction: input.direction, amount: fromPaise(amount) },
    };
    return this.ledger.post(post);
  }
}
