import { Injectable, Logger } from '@nestjs/common';
import { AgreementComponent, AgreementVersion, PaymentFrequency, Prisma } from '@prisma/client';
import { BusinessClock } from '../common/business-clock';
import { fromPaise, toPaise } from '../common/utils';
import { percentOf } from '../owners/commission.calculator';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { FinalizationService } from './finalization.service';
import { LedgerService } from './ledger.service';
import { memo, PostLedgerEntry, PostLine, TAG } from './finance.types';
import { billingPeriod } from './subscription-billing.service';

const DAY = 86_400_000;
const ms = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`);
const ymdOf = (t: number) => new Date(t).toISOString().slice(0, 10);

export interface Period {
  label: string;
  /** First calendar day (business timezone), inclusive. */
  start: string;
  /** First day after the period (exclusive). */
  end: string;
}

/** The billing period (by the component's frequency) that contains the given calendar day. */
export function periodContaining(frequency: PaymentFrequency, ymd: string): Period | null {
  const label = billingPeriod(frequency, ymd);
  if (!label) return null;
  const t = ms(ymd);
  const d = new Date(t);
  let start: number;
  let end: number;
  switch (frequency) {
    case 'DAILY': start = t; end = t + DAY; break;
    case 'WEEKLY': start = t - ((d.getUTCDay() + 6) % 7) * DAY; end = start + 7 * DAY; break;
    case 'FORTNIGHTLY': start = Math.floor(t / DAY / 14) * 14 * DAY; end = start + 14 * DAY; break;
    case 'MONTHLY': start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); break;
    case 'QUARTERLY': start = Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3, 1); end = Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3 + 3, 1); break;
    case 'YEARLY': start = Date.UTC(d.getUTCFullYear(), 0, 1); end = Date.UTC(d.getUTCFullYear() + 1, 0, 1); break;
    default: return null;
  }
  return { label, start: ymdOf(start), end: ymdOf(end) };
}

/** Up to `count` periods that ended on or before `todayYmd`, newest first. */
export function completedPeriods(frequency: PaymentFrequency, todayYmd: string, count = 12): Period[] {
  const out: Period[] = [];
  let cursor = periodContaining(frequency, todayYmd);
  while (cursor && out.length < count) {
    cursor = periodContaining(frequency, ymdOf(ms(cursor.start) - DAY));
    if (cursor && cursor.end <= todayYmd) out.push(cursor);
  }
  return out;
}

/**
 * PROFIT_SHARE components are charged when their period closes and only once every input is known:
 *   profit = net ticket revenue of the bookings priced under THIS agreement (fares less refunded fares)
 *            + approved income − approved expenses incurred in the period      (before any platform charges)
 * If any expense of the period is still a draft or awaiting approval, nothing is calculated: the period is recorded as a
 * recoverable PROFIT_EXPENSES_PENDING exception and retried with back-off. A loss or zero profit means no charge.
 * Only owner-wide agreements may contain profit share (enforced when the agreement is written).
 * Expenses approved after a period was billed do not re-open it (adjust manually if needed).
 */
@Injectable()
export class ProfitShareBilling {
  private readonly logger = new Logger(ProfitShareBilling.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly engine: ConfigEngine,
    private readonly clock: BusinessClock,
    private readonly finalization: FinalizationService,
  ) {}

  async run(at = new Date(), opts: { force?: boolean } = {}) {
    const out = { posted: 0, notApplicable: 0, blocked: 0, skipped: 0 };
    const versions = await this.prisma.agreementVersion.findMany({
      where: { status: { in: ['ACTIVE', 'EXPIRED', 'TERMINATED'] }, effectiveFrom: { lte: at }, components: { some: { type: 'PROFIT_SHARE' } } },
      include: { agreement: true, components: true },
    });
    for (const v of versions) {
      const tz = await this.clock.tz({ ownerId: v.agreement.ownerId });
      const today = BusinessClock.ymd(at, tz);
      for (const c of v.components.filter((x) => x.type === 'PROFIT_SHARE')) {
        for (const period of completedPeriods(c.frequency, today)) {
          const r = await this.billPeriod(v, c, period, tz, today, at, opts);
          out[r] += 1;
        }
      }
    }
    return out;
  }

  private async billPeriod(v: AgreementVersion & { agreement: { id: string; ownerId: string; scopeType: string } }, c: AgreementComponent, period: Period, tz: string, today: string, at: Date, opts: { force?: boolean }): Promise<'posted' | 'notApplicable' | 'blocked' | 'skipped'> {
    const ownerId = v.agreement.ownerId;
    const sourceKey = `profit-share:${v.id}:${c.id}:${period.label}`;
    const from = period.start > BusinessClock.ymd(v.effectiveFrom, tz) ? period.start : BusinessClock.ymd(v.effectiveFrom, tz);
    const vTo = v.effectiveTo ? BusinessClock.ymd(v.effectiveTo, tz) : null;
    const to = vTo && vTo < period.end ? vTo : period.end;
    if (to <= from || to > today) return 'skipped';

    const existing = await this.prisma.financialPosting.findUnique({ where: { sourceKey } });
    if (existing && ['POSTED', 'NOT_APPLICABLE'].includes(existing.status)) return 'skipped';
    if (existing?.status === 'FAILED' && !opts.force && existing.nextRetryAt && existing.nextRetryAt > at) return 'skipped';

    const ref = { kind: 'PROFIT_SHARE' as const, ownerId };
    const fail = async (code: string, message: string) => {
      await this.finalization.recordPeriodOutcome(sourceKey, ref, { status: 'FAILED', code, message });
      return 'blocked' as const;
    };
    try {
      const currency = await this.engine.get('financial.currency', { ownerId });
      if (currency !== v.currency) return fail('AGREEMENT_CURRENCY_MISMATCH', `The agreement is in ${v.currency} but the owner's books are in ${currency}.`);

      const fromDate = new Date(`${from}T00:00:00.000Z`);
      const toDate = new Date(`${to}T00:00:00.000Z`);
      const pending = await this.prisma.expense.count({ where: { ownerId, status: { in: ['DRAFT', 'SUBMITTED'] }, incurredOn: { gte: fromDate, lt: toDate } } });
      if (pending > 0) return fail('PROFIT_EXPENSES_PENDING', `${pending} expense(s) incurred ${from} – ${ymdOf(ms(to) - DAY)} are still drafts or awaiting approval; profit share cannot be calculated until they are decided.`);

      const instants = { from: BusinessClock.dayStart(from, tz), to: BusinessClock.dayStart(to, tz) };
      const [row] = await this.prisma.$queryRaw<Array<{ net: Prisma.Decimal | null }>>`
        SELECT SUM(CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END) AS net
        FROM "FinancialTransaction" t JOIN "FinancialTransactionLine" l ON l."transactionId" = t.id
        WHERE t."ownerId" = ${ownerId}::uuid AND t."occurredAt" >= ${instants.from} AND t."occurredAt" < ${instants.to}
          AND l.account = 'OWNER_PAYABLE' AND (l.memo LIKE 'TICKET_FARE%' OR l.memo LIKE 'REFUND_FARE%')
          AND (t.snapshot->'agreement'->>'agreementId' = ${v.agreementId}
               OR (t.kind = 'REFUND' AND (SELECT c.snapshot->'agreement'->>'agreementId' FROM "FinancialTransaction" c WHERE c.id::text = t.snapshot->>'collectionTransactionId') = ${v.agreementId}))`;
      const revenue = toPaise(row?.net ?? 0);

      const items = await this.prisma.expense.findMany({ where: { ownerId, status: 'APPROVED', incurredOn: { gte: fromDate, lt: toDate } }, select: { amount: true, category: { select: { kind: true } } } });
      const expenses = items.filter((i) => i.category.kind === 'EXPENSE').reduce((n, i) => n + toPaise(i.amount), 0);
      const income = items.filter((i) => i.category.kind === 'INCOME').reduce((n, i) => n + toPaise(i.amount), 0);
      const profit = revenue + income - expenses;
      const inputs = { period: { label: period.label, from, to }, netTicketRevenue: fromPaise(revenue), approvedIncome: fromPaise(income), approvedExpenses: fromPaise(expenses), profit: fromPaise(profit) };

      if (profit <= 0 || c.rate === null || Number(c.rate) === 0) {
        await this.finalization.recordPeriodOutcome(sourceKey, ref, {
          status: 'NOT_APPLICABLE', note: profit <= 0 ? `No profit in the period (${JSON.stringify(inputs)}); nothing charged` : `Explicit ${c.rate}% profit share; nothing charged`,
        });
        return 'notApplicable';
      }

      let amount = percentOf(profit, Number(c.rate));
      let limitApplied: 'MIN' | 'MAX' | null = null;
      if (c.minAmount !== null && amount < toPaise(c.minAmount)) { amount = toPaise(c.minAmount); limitApplied = 'MIN'; }
      if (c.maxAmount !== null && amount > toPaise(c.maxAmount)) { amount = toPaise(c.maxAmount); limitApplied = 'MAX'; }
      const taxRules = await this.engine.get('tax.rules', { ownerId });
      const taxParts = c.taxCodes.map((code) => {
        const rule = taxRules.find((r) => r.code === code);
        if (!rule) throw Object.assign(new Error(`Tax code ${code} is not configured`), { failureCode: 'TAX_CODE_UNKNOWN' });
        return { code, percent: rule.percent, amount: percentOf(amount, rule.percent) };
      });
      const tax = taxParts.reduce((n, p) => n + p.amount, 0);

      const text = `${c.label} (${period.label})`;
      const lines: PostLine[] = [
        { account: 'OWNER_PAYABLE', direction: 'DEBIT', amount, ownerId, memo: memo(TAG.PROFIT_SHARE, text) },
        { account: 'PLATFORM_REVENUE', direction: 'CREDIT', amount, memo: memo(TAG.PROFIT_SHARE, text) },
      ];
      const ledger: PostLedgerEntry[] = [{ ownerId, entryType: TAG.PROFIT_SHARE, description: text, amount: -amount }];
      if (tax > 0) {
        lines.push({ account: 'OWNER_PAYABLE', direction: 'DEBIT', amount: tax, ownerId, memo: memo(TAG.FEE_TAX, `Tax on ${text}`) });
        lines.push({ account: 'TAX_PAYABLE', direction: 'CREDIT', amount: tax, memo: memo(TAG.FEE_TAX, `Tax on ${text}`) });
        ledger.push({ ownerId, entryType: TAG.FEE_TAX, description: `Tax on ${text}`, amount: -tax });
      }
      const result = await this.ledger.post({
        kind: 'PLATFORM_COMMISSION',
        idempotencyKey: sourceKey,
        description: text,
        currency: v.currency,
        ownerId,
        lines,
        ledger,
        snapshot: {
          version: 1,
          agreement: { agreementId: v.agreementId, versionId: v.id, version: v.version, componentId: c.id },
          rate: Number(c.rate), basis: c.basis, limitApplied, rounding: 'HALF_UP_TO_PAISA', inputs, charge: fromPaise(amount),
          taxes: taxParts.map((p) => ({ ...p, amount: fromPaise(p.amount) })),
        },
      });
      await this.finalization.recordPeriodOutcome(sourceKey, ref, { status: 'POSTED', transactionId: result.transaction.id });
      return 'posted';
    } catch (e) {
      const code = (e as { failureCode?: string }).failureCode ?? (e as { response?: { code?: string } }).response?.code ?? 'UNEXPECTED_ERROR';
      this.logger.warn(`Profit share ${sourceKey} postponed (${code}): ${(e as Error).message}`);
      return fail(code, (e as Error).message.slice(0, 500));
    }
  }
}
