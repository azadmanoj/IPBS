import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { OwnerLedger, OwnerSettlement, Prisma } from '@prisma/client';
import { BusinessClock } from '../common/business-clock';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { ownerFilter } from '../common/owner-scope';
import { fromPaise, toPaise } from '../common/utils';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSettlementDto, SettlementQuery } from './dto/settlements.dto';
import { DATE_RE } from './dto/expenses.dto';
import { dayRange, memo, money, SETTLEMENT_BUCKETS, TAG } from './finance.types';
import { LedgerService } from './ledger.service';
import { payoutView } from './settlement-payouts.service';

export type SettlementOutcome = 'CREATED' | 'EXISTING' | 'NOTHING_TO_SETTLE' | 'BELOW_MINIMUM';

export interface SettlementResult {
  outcome: SettlementOutcome;
  settlement: ReturnType<typeof view> | null;
  netPayable?: number;
  minimumPayout?: number;
  eligibleEntries?: number;
}

const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
function addMonths(ymd: string, n: number) {
  const d = new Date(`${ymd}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}
const dayNumber = (ymd: string) => Math.floor(Date.parse(`${ymd}T00:00:00Z`) / 86_400_000);

/** Start of the period of `frequency` that ends on `endYmd`. */
export function periodStartFor(frequency: string, endYmd: string): string {
  switch (frequency) {
    case 'DAILY': return addDays(endYmd, -1);
    case 'WEEKLY': return addDays(endYmd, -7);
    case 'FORTNIGHTLY': return addDays(endYmd, -14);
    case 'MONTHLY': return addMonths(endYmd, -1);
    case 'QUARTERLY': return addMonths(endYmd, -3);
    default: throw new BadRequestException(`Unsupported settlement frequency ${frequency}`);
  }
}

/** Is a settlement due on this business day for the frequency? (the daily job generates on the first day of each period) */
export function isSettlementDue(frequency: string, ymd: string): boolean {
  const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay();
  switch (frequency) {
    case 'DAILY': return true;
    case 'WEEKLY': return dow === 1;
    case 'FORTNIGHTLY': return dow === 1 && Math.floor(dayNumber(ymd) / 7) % 2 === 0;
    case 'MONTHLY': return ymd.endsWith('-01');
    case 'QUARTERLY': return ymd.endsWith('-01') && ['01', '04', '07', '10'].includes(ymd.slice(5, 7));
    default: return false;
  }
}

const include = {
  owner: { select: { id: true, code: true, displayName: true } },
  bankAccount: { select: { id: true, accountHolderName: true, bankName: true, accountLast4: true, ifscOrSwift: true, verificationStatus: true } },
} satisfies Prisma.OwnerSettlementInclude;
type SettlementRow = Prisma.OwnerSettlementGetPayload<{ include: typeof include }>;

function view(s: SettlementRow) {
  return {
    ...s,
    grossCollections: money(s.grossCollections), commission: money(s.commission), taxes: money(s.taxes), refunds: money(s.refunds),
    expensesDeducted: money(s.expensesDeducted), adjustments: money(s.adjustments), netPayable: money(s.netPayable),
  };
}

export function bucketize(entries: Array<Pick<OwnerLedger, 'entryType' | 'amount'>>) {
  const sum = (types: readonly string[]) => entries.filter((e) => types.includes(e.entryType)).reduce((n, e) => n + toPaise(e.amount), 0);
  const known = new Set<string>([...SETTLEMENT_BUCKETS.gross, ...SETTLEMENT_BUCKETS.commission, ...SETTLEMENT_BUCKETS.taxes, ...SETTLEMENT_BUCKETS.refunds, ...SETTLEMENT_BUCKETS.expenses]);
  const grossCollections = sum(SETTLEMENT_BUCKETS.gross);
  const commission = -sum(SETTLEMENT_BUCKETS.commission);
  const taxes = -sum(SETTLEMENT_BUCKETS.taxes);
  const refunds = -sum(SETTLEMENT_BUCKETS.refunds);
  const expensesDeducted = -sum(SETTLEMENT_BUCKETS.expenses);
  const adjustments = entries.filter((e) => !known.has(e.entryType)).reduce((n, e) => n + toPaise(e.amount), 0);
  return { grossCollections, commission, taxes, refunds, expensesDeducted, adjustments, netPayable: grossCollections - commission - taxes - refunds - expensesDeducted + adjustments };
}

@Injectable()
export class SettlementsService {
  private readonly logger = new Logger(SettlementsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ConfigEngine,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  // ───────────────────────── Queries ─────────────────────────

  async list(user: AuthUser, q: SettlementQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    const range = dayRange(q.from, q.to, await this.engine.get('platform.timezone', { ownerId }));
    const where: Prisma.OwnerSettlementWhereInput = {
      ...(ownerId ? { ownerId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(range.gte || range.lt ? { periodEnd: range } : {}),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.ownerSettlement.findMany({ where, include, orderBy: [{ periodEnd: 'desc' }, { createdAt: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.ownerSettlement.count({ where }),
    ]);
    return paginate(rows.map(view), total, page, pageSize);
  }

  private async load(user: AuthUser | null, id: string): Promise<SettlementRow> {
    const s = await this.prisma.ownerSettlement.findUnique({ where: { id }, include });
    if (!s || (user?.ownerId && s.ownerId !== user.ownerId)) throw new NotFoundException('Settlement not found');
    return s;
  }

  async get(user: AuthUser, id: string) {
    const s = await this.load(user, id);
    const [links, transactions, payouts] = await Promise.all([
      this.prisma.settlementLedgerLink.findMany({ where: { settlementId: id }, include: { ledgerEntry: true }, orderBy: { ledgerEntry: { createdAt: 'asc' } } }),
      this.prisma.financialTransaction.findMany({ where: { settlementId: id }, select: { id: true, kind: true, occurredAt: true } }),
      this.prisma.settlementPayout.findMany({ where: { settlementId: id }, orderBy: { createdAt: 'asc' } }),
    ]);
    return {
      ...view(s),
      payouts: payouts.map(payoutView),
      entries: links.map((l) => ({ ...l.ledgerEntry, amount: money(l.ledgerEntry.amount), balanceAfter: money(l.ledgerEntry.balanceAfter) })),
      transactions,
    };
  }

  // ───────────────────────── Creation ─────────────────────────

  private async resolvePeriod(ownerId: string, dto: { periodStart?: string; periodEnd?: string }, frequency: string) {
    const tz = await this.engine.get('platform.timezone', { ownerId });
    const parse = (v: string, edge: 'start' | 'end') => {
      if (!DATE_RE.test(v)) return new Date(v);
      return BusinessClock.dayStart(edge === 'start' ? v : addDays(v, 1), tz);
    };
    const periodEnd = dto.periodEnd ? parse(dto.periodEnd, 'end') : BusinessClock.dayStart(BusinessClock.ymd(new Date(), tz), tz);
    const periodStart = dto.periodStart
      ? parse(dto.periodStart, 'start')
      : BusinessClock.dayStart(periodStartFor(frequency, BusinessClock.ymd(periodEnd, tz)), tz);
    if (Number.isNaN(periodStart.getTime()) || Number.isNaN(periodEnd.getTime()) || periodStart >= periodEnd) {
      throw new BadRequestException({ code: 'INVALID_PERIOD', message: 'periodStart must be before periodEnd.' });
    }
    return { periodStart, periodEnd };
  }

  /** Creates (or returns the existing) settlement for the owner and period; `settlements.manage` callers only. */
  async create(user: AuthUser | null, dto: CreateSettlementDto): Promise<SettlementResult> {
    const ownerId = user ? ownerFilter(user, dto.ownerId)! : dto.ownerId;
    return this.createForOwner(user, ownerId, dto);
  }

  async createForOwner(user: AuthUser | null, ownerId: string, dto: { periodStart?: string; periodEnd?: string; notes?: string }): Promise<SettlementResult> {
    const owner = await this.prisma.busOwner.findUnique({ where: { id: ownerId }, select: { id: true } });
    if (!owner) throw new NotFoundException('Owner not found');
    const ctx = { ownerId };
    const [frequency, minimum, currency] = await Promise.all([
      this.engine.get('settlement.frequency', ctx),
      this.engine.get('settlement.minimum_payout', ctx),
      this.engine.get('financial.currency', ctx),
    ]);
    const { periodStart, periodEnd } = await this.resolvePeriod(ownerId, dto, frequency);
    const base = `${ownerId}:${periodStart.toISOString()}:${periodEnd.toISOString()}`;

    const prior = await this.prisma.ownerSettlement.findMany({ where: { idempotencyKey: { startsWith: `${base}:v` } }, include, orderBy: { createdAt: 'asc' } });
    const live = prior.filter((s) => s.status !== 'CANCELLED').pop();
    if (live) return { outcome: 'EXISTING', settlement: view(live) };

    try {
      const created = await this.prisma.$transaction(async (tx): Promise<SettlementResult> => {
        await this.ledger.lockOwner(tx, ownerId);
        const entries = await tx.ownerLedger.findMany({
          where: { ownerId, availableOn: { lte: periodEnd }, settledIn: null, entryType: { not: TAG.SETTLEMENT_PAYOUT } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        if (!entries.length) return { outcome: 'NOTHING_TO_SETTLE', settlement: null, eligibleEntries: 0 };

        const bank = await tx.ownerBankAccount.findFirst({ where: { ownerId, isPrimary: true, isActive: true, verificationStatus: 'VERIFIED' } });
        if (!bank) throw new ConflictException({ code: 'NO_VERIFIED_BANK_ACCOUNT', message: 'The owner has no verified primary bank account; payouts are blocked.' });

        const b = bucketize(entries);
        const minimumPaise = toPaise(minimum);
        if (b.netPayable <= 0 || b.netPayable < minimumPaise) {
          return { outcome: 'BELOW_MINIMUM', settlement: null, netPayable: fromPaise(b.netPayable), minimumPayout: minimum, eligibleEntries: entries.length };
        }
        const settlement = await tx.ownerSettlement.create({
          data: {
            ownerId, periodStart, periodEnd, currency, frequency,
            grossCollections: fromPaise(b.grossCollections), commission: fromPaise(b.commission), taxes: fromPaise(b.taxes), refunds: fromPaise(b.refunds),
            expensesDeducted: fromPaise(b.expensesDeducted), adjustments: fromPaise(b.adjustments), netPayable: fromPaise(b.netPayable),
            status: 'DRAFT', idempotencyKey: `${base}:v${prior.length + 1}`, bankAccountId: bank.id, createdByUserId: user?.id ?? null, notes: dto.notes ?? null,
            links: { create: entries.map((e) => ({ ledgerEntryId: e.id })) },
          },
          include,
        });
        return { outcome: 'CREATED', settlement: view(settlement), eligibleEntries: entries.length };
      }, { timeout: 30_000, maxWait: 20_000 });

      if (created.outcome === 'CREATED' && created.settlement) {
        const s = created.settlement;
        await this.audit.log({
          actor: user, action: 'SETTLEMENT_CREATED', entityType: 'OwnerSettlement', entityId: s.id, ownerId,
          after: { period: [periodStart, periodEnd], netPayable: s.netPayable, entries: created.eligibleEntries, bank: s.bankAccount },
        });
      }
      return created;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const dup = await this.prisma.ownerSettlement.findFirst({ where: { idempotencyKey: { startsWith: `${base}:v` }, status: { not: 'CANCELLED' } }, include });
        if (dup) return { outcome: 'EXISTING', settlement: view(dup) };
      }
      throw e;
    }
  }

  // ───────────────────────── Workflow ─────────────────────────

  private async lockedTransition(id: string, fn: (tx: Prisma.TransactionClient, s: OwnerSettlement) => Promise<void>) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "OwnerSettlement" WHERE id = ${id}::uuid FOR UPDATE`;
      const s = await tx.ownerSettlement.findUnique({ where: { id } });
      if (!s) throw new NotFoundException('Settlement not found');
      await fn(tx, s);
    }, { timeout: 30_000, maxWait: 20_000 });
  }

  private conflict(s: OwnerSettlement, action: string) {
    return new ConflictException({ code: 'INVALID_STATE', message: `A ${s.status} settlement cannot be ${action}.` });
  }

  async submit(user: AuthUser, id: string) {
    const before = await this.load(user, id);
    await this.lockedTransition(id, async (tx, s) => {
      if (s.status !== 'DRAFT') throw this.conflict(s, 'submitted');
      await tx.ownerSettlement.update({ where: { id }, data: { status: 'PENDING_APPROVAL' } });
    });
    await this.audit.log({ actor: user, action: 'SETTLEMENT_SUBMITTED', entityType: 'OwnerSettlement', entityId: id, ownerId: before.ownerId, before: { status: before.status }, after: { status: 'PENDING_APPROVAL' } });
    return view(await this.load(user, id));
  }

  async approve(user: AuthUser, id: string) {
    const before = await this.load(user, id);
    const approvalRequired = await this.engine.get('settlement.approval_required', { ownerId: before.ownerId });
    await this.lockedTransition(id, async (tx, s) => {
      const ok = approvalRequired ? s.status === 'PENDING_APPROVAL' : ['DRAFT', 'PENDING_APPROVAL'].includes(s.status);
      if (!ok) throw this.conflict(s, 'approved');
      if (approvalRequired) await this.engine.assertIndependentApprover(s.createdByUserId, user.id, 'settlement');
      await tx.ownerSettlement.update({ where: { id }, data: { status: 'APPROVED', approvedByUserId: user.id, approvedAt: new Date() } });
    });
    await this.audit.log({ actor: user, action: 'SETTLEMENT_APPROVED', entityType: 'OwnerSettlement', entityId: id, ownerId: before.ownerId, before: { status: before.status }, after: { status: 'APPROVED', netPayable: money(before.netPayable) } });
    return view(await this.load(user, id));
  }

  async cancel(user: AuthUser, id: string, reason: string) {
    const before = await this.load(user, id);
    await this.lockedTransition(id, async (tx, s) => {
      // APPROVED covers a settlement whose payout failed; one with a live payout is PAYOUT_PENDING / PAID and cannot be cancelled.
      if (!['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(s.status)) throw this.conflict(s, 'cancelled');
      // Release the ledger entries so the next settlement picks them up again.
      await tx.settlementLedgerLink.deleteMany({ where: { settlementId: id } });
      await tx.ownerSettlement.update({ where: { id }, data: { status: 'CANCELLED', notes: [s.notes, `Cancelled: ${reason}`].filter(Boolean).join(' | ') } });
    });
    await this.audit.log({ actor: user, action: 'SETTLEMENT_CANCELLED', entityType: 'OwnerSettlement', entityId: id, ownerId: before.ownerId, before: { status: before.status }, after: { status: 'CANCELLED' }, reason });
    return view(await this.load(user, id));
  }

  // ───────────────────────── Scheduled generation ─────────────────────────

  /** Daily job: generates DRAFT settlements for owners whose frequency makes today a settlement day. Idempotent. */
  @Cron('0 2 * * *')
  async scheduled() {
    try {
      await this.generate({});
    } catch (e) {
      this.logger.error(`Settlement generation failed: ${(e as Error).message}`);
    }
  }

  /** `force` ignores the frequency calendar (manual "generate now"). */
  async generate(opts: { ownerId?: string; force?: boolean; at?: Date }) {
    const at = opts.at ?? new Date();
    const tz = await this.engine.get('platform.timezone');
    const ymd = BusinessClock.ymd(at, tz);
    const owners = opts.ownerId
      ? [{ ownerId: opts.ownerId }]
      : await this.prisma.ownerLedger.findMany({ where: { settledIn: null, entryType: { not: TAG.SETTLEMENT_PAYOUT } }, distinct: ['ownerId'], select: { ownerId: true } });
    const out = { created: 0, existing: 0, skipped: 0, belowMinimum: 0, errors: [] as Array<{ ownerId: string; error: string }> };
    for (const { ownerId } of owners) {
      try {
        const frequency = await this.engine.get('settlement.frequency', { ownerId });
        if (!opts.force && !isSettlementDue(frequency, ymd)) {
          out.skipped += 1;
          continue;
        }
        const r = await this.createForOwner(null, ownerId, {});
        if (r.outcome === 'CREATED') out.created += 1;
        else if (r.outcome === 'EXISTING') out.existing += 1;
        else if (r.outcome === 'BELOW_MINIMUM') out.belowMinimum += 1;
        else out.skipped += 1;
      } catch (e) {
        const error = (e as Error).message;
        this.logger.warn(`Settlement generation skipped for owner ${ownerId}: ${error}`);
        out.errors.push({ ownerId, error });
      }
    }
    return out;
  }
}
