import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { ownerFilter } from '../common/owner-scope';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { BalancesQuery, CommissionSummaryQuery, OwnerLedgerQuery, StatementQuery, TransactionQuery } from './dto/ledger.dto';
import { dayRange, money, serializeTxn } from './finance.types';

const ledgerEntry = <T extends { amount: Prisma.Decimal; balanceAfter: Prisma.Decimal }>(e: T) => ({ ...e, amount: money(e.amount), balanceAfter: money(e.balanceAfter) });

/** Read side of the ledger: transactions, owner statements and balances. Owner users are confined to their own owner. */
@Injectable()
export class LedgerQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ConfigEngine,
  ) {}

  private tz(ownerId?: string) {
    return this.engine.get('platform.timezone', { ownerId });
  }

  async transactions(user: AuthUser, q: TransactionQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    const range = dayRange(q.from, q.to, await this.tz(ownerId));
    const where: Prisma.FinancialTransactionWhereInput = {
      ...(ownerId ? { ownerId } : {}),
      ...(q.busId ? { busId: q.busId } : {}),
      ...(q.tripId ? { tripId: q.tripId } : {}),
      ...(q.bookingId ? { bookingId: q.bookingId } : {}),
      ...(q.kind ? { kind: q.kind } : {}),
      ...(range.gte || range.lt ? { occurredAt: range } : {}),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.financialTransaction.findMany({
        where,
        // Owner users only see the lines that concern them (platform-internal accounts such as gateway costs stay hidden).
        include: { lines: user.ownerId ? { where: { ownerId: user.ownerId } } : true, ledger: true },
        orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.financialTransaction.count({ where }),
    ]);
    return paginate(rows.map(serializeTxn), total, page, pageSize);
  }

  async transaction(user: AuthUser, id: string) {
    const t = await this.prisma.financialTransaction.findUnique({
      where: { id },
      include: { lines: user.ownerId ? { where: { ownerId: user.ownerId } } : true, ledger: true, reversedBy: { select: { id: true } } },
    });
    if (!t || (user.ownerId && t.ownerId !== user.ownerId)) throw new NotFoundException('Transaction not found');
    return serializeTxn(t);
  }

  private async assertOwner(ownerId: string) {
    const owner = await this.prisma.busOwner.findUnique({ where: { id: ownerId }, select: { id: true, displayName: true, code: true } });
    if (!owner) throw new NotFoundException('Owner not found');
    return owner;
  }

  async ownerLedger(user: AuthUser, ownerParam: string, q: OwnerLedgerQuery) {
    const ownerId = ownerFilter(user, ownerParam)!;
    await this.assertOwner(ownerId);
    const range = dayRange(q.from, q.to, await this.tz(ownerId));
    const where: Prisma.OwnerLedgerWhereInput = { ownerId, ...(range.gte || range.lt ? { createdAt: range } : {}) };
    const dir = q.order ?? 'asc';
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total, balance] = await Promise.all([
      this.prisma.ownerLedger.findMany({
        where,
        include: { transaction: { select: { kind: true, bookingId: true, tripId: true, busId: true, refundId: true, expenseId: true, settlementId: true } }, settledIn: { select: { settlementId: true } } },
        orderBy: [{ createdAt: dir }, { id: dir }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.ownerLedger.count({ where }),
      this.prisma.ownerLedger.findFirst({ where: { ownerId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { balanceAfter: true, currency: true } }),
    ]);
    const result = paginate(rows.map(ledgerEntry), total, page, pageSize);
    return { ...result, meta: { ...result.meta, currentBalance: money(balance?.balanceAfter ?? 0), currency: balance?.currency ?? null } };
  }

  /** Opening balance, entries and closing balance for a period (inclusive calendar days). */
  async statement(user: AuthUser, ownerParam: string, q: StatementQuery) {
    const ownerId = ownerFilter(user, ownerParam)!;
    const owner = await this.assertOwner(ownerId);
    const range = dayRange(q.from, q.to, await this.tz(ownerId));
    const before = await this.prisma.ownerLedger.findFirst({ where: { ownerId, createdAt: { lt: range.gte! } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    const entries = await this.prisma.ownerLedger.findMany({
      where: { ownerId, createdAt: { gte: range.gte, lt: range.lt } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: { transaction: { select: { kind: true, bookingId: true, tripId: true, busId: true } } },
    });
    const opening = money(before?.balanceAfter ?? 0);
    const closing = entries.length ? money(entries[entries.length - 1].balanceAfter) : opening;
    const credits = entries.filter((e) => Number(e.amount) > 0).reduce((n, e) => n + Math.round(Number(e.amount) * 100), 0) / 100;
    const debits = entries.filter((e) => Number(e.amount) < 0).reduce((n, e) => n + Math.round(Number(e.amount) * 100), 0) / 100;
    return {
      owner,
      from: q.from,
      to: q.to,
      currency: entries[0]?.currency ?? before?.currency ?? null,
      openingBalance: opening,
      entries: entries.map(ledgerEntry),
      totals: { credits, debits: Math.abs(debits) },
      closingBalance: closing,
    };
  }

  statementCsvRows(s: Awaited<ReturnType<LedgerQueryService['statement']>>) {
    return [
      { date: s.from, type: 'OPENING_BALANCE', description: 'Opening balance', amount: '', balance: s.openingBalance },
      ...s.entries.map((e) => ({ date: e.occurredAt, type: e.entryType, description: e.description, amount: e.amount, balance: e.balanceAfter })),
      { date: s.to, type: 'CLOSING_BALANCE', description: 'Closing balance', amount: '', balance: s.closingBalance },
    ];
  }

  /** Outstanding payable per owner (platform: everyone; owner users: themselves). */
  async balances(user: AuthUser, q: BalancesQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    const now = new Date();
    const rows = await this.prisma.$queryRaw<
      Array<{ ownerId: string; displayName: string; code: string; balance: Prisma.Decimal | null; currency: string | null; available: Prisma.Decimal; onHold: Prisma.Decimal; inSettlements: Prisma.Decimal }>
    >`
      SELECT o.id AS "ownerId", o."displayName", o.code,
        (SELECT x."balanceAfter" FROM "OwnerLedger" x WHERE x."ownerId" = o.id ORDER BY x."createdAt" DESC, x.id DESC LIMIT 1) AS balance,
        (SELECT x.currency FROM "OwnerLedger" x WHERE x."ownerId" = o.id ORDER BY x."createdAt" DESC, x.id DESC LIMIT 1) AS currency,
        COALESCE(SUM(l.amount) FILTER (WHERE s.id IS NULL AND l."availableOn" <= ${now}), 0) AS available,
        COALESCE(SUM(l.amount) FILTER (WHERE s.id IS NULL AND l."availableOn" > ${now}), 0) AS "onHold",
        COALESCE(SUM(l.amount) FILTER (WHERE s.id IS NOT NULL AND st.status <> 'PAID'), 0) AS "inSettlements"
      FROM "BusOwner" o
      JOIN "OwnerLedger" l ON l."ownerId" = o.id
      LEFT JOIN "SettlementLedgerLink" s ON s."ledgerEntryId" = l.id
      LEFT JOIN "OwnerSettlement" st ON st.id = s."settlementId"
      WHERE true ${ownerId ? Prisma.sql`AND o.id = ${ownerId}::uuid` : Prisma.empty}
      GROUP BY o.id, o."displayName", o.code
      ORDER BY o."displayName"`;
    const owners = rows.map((r) => ({
      ownerId: r.ownerId, code: r.code, displayName: r.displayName, currency: r.currency,
      balance: money(r.balance), availableForSettlement: money(r.available), onHold: money(r.onHold), inOpenSettlements: money(r.inSettlements),
    }));
    const sum = (f: (o: (typeof owners)[number]) => number) => Math.round(owners.reduce((n, o) => n + f(o) * 100, 0)) / 100;
    return {
      totals: {
        outstandingPayable: sum((o) => Math.max(0, o.balance)),
        outstandingReceivable: sum((o) => Math.min(0, o.balance)),
        net: sum((o) => o.balance),
        availableForSettlement: sum((o) => o.availableForSettlement),
        onHold: sum((o) => o.onHold),
        inOpenSettlements: sum((o) => o.inOpenSettlements),
      },
      owners,
    };
  }

  /**
   * Commission actually posted to the ledger, grouped by owner and the agreement that priced each booking (read from the immutable
   * transaction snapshot). Net of commission returned on refunds. Only POSTED transactions exist in the ledger, so nothing unposted is counted.
   */
  async commissionSummary(user: AuthUser, q: CommissionSummaryQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    const range = dayRange(q.from, q.to, await this.tz(ownerId));
    const rows = await this.prisma.$queryRaw<
      Array<{ ownerId: string; agreementId: string | null; collections: number; collected: Prisma.Decimal | null; commission: Prisma.Decimal | null; commissionTax: Prisma.Decimal | null; returned: Prisma.Decimal | null; otherFees: Prisma.Decimal | null }>
    >`
      SELECT tx."ownerId" AS "ownerId",
        COALESCE(tx.snapshot->'agreement'->>'agreementId', (SELECT c.snapshot->'agreement'->>'agreementId' FROM "FinancialTransaction" c WHERE c.id::text = tx.snapshot->>'collectionTransactionId')) AS "agreementId",
        COUNT(DISTINCT tx.id) FILTER (WHERE tx.kind = 'TICKET_COLLECTION')::int AS collections,
        SUM(CASE WHEN l.account = 'CUSTOMER_COLLECTIONS' AND split_part(l.memo, ':', 1) = 'CUSTOMER_PAYMENT' THEN CASE WHEN l.direction = 'DEBIT' THEN l.amount ELSE -l.amount END END) AS collected,
        SUM(CASE WHEN l.account = 'PLATFORM_REVENUE' AND split_part(l.memo, ':', 1) IN ('COMMISSION', 'COMMISSION_REVERSAL') THEN CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END END) AS commission,
        SUM(CASE WHEN l.account = 'TAX_PAYABLE' AND split_part(l.memo, ':', 1) IN ('COMMISSION_TAX', 'COMMISSION_TAX_REVERSAL') THEN CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END END) AS "commissionTax",
        SUM(CASE WHEN l.account = 'PLATFORM_REVENUE' AND split_part(l.memo, ':', 1) = 'COMMISSION_REVERSAL' THEN CASE WHEN l.direction = 'DEBIT' THEN l.amount ELSE -l.amount END END) AS returned,
        SUM(CASE WHEN l.account = 'PLATFORM_REVENUE' AND split_part(l.memo, ':', 1) IN ('REGISTRATION_FEE', 'SUBSCRIPTION_FEE', 'PROFIT_SHARE') THEN CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END END) AS "otherFees"
      FROM "FinancialTransaction" tx JOIN "FinancialTransactionLine" l ON l."transactionId" = tx.id
      WHERE tx."ownerId" IS NOT NULL ${ownerId ? Prisma.sql`AND tx."ownerId" = ${ownerId}::uuid` : Prisma.empty}
        ${range.gte ? Prisma.sql`AND tx."occurredAt" >= ${range.gte}` : Prisma.empty} ${range.lt ? Prisma.sql`AND tx."occurredAt" < ${range.lt}` : Prisma.empty}
      GROUP BY 1, 2 HAVING SUM(CASE WHEN l.account IN ('PLATFORM_REVENUE', 'TAX_PAYABLE') AND split_part(l.memo, ':', 1) IN ('COMMISSION', 'COMMISSION_REVERSAL', 'COMMISSION_TAX', 'COMMISSION_TAX_REVERSAL', 'REGISTRATION_FEE', 'SUBSCRIPTION_FEE', 'PROFIT_SHARE') THEN 1 ELSE 0 END) > 0 OR COUNT(*) FILTER (WHERE tx.kind = 'TICKET_COLLECTION') > 0
      ORDER BY 1, 2`;
    const owners = await this.prisma.busOwner.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.ownerId))] } }, select: { id: true, displayName: true, code: true } });
    const agreementIds = [...new Set(rows.map((r) => r.agreementId).filter((x): x is string => !!x))];
    const agreements = await this.prisma.ownerAgreement.findMany({ where: { id: { in: agreementIds } }, select: { id: true, title: true } });
    const ownerName = new Map(owners.map((o) => [o.id, o]));
    const agreementName = new Map(agreements.map((a) => [a.id, a.title]));
    const items = rows.map((r) => ({
      ownerId: r.ownerId, ownerName: ownerName.get(r.ownerId)?.displayName ?? null, ownerCode: ownerName.get(r.ownerId)?.code ?? null,
      agreementId: r.agreementId, agreementName: r.agreementId ? agreementName.get(r.agreementId) ?? null : null,
      collections: r.collections, collected: money(r.collected), commission: money(r.commission), commissionTax: money(r.commissionTax), commissionReturnedOnRefunds: money(r.returned), otherAgreementFees: money(r.otherFees),
    }));
    const sum = (f: (i: (typeof items)[number]) => number) => Math.round(items.reduce((n, i) => n + f(i) * 100, 0)) / 100;
    return { items, totals: { collections: items.reduce((n, i) => n + i.collections, 0), collected: sum((i) => i.collected), commission: sum((i) => i.commission), commissionTax: sum((i) => i.commissionTax), commissionReturnedOnRefunds: sum((i) => i.commissionReturnedOnRefunds), otherAgreementFees: sum((i) => i.otherAgreementFees) } };
  }
}
