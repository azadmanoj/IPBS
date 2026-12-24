import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BusinessClock } from '../common/business-clock';
import { SETTLEMENT_BUCKETS, TAG } from '../finance/finance.types';
import { PrismaService } from '../prisma/prisma.service';

export const GRANULARITIES = ['day', 'week', 'month'] as const;
export type Granularity = (typeof GRANULARITIES)[number];

export interface FinancialReportFilter {
  from?: string;
  to?: string;
  /** Callers pass the *forced* owner for owner users (see `ownerFilter`) – that is how isolation is enforced. */
  ownerId?: string;
  routeId?: string;
  busId?: string;
  granularity?: Granularity;
  groupBy?: 'owner' | 'bus' | 'route';
}

const num = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;
const nextDay = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const types = (t: readonly string[]) => Prisma.join(t.map((x) => Prisma.sql`${x}`));

/**
 * Financial reports. Every figure comes from a stored record (bookings, refunds, the immutable ledger, approved expenses,
 * settlements) – nothing is estimated – and each report states its date basis:
 *   revenue trends    bookings by confirmation time, cancellations by cancellation time, refunds by the time they were processed
 *   commission        ledger entries by posting time (money recognised by the ledger, not merely booked)
 *   owner payables    the ledger balance right now
 *   expenses & P&L    ledger entries by posting time, expenses by the day they were incurred (approved only)
 * Date boundaries use the business timezone from configuration.
 */
@Injectable()
export class FinancialReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: BusinessClock,
  ) {}

  private async ctx(f: FinancialReportFilter, defaultDays = 30) {
    const tz = await this.clock.tz({ ownerId: f.ownerId });
    const toDay = f.to ?? BusinessClock.ymd(new Date(), tz);
    const fromDay = f.from ?? BusinessClock.ymd(new Date(BusinessClock.dayStart(toDay, tz).getTime() - (defaultDays - 1) * 86_400_000 + 3_600_000), tz);
    const start = BusinessClock.dayStart(fromDay, tz);
    const end = BusinessClock.dayStart(nextDay(toDay), tz);
    const gran: Granularity = f.granularity && GRANULARITIES.includes(f.granularity) ? f.granularity : 'day';
    return { tz, fromDay, toDay, start, end, gran, trunc: Prisma.raw(`'${gran}'`) };
  }

  private bookingScope(f: FinancialReportFilter) {
    return Prisma.sql`${f.ownerId ? Prisma.sql`AND b."ownerId" = ${f.ownerId}::uuid` : Prisma.empty} ${f.routeId ? Prisma.sql`AND t."routeId" = ${f.routeId}::uuid` : Prisma.empty} ${f.busId ? Prisma.sql`AND t."busId" = ${f.busId}::uuid` : Prisma.empty}`;
  }

  private txnScope(f: FinancialReportFilter) {
    return Prisma.sql`${f.ownerId ? Prisma.sql`AND l."ownerId" = ${f.ownerId}::uuid` : Prisma.empty} ${f.routeId ? Prisma.sql`AND tr."routeId" = ${f.routeId}::uuid` : Prisma.empty} ${f.busId ? Prisma.sql`AND ft."busId" = ${f.busId}::uuid` : Prisma.empty}`;
  }

  // ───────────────────────── Booking & revenue trends ─────────────────────────

  async revenueTrends(f: FinancialReportFilter) {
    const { tz, start, end, trunc } = await this.ctx(f);
    const scope = this.bookingScope(f);
    const bucket = (col: Prisma.Sql) => Prisma.sql`to_char(date_trunc(${trunc}, ${col} AT TIME ZONE ${tz}), 'YYYY-MM-DD')`;
    const [booked, cancelled, refunded] = await Promise.all([
      this.prisma.$queryRaw<Array<{ period: string; bookings: number; seats: number; revenue: number }>>(Prisma.sql`
        SELECT ${bucket(Prisma.sql`b."confirmedAt"`)} AS period, COUNT(*)::int AS bookings,
               COALESCE(SUM((SELECT COUNT(*) FROM "Passenger" p WHERE p."bookingId" = b.id)), 0)::int AS seats,
               COALESCE(SUM(b."totalAmount"), 0)::float8 AS revenue
        FROM "Booking" b JOIN "Trip" t ON t.id = b."tripId"
        WHERE b."confirmedAt" >= ${start} AND b."confirmedAt" < ${end} ${scope}
        GROUP BY 1`),
      this.prisma.$queryRaw<Array<{ period: string; cancellations: number }>>(Prisma.sql`
        SELECT ${bucket(Prisma.sql`b."cancelledAt"`)} AS period, COUNT(*)::int AS cancellations
        FROM "Booking" b JOIN "Trip" t ON t.id = b."tripId"
        WHERE b."cancelledAt" >= ${start} AND b."cancelledAt" < ${end} AND b."confirmedAt" IS NOT NULL ${scope}
        GROUP BY 1`),
      this.prisma.$queryRaw<Array<{ period: string; refunds: number }>>(Prisma.sql`
        SELECT ${bucket(Prisma.sql`r."processedAt"`)} AS period, COALESCE(SUM(r.amount), 0)::float8 AS refunds
        FROM "Refund" r JOIN "Booking" b ON b.id = r."bookingId" JOIN "Trip" t ON t.id = b."tripId"
        WHERE r.status = 'PROCESSED' AND r."processedAt" >= ${start} AND r."processedAt" < ${end} ${scope}
        GROUP BY 1`),
    ]);
    const periods = [...new Set([...booked.map((r) => r.period), ...cancelled.map((r) => r.period), ...refunded.map((r) => r.period)])].sort();
    return periods.map((period) => {
      const b = booked.find((r) => r.period === period);
      const revenue = num(b?.revenue);
      const refunds = num(refunded.find((r) => r.period === period)?.refunds);
      return {
        period, bookings: b?.bookings ?? 0, seatsSold: b?.seats ?? 0, cancellations: cancelled.find((r) => r.period === period)?.cancellations ?? 0,
        grossRevenue: revenue, refunds, netRevenue: num(revenue - refunds),
      };
    });
  }

  // ───────────────────────── Platform commission ─────────────────────────

  async commission(f: FinancialReportFilter) {
    const { tz, start, end, trunc } = await this.ctx(f);
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
      SELECT to_char(date_trunc(${trunc}, l."occurredAt" AT TIME ZONE ${tz}), 'YYYY-MM-DD') AS period,
             o.code AS "ownerCode", o."displayName" AS owner,
             COALESCE(SUM(l.amount) FILTER (WHERE l."entryType" = ${TAG.TICKET_FARE}), 0)::float8 AS "fareCollected",
             COALESCE(-SUM(l.amount) FILTER (WHERE l."entryType" = ${TAG.REFUND_FARE}), 0)::float8 AS "fareRefunded",
             COALESCE(-SUM(l.amount) FILTER (WHERE l."entryType" IN (${Prisma.join([TAG.COMMISSION, TAG.COMMISSION_REVERSAL])})), 0)::float8 AS commission,
             COALESCE(-SUM(l.amount) FILTER (WHERE l."entryType" IN (${Prisma.join([TAG.REGISTRATION_FEE, TAG.SUBSCRIPTION_FEE, TAG.PROFIT_SHARE])})), 0)::float8 AS "otherFees",
             COALESCE(-SUM(l.amount) FILTER (WHERE l."entryType" IN (${types(SETTLEMENT_BUCKETS.taxes)})), 0)::float8 AS "taxOnCommission"
      FROM "OwnerLedger" l
      JOIN "BusOwner" o ON o.id = l."ownerId"
      JOIN "FinancialTransaction" ft ON ft.id = l."transactionId"
      LEFT JOIN "Trip" tr ON tr.id = ft."tripId"
      WHERE l."occurredAt" >= ${start} AND l."occurredAt" < ${end} ${this.txnScope(f)}
      GROUP BY 1, 2, 3 ORDER BY 1, 2`);
    return rows.map((r) => ({
      period: r.period, ownerCode: r.ownerCode, owner: r.owner, fareCollected: num(r.fareCollected), fareRefunded: num(r.fareRefunded),
      commission: num(r.commission), otherFees: num(r.otherFees), taxOnCommission: num(r.taxOnCommission),
      platformEarnings: num(Number(r.commission) + Number(r.otherFees)),
    }));
  }

  // ───────────────────────── Owner payables ─────────────────────────

  /** Right-now position of every owner's ledger (route / bus filters do not apply to a running balance). */
  async ownerPayables(f: FinancialReportFilter) {
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
      SELECT o.id AS "ownerId", o.code AS "ownerCode", o."displayName" AS owner,
             COALESCE(SUM(l.amount), 0)::float8 AS balance,
             COALESCE(SUM(l.amount) FILTER (WHERE k."ledgerEntryId" IS NULL AND l."availableOn" > now()), 0)::float8 AS held,
             COALESCE(SUM(l.amount) FILTER (WHERE k."ledgerEntryId" IS NULL AND l."availableOn" <= now()), 0)::float8 AS eligible,
             COALESCE(SUM(l.amount) FILTER (WHERE st.status IN ('DRAFT', 'PENDING_APPROVAL')), 0)::float8 AS "pendingApproval",
             COALESCE(SUM(l.amount) FILTER (WHERE st.status IN ('APPROVED', 'PAYOUT_PENDING')), 0)::float8 AS "approvedPayable"
      FROM "BusOwner" o
      LEFT JOIN "OwnerLedger" l ON l."ownerId" = o.id
      LEFT JOIN "SettlementLedgerLink" k ON k."ledgerEntryId" = l.id
      LEFT JOIN "OwnerSettlement" st ON st.id = k."settlementId"
      ${f.ownerId ? Prisma.sql`WHERE o.id = ${f.ownerId}::uuid` : Prisma.empty}
      GROUP BY o.id ORDER BY o.code`);
    const paid = await this.prisma.settlementPayout.groupBy({ by: ['ownerId'], where: { status: 'CONFIRMED', ...(f.ownerId ? { ownerId: f.ownerId } : {}) }, _sum: { amount: true } });
    const paidBy = new Map(paid.map((p) => [p.ownerId, Number(p._sum.amount ?? 0)]));
    return rows.map((r) => ({
      ownerCode: r.ownerCode, owner: r.owner, held: num(r.held), eligible: num(r.eligible), pendingApproval: num(r.pendingApproval), approvedPayable: num(r.approvedPayable),
      balance: num(r.balance), paidToDate: num(paidBy.get(r.ownerId as string)),
    }));
  }

  // ───────────────────────── Refunds & cancellations ─────────────────────────

  async refundsSummary(f: FinancialReportFilter) {
    const { tz, start, end, trunc } = await this.ctx(f);
    const scope = this.bookingScope(f);
    const bucket = (col: Prisma.Sql) => Prisma.sql`to_char(date_trunc(${trunc}, ${col} AT TIME ZONE ${tz}), 'YYYY-MM-DD')`;
    const [refunds, cancelled] = await Promise.all([
      this.prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
        SELECT ${bucket(Prisma.sql`r."createdAt"`)} AS period,
               COUNT(*)::int AS refunds,
               COALESCE(SUM(r.amount) FILTER (WHERE r.status = 'PROCESSED'), 0)::float8 AS processed,
               COALESCE(SUM(r.amount) FILTER (WHERE r.status = 'PENDING'), 0)::float8 AS pending,
               COALESCE(SUM(r.amount) FILTER (WHERE r.status = 'FAILED'), 0)::float8 AS failed
        FROM "Refund" r JOIN "Booking" b ON b.id = r."bookingId" JOIN "Trip" t ON t.id = b."tripId"
        WHERE r."createdAt" >= ${start} AND r."createdAt" < ${end} ${scope} GROUP BY 1`),
      this.prisma.$queryRaw<Array<{ period: string; cancellations: number }>>(Prisma.sql`
        SELECT ${bucket(Prisma.sql`b."cancelledAt"`)} AS period, COUNT(*)::int AS cancellations
        FROM "Booking" b JOIN "Trip" t ON t.id = b."tripId"
        WHERE b."cancelledAt" >= ${start} AND b."cancelledAt" < ${end} AND b."confirmedAt" IS NOT NULL ${scope} GROUP BY 1`),
    ]);
    const periods = [...new Set([...refunds.map((r) => r.period as string), ...cancelled.map((r) => r.period)])].sort();
    return periods.map((period) => {
      const r = refunds.find((x) => x.period === period);
      return {
        period, cancellations: cancelled.find((c) => c.period === period)?.cancellations ?? 0, refundCount: Number(r?.refunds ?? 0),
        processed: num(r?.processed), pending: num(r?.pending), failed: num(r?.failed),
      };
    });
  }

  async refundDetails(f: FinancialReportFilter) {
    const { start, end } = await this.ctx(f);
    const rows = await this.prisma.refund.findMany({
      where: {
        createdAt: { gte: start, lt: end },
        booking: { ...(f.ownerId ? { ownerId: f.ownerId } : {}), trip: { ...(f.routeId ? { routeId: f.routeId } : {}), ...(f.busId ? { busId: f.busId } : {}) } },
      },
      orderBy: { createdAt: 'desc' },
      take: 5000,
      include: {
        booking: { select: { pnr: true, owner: { select: { code: true } }, trip: { select: { departureTime: true, bus: { select: { registrationNumber: true } } } } } },
        payment: { select: { provider: true, amount: true } },
        request: { select: { id: true } },
      },
    });
    return rows.map((r) => ({
      createdAt: r.createdAt, pnr: r.booking.pnr, ownerCode: r.booking.owner.code, bus: r.booking.trip.bus.registrationNumber, departure: r.booking.trip.departureTime,
      amount: num(r.amount), paymentAmount: num(r.payment.amount), provider: r.payment.provider, status: r.status, source: r.request ? 'REFUND_REQUEST' : 'AUTOMATIC',
      reason: r.reason ?? '', processedAt: r.processedAt, failureReason: r.failureReason ?? '',
    }));
  }

  // ───────────────────────── Occupancy ─────────────────────────

  /** Seats booked ÷ seats offered on trips whose journey date falls in the period. */
  async occupancy(f: FinancialReportFilter) {
    const { fromDay, toDay } = await this.ctx(f);
    const trips = await this.prisma.trip.findMany({
      where: {
        isActive: true, journeyDate: { gte: new Date(`${fromDay}T00:00:00Z`), lte: new Date(`${toDay}T00:00:00Z`) },
        ...(f.ownerId ? { ownerId: f.ownerId } : {}), ...(f.routeId ? { routeId: f.routeId } : {}), ...(f.busId ? { busId: f.busId } : {}),
      },
      select: {
        id: true, busId: true, routeId: true, bus: { select: { name: true, registrationNumber: true } },
        route: { select: { sourceCity: { select: { name: true } }, destinationCity: { select: { name: true } } } }, _count: { select: { seats: true } },
      },
    });
    const booked = await this.prisma.tripSeat.groupBy({ by: ['tripId'], where: { status: 'BOOKED', tripId: { in: trips.map((t) => t.id) } }, _count: { _all: true } });
    const bookedBy = new Map(booked.map((b) => [b.tripId, b._count._all]));
    const byRoute = f.groupBy === 'route';
    const map = new Map<string, { label: string; detail: string; trips: number; seatsOffered: number; seatsBooked: number }>();
    for (const t of trips) {
      const key = byRoute ? t.routeId : t.busId;
      const row = map.get(key) ?? {
        label: byRoute ? `${t.route.sourceCity.name} → ${t.route.destinationCity.name}` : t.bus.name,
        detail: byRoute ? '' : t.bus.registrationNumber, trips: 0, seatsOffered: 0, seatsBooked: 0,
      };
      row.trips += 1;
      row.seatsOffered += t._count.seats;
      row.seatsBooked += bookedBy.get(t.id) ?? 0;
      map.set(key, row);
    }
    return [...map.values()]
      .map((r) => ({
        [byRoute ? 'route' : 'bus']: r.label, ...(byRoute ? {} : { registration: r.detail }), trips: r.trips, seatsOffered: r.seatsOffered, seatsBooked: r.seatsBooked,
        seatsAvailable: r.seatsOffered - r.seatsBooked, occupancyPercent: r.seatsOffered ? Math.round((r.seatsBooked / r.seatsOffered) * 1000) / 10 : 0,
      }))
      .sort((a, b) => (b.occupancyPercent as number) - (a.occupancyPercent as number));
  }

  // ───────────────────────── Expenses and profit / loss ─────────────────────────

  /**
   * Owner operating P&L = ticket fare kept by the owner (after refunds) − commission and platform fees − approved expenses + approved other income.
   * It is the owner's own view and does not depend on how expenses are settled; whether expenses reduce a *profit-share charge*
   * is decided only by the approved agreement (see ProfitShareBilling).
   */
  async expensesAndPnl(f: FinancialReportFilter) {
    const { start, end, fromDay, toDay } = await this.ctx(f);
    const byBus = f.groupBy === 'bus';
    const keyCol = byBus ? Prisma.sql`ft."busId"` : Prisma.sql`l."ownerId"`;
    const ledgerRows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
      SELECT ${keyCol} AS key,
             COALESCE(SUM(l.amount) FILTER (WHERE l."entryType" = ${TAG.TICKET_FARE}), 0)::float8 AS fare,
             COALESCE(-SUM(l.amount) FILTER (WHERE l."entryType" = ${TAG.REFUND_FARE}), 0)::float8 AS refunds,
             COALESCE(-SUM(l.amount) FILTER (WHERE l."entryType" IN (${types([...SETTLEMENT_BUCKETS.commission, ...SETTLEMENT_BUCKETS.taxes])})), 0)::float8 AS charges
      FROM "OwnerLedger" l
      JOIN "FinancialTransaction" ft ON ft.id = l."transactionId"
      LEFT JOIN "Trip" tr ON tr.id = ft."tripId"
      WHERE l."occurredAt" >= ${start} AND l."occurredAt" < ${end} ${byBus ? Prisma.sql`AND ft."busId" IS NOT NULL` : Prisma.empty} ${this.txnScope(f)}
      GROUP BY 1`);
    const expenses = await this.prisma.expense.findMany({
      where: {
        status: 'APPROVED', incurredOn: { gte: new Date(`${fromDay}T00:00:00Z`), lte: new Date(`${toDay}T00:00:00Z`) },
        ...(f.ownerId ? { ownerId: f.ownerId } : {}), ...(f.busId ? { busId: f.busId } : {}), ...(f.routeId ? { trip: { routeId: f.routeId } } : {}),
        ...(byBus ? { busId: { not: null } } : {}),
      },
      select: { ownerId: true, busId: true, amount: true, category: { select: { kind: true } } },
    });
    type Row = { fare: number; refunds: number; charges: number; expenses: number; income: number };
    const map = new Map<string, Row>();
    const row = (k: string) => map.get(k) ?? map.set(k, { fare: 0, refunds: 0, charges: 0, expenses: 0, income: 0 }).get(k)!;
    for (const r of ledgerRows) Object.assign(row(r.key as string), { fare: num(r.fare), refunds: num(r.refunds), charges: num(r.charges) });
    for (const e of expenses) {
      const r = row((byBus ? e.busId : e.ownerId)!);
      if (e.category.kind === 'INCOME') r.income += Number(e.amount);
      else r.expenses += Number(e.amount);
    }
    const labels = byBus
      ? new Map((await this.prisma.bus.findMany({ where: { id: { in: [...map.keys()] } }, select: { id: true, name: true, registrationNumber: true } })).map((b) => [b.id, `${b.name} (${b.registrationNumber})`]))
      : new Map((await this.prisma.busOwner.findMany({ where: { id: { in: [...map.keys()] } }, select: { id: true, displayName: true, code: true } })).map((o) => [o.id, `${o.displayName} (${o.code})`]));
    return [...map.entries()]
      .map(([k, r]) => {
        const revenue = num(r.fare - r.refunds);
        return {
          [byBus ? 'bus' : 'owner']: labels.get(k) ?? k, ticketRevenue: num(r.fare), refunds: num(r.refunds), netRevenue: revenue, commissionAndFees: num(r.charges),
          expenses: num(r.expenses), otherIncome: num(r.income), profitOrLoss: num(revenue - r.charges - r.expenses + r.income),
        };
      })
      .sort((a, b) => String(Object.values(a)[0]).localeCompare(String(Object.values(b)[0])));
  }

  // ───────────────────────── Settlement history ─────────────────────────

  async settlementHistory(f: FinancialReportFilter) {
    const { start, end } = await this.ctx(f, 90);
    const rows = await this.prisma.ownerSettlement.findMany({
      where: { periodEnd: { gte: start, lte: end }, ...(f.ownerId ? { ownerId: f.ownerId } : {}) },
      orderBy: [{ periodEnd: 'desc' }],
      take: 5000,
      include: { owner: { select: { code: true, displayName: true } }, payouts: { where: { status: { in: ['CONFIRMED', 'REVERSED'] } }, orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    return rows.map((s) => ({
      ownerCode: s.owner.code, owner: s.owner.displayName, periodStart: s.periodStart, periodEnd: s.periodEnd, status: s.status, grossCollections: num(s.grossCollections),
      commission: num(s.commission), taxes: num(s.taxes), refunds: num(s.refunds), expensesDeducted: num(s.expensesDeducted), adjustments: num(s.adjustments), netPayable: num(s.netPayable),
      payoutMethod: s.payouts[0]?.method ?? '', paymentReference: s.paymentReference ?? '', paidAt: s.paidAt,
    }));
  }
}
