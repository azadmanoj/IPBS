import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BusinessClock } from '../common/business-clock';
import { AuthUser } from '../common/decorators';
import { ownerFilter } from '../common/owner-scope';
import { LedgerQueryService } from '../finance/ledger-query.service';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { REVENUE_STATUSES } from '../reports/reports.service';
import { OverviewQuery } from './dto/overview.dto';

const DAY = 86_400_000;
const num = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;
const int = (v: unknown) => Number(v ?? 0);
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

/**
 * Metric catalogue returned with every response so the UI (and API consumers) show exactly what each number means and
 * which date it is bucketed by. Nothing here is estimated: every value is an aggregate of stored rows.
 */
export const METRIC_DEFINITIONS = {
  bookings: { label: 'Bookings', dateBasis: 'Booking confirmation time (confirmedAt)', definition: 'Bookings confirmed in the period, whatever their status is now.' },
  cancellations: { label: 'Cancellations', dateBasis: 'Cancellation time (cancelledAt)', definition: 'Confirmed bookings that were cancelled in the period.' },
  bookedSales: { label: 'Booked ticket sales', dateBasis: 'Booking confirmation time (confirmedAt)', definition: 'Customer-paid total (fare + taxes + fees − discount) of confirmed, non-cancelled bookings. An operational figure: it is NOT settled revenue and says nothing about ledger posting.' },
  refundsProcessed: { label: 'Refunds processed', dateBasis: 'Refund processing time (processedAt)', definition: 'Refunds with status PROCESSED in the period, from the payment records.' },
  collectionsPosted: { label: 'Collections posted to ledger', dateBasis: 'Ledger transaction time (occurredAt)', definition: 'Customer payments recorded in the double-entry ledger, net of reversals. Only POSTED events count; legacy, failed and pending events are shown separately.' },
  refundsPosted: { label: 'Refunds posted to ledger', dateBasis: 'Ledger transaction time (occurredAt)', definition: 'Refund pay-outs recorded in the ledger, net of reversals.' },
  platformCommission: { label: 'Platform commission (posted)', dateBasis: 'Ledger transaction time (occurredAt)', definition: 'Per-booking commission credited to platform revenue under approved agreements, net of commission returned on refunds. Excludes tax on commission.' },
  otherPlatformFees: { label: 'Other agreement fees (posted)', dateBasis: 'Ledger transaction time (occurredAt)', definition: 'Registration, subscription and profit-share fees posted to platform revenue.' },
  ownerPayable: { label: 'Owner payable balance', dateBasis: 'As of now (not date-filtered, not route-filtered)', definition: 'Sum of the latest running balance of each owner ledger. Positive = the platform owes owners; negative = owners owe the platform.' },
  unposted: { label: 'Not yet in the ledger', dateBasis: 'Payment time (paidAt)', definition: 'Successful payments whose financial posting is not POSTED (legacy, failed, pending or not started). These amounts are never counted as settled revenue.' },
  activeOwners: { label: 'Active owners', dateBasis: 'As of now', definition: 'Owners with status ACTIVE.' },
  activeBuses: { label: 'Active buses', dateBasis: 'As of now', definition: 'Buses marked active whose owner is ACTIVE.' },
  upcomingTrips: { label: 'Upcoming trips', dateBasis: 'As of now', definition: 'Active trips departing after the current time.' },
  occupancy: { label: 'Occupancy', dateBasis: 'Journey date (in the period)', definition: 'Booked seats ÷ bookable seats (blocked seats excluded) on active trips whose journey date is in the period.' },
  availableSeats: { label: 'Available seats', dateBasis: 'As of now', definition: 'Seats still AVAILABLE on active trips departing after the current time.' },
  pendingApprovals: { label: 'Pending approvals', dateBasis: 'As of now', definition: 'Items waiting for a decision. Only areas you are allowed to view are listed.' },
} as const;

interface Bucket {
  date: string;
  bookings: number;
  bookedSales: number;
  cancellations: number;
}

@Injectable()
export class DashboardOverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: BusinessClock,
    private readonly engine: ConfigEngine,
    private readonly ledgerQuery: LedgerQueryService,
  ) {}

  private async window(q: OverviewQuery, ownerId?: string) {
    const tz = await this.clock.tz({ ownerId });
    const to = q.to ?? BusinessClock.ymd(new Date(), tz);
    const from = q.from ?? BusinessClock.ymd(new Date(BusinessClock.dayStart(to, tz).getTime() - 29 * DAY), tz);
    if (from > to) throw new BadRequestException({ code: 'INVALID_RANGE', message: '"from" must not be after "to".' });
    const start = BusinessClock.dayStart(from, tz);
    const end = BusinessClock.dayStart(BusinessClock.ymd(new Date(BusinessClock.dayStart(to, tz).getTime() + 36 * 3_600_000), tz), tz);
    const days = Math.round((end.getTime() - start.getTime()) / DAY);
    return { tz, from, to, start, end, days };
  }

  async overview(user: AuthUser, q: OverviewQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    const can = (p: string) => user.permissions.includes(p);
    const now = new Date();
    const w = await this.window(q, ownerId);
    const currency = await this.engine.get('financial.currency', { ownerId });

    const ownerB = ownerId ? Prisma.sql`AND b."ownerId" = ${ownerId}::uuid` : Prisma.empty;
    const routeT = Prisma.sql`${q.routeId ? Prisma.sql`AND t."routeId" = ${q.routeId}::uuid` : Prisma.empty} ${q.busId ? Prisma.sql`AND t."busId" = ${q.busId}::uuid` : Prisma.empty}`;
    const ownerT = ownerId ? Prisma.sql`AND t."ownerId" = ${ownerId}::uuid` : Prisma.empty;
    const monthly = w.days > 92;
    const bucketOf = (col: string) => (monthly ? Prisma.sql`to_char((${Prisma.raw(col)} AT TIME ZONE ${w.tz}), 'YYYY-MM')` : Prisma.sql`to_char((${Prisma.raw(col)} AT TIME ZONE ${w.tz})::date, 'YYYY-MM-DD')`);
    const statuses = Prisma.join([...REVENUE_STATUSES]);

    const [bookingRows, cancelRows, refundRow, occupancyRows, upcomingRow, networkRow, upcomingTrips] = await Promise.all([
      this.prisma.$queryRaw<Array<{ bucket: string; bookings: number; sales: number }>>(Prisma.sql`
        SELECT ${bucketOf('b."confirmedAt"')} AS bucket, COUNT(*)::int AS bookings,
               COALESCE(SUM(b."totalAmount") FILTER (WHERE b.status::text IN (${statuses})), 0)::float8 AS sales
        FROM "Booking" b JOIN "Trip" t ON t.id = b."tripId"
        WHERE b."confirmedAt" >= ${w.start} AND b."confirmedAt" < ${w.end} ${ownerB} ${routeT} GROUP BY 1`),
      this.prisma.$queryRaw<Array<{ bucket: string; n: number }>>(Prisma.sql`
        SELECT ${bucketOf('b."cancelledAt"')} AS bucket, COUNT(*)::int AS n
        FROM "Booking" b JOIN "Trip" t ON t.id = b."tripId"
        WHERE b.status::text = 'CANCELLED' AND b."confirmedAt" IS NOT NULL AND b."cancelledAt" >= ${w.start} AND b."cancelledAt" < ${w.end} ${ownerB} ${routeT} GROUP BY 1`),
      this.prisma.$queryRaw<Array<{ n: number; amount: number }>>(Prisma.sql`
        SELECT COUNT(*)::int AS n, COALESCE(SUM(r.amount), 0)::float8 AS amount
        FROM "Refund" r JOIN "Booking" b ON b.id = r."bookingId" JOIN "Trip" t ON t.id = b."tripId"
        WHERE r.status::text = 'PROCESSED' AND r."processedAt" >= ${w.start} AND r."processedAt" < ${w.end} ${ownerB} ${routeT}`),
      this.prisma.$queryRaw<Array<{ bucket: string; trips: number; capacity: number; booked: number }>>(Prisma.sql`
        SELECT to_char(t."journeyDate", ${monthly ? 'YYYY-MM' : 'YYYY-MM-DD'}) AS bucket, COUNT(DISTINCT t.id)::int AS trips,
               COUNT(s.id) FILTER (WHERE s.status::text <> 'BLOCKED')::int AS capacity, COUNT(s.id) FILTER (WHERE s.status::text = 'BOOKED')::int AS booked
        FROM "Trip" t JOIN "TripSeat" s ON s."tripId" = t.id
        WHERE t."isActive" AND t."journeyDate" >= ${new Date(`${w.from}T00:00:00Z`)} AND t."journeyDate" <= ${new Date(`${w.to}T00:00:00Z`)} ${ownerT} ${routeT}
        GROUP BY 1`),
      this.prisma.$queryRaw<Array<{ trips: number; bookable: number; booked: number; available: number }>>(Prisma.sql`
        SELECT COUNT(DISTINCT t.id)::int AS trips, COUNT(s.id) FILTER (WHERE s.status::text <> 'BLOCKED')::int AS bookable,
               COUNT(s.id) FILTER (WHERE s.status::text = 'BOOKED')::int AS booked, COUNT(s.id) FILTER (WHERE s.status::text = 'AVAILABLE')::int AS available
        FROM "Trip" t JOIN "TripSeat" s ON s."tripId" = t.id WHERE t."isActive" AND t."departureTime" > ${now} ${ownerT} ${routeT}`),
      this.network(ownerId, q.busId),
      this.prisma.trip.findMany({
        where: { ...(ownerId ? { ownerId } : {}), ...(q.routeId ? { routeId: q.routeId } : {}), ...(q.busId ? { busId: q.busId } : {}), isActive: true, departureTime: { gt: now } },
        orderBy: { departureTime: 'asc' },
        take: 6,
        include: { route: { include: { sourceCity: true, destinationCity: true } }, bus: true, seats: { select: { status: true } } },
      }),
    ]);

    const routes = await this.routeTable(w, ownerId, q.routeId, q.busId);

    const buckets = new Map<string, Bucket>();
    const slot = (date: string) => buckets.get(date) ?? buckets.set(date, { date, bookings: 0, bookedSales: 0, cancellations: 0 }).get(date)!;
    for (const r of bookingRows) Object.assign(slot(r.bucket), { bookings: int(r.bookings), bookedSales: num(r.sales) });
    for (const r of cancelRows) slot(r.bucket).cancellations = int(r.n);
    const occByBucket = new Map(occupancyRows.map((r) => [r.bucket, r]));
    const keys = this.bucketKeys(w.from, w.to, monthly);
    const trend = keys.map((date) => {
      const b = buckets.get(date) ?? { date, bookings: 0, bookedSales: 0, cancellations: 0 };
      const o = occByBucket.get(date);
      return { ...b, trips: int(o?.trips), seatCapacity: int(o?.capacity), seatsBooked: int(o?.booked), occupancyPercent: pct(int(o?.booked), int(o?.capacity)) };
    });

    const bookingsTotal = trend.reduce((n, r) => n + r.bookings, 0);
    const salesTotal = Math.round(trend.reduce((n, r) => n + r.bookedSales * 100, 0)) / 100;
    const cancelTotal = trend.reduce((n, r) => n + r.cancellations, 0);
    const capacity = occupancyRows.reduce((n, r) => n + int(r.capacity), 0);
    const booked = occupancyRows.reduce((n, r) => n + int(r.booked), 0);

    const result: Record<string, unknown> = {
      generatedAt: now,
      period: { from: w.from, to: w.to, timezone: w.tz, granularity: monthly ? 'MONTH' : 'DAY', days: w.days },
      currency,
      filters: { ownerId: ownerId ?? null, routeId: q.routeId ?? null, busId: q.busId ?? null },
      definitions: METRIC_DEFINITIONS,
      operations: {
        bookings: bookingsTotal,
        cancellations: cancelTotal,
        bookedSales: salesTotal,
        refundsProcessed: { count: int(refundRow[0]?.n), amount: num(refundRow[0]?.amount) },
        occupancy: { percent: pct(booked, capacity), seatsBooked: booked, seatCapacity: capacity, trips: occupancyRows.reduce((n, r) => n + int(r.trips), 0) },
        upcoming: { trips: int(upcomingRow[0]?.trips), bookableSeats: int(upcomingRow[0]?.bookable), seatsBooked: int(upcomingRow[0]?.booked), availableSeats: int(upcomingRow[0]?.available), occupancyPercent: pct(int(upcomingRow[0]?.booked), int(upcomingRow[0]?.bookable)) },
        ...networkRow,
      },
      trends: { buckets: trend, routes },
      upcomingTrips: upcomingTrips.map((t) => {
        const bookable = t.seats.filter((s) => s.status !== 'BLOCKED').length;
        return {
          id: t.id, route: `${t.route.sourceCity.name} → ${t.route.destinationCity.name}`, bus: t.bus.name, departureTime: t.departureTime,
          seatsBooked: t.seats.filter((s) => s.status === 'BOOKED').length, bookableSeats: bookable, availableSeats: t.seats.filter((s) => s.status === 'AVAILABLE').length,
        };
      }),
      pendingApprovals: await this.approvals(user, ownerId),
    };

    result.finance = can('finance.view') ? await this.finance(user, w, ownerId, q.routeId, q.busId, ownerB, routeT) : null;
    return result;
  }

  private bucketKeys(from: string, to: string, monthly: boolean) {
    const out: string[] = [];
    if (monthly) {
      let y = Number(from.slice(0, 4));
      let m = Number(from.slice(5, 7));
      const endKey = to.slice(0, 7);
      for (;;) {
        const key = `${y}-${String(m).padStart(2, '0')}`;
        out.push(key);
        if (key >= endKey) break;
        m += 1;
        if (m > 12) { m = 1; y += 1; }
      }
      return out;
    }
    for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY) out.push(new Date(t).toISOString().slice(0, 10));
    return out;
  }

  private async routeTable(w: { start: Date; end: Date; from: string; to: string }, ownerId: string | undefined, routeId: string | undefined, busId?: string) {
    const bookings = await this.prisma.booking.findMany({
      where: { ...(ownerId ? { ownerId } : {}), status: { in: [...REVENUE_STATUSES] }, confirmedAt: { gte: w.start, lt: w.end }, ...(routeId || busId ? { trip: { ...(routeId ? { routeId } : {}), ...(busId ? { busId } : {}) } } : {}) },
      select: { totalAmount: true, _count: { select: { passengers: true } }, trip: { select: { routeId: true, route: { select: { sourceCity: { select: { name: true } }, destinationCity: { select: { name: true } } } } } } },
    });
    const map = new Map<string, { routeId: string; route: string; bookings: number; passengers: number; bookedSales: number }>();
    for (const b of bookings) {
      const row = map.get(b.trip.routeId) ?? { routeId: b.trip.routeId, route: `${b.trip.route.sourceCity.name} → ${b.trip.route.destinationCity.name}`, bookings: 0, passengers: 0, bookedSales: 0 };
      row.bookings += 1;
      row.passengers += b._count.passengers;
      row.bookedSales = Math.round((row.bookedSales + Number(b.totalAmount)) * 100) / 100;
      map.set(b.trip.routeId, row);
    }
    const occ = await this.prisma.$queryRaw<Array<{ routeId: string; capacity: number; booked: number }>>(Prisma.sql`
      SELECT t."routeId" AS "routeId", COUNT(s.id) FILTER (WHERE s.status::text <> 'BLOCKED')::int AS capacity, COUNT(s.id) FILTER (WHERE s.status::text = 'BOOKED')::int AS booked
      FROM "Trip" t JOIN "TripSeat" s ON s."tripId" = t.id
      WHERE t."isActive" AND t."journeyDate" >= ${new Date(`${w.from}T00:00:00Z`)} AND t."journeyDate" <= ${new Date(`${w.to}T00:00:00Z`)}
        ${ownerId ? Prisma.sql`AND t."ownerId" = ${ownerId}::uuid` : Prisma.empty} ${routeId ? Prisma.sql`AND t."routeId" = ${routeId}::uuid` : Prisma.empty} ${busId ? Prisma.sql`AND t."busId" = ${busId}::uuid` : Prisma.empty} GROUP BY 1`);
    const occMap = new Map(occ.map((o) => [o.routeId, o]));
    return [...map.values()]
      .map((r) => ({ ...r, occupancyPercent: pct(int(occMap.get(r.routeId)?.booked), int(occMap.get(r.routeId)?.capacity)) }))
      .sort((a, b) => b.bookedSales - a.bookedSales);
  }

  private async network(ownerId?: string, busId?: string) {
    const [owners, buses] = await Promise.all([
      this.prisma.busOwner.count({ where: { status: 'ACTIVE', ...(ownerId ? { id: ownerId } : {}) } }),
      this.prisma.bus.count({ where: { isActive: true, approvalStatus: 'APPROVED', owner: { status: 'ACTIVE' }, ...(ownerId ? { ownerId } : {}), ...(busId ? { id: busId } : {}) } }),
    ]);
    return { activeOwners: owners, activeBuses: buses };
  }

  private async finance(user: AuthUser, w: { start: Date; end: Date }, ownerId: string | undefined, routeId: string | undefined, busId: string | undefined, ownerB: Prisma.Sql, routeT: Prisma.Sql) {
    const ownerTx = ownerId ? Prisma.sql`AND tx."ownerId" = ${ownerId}::uuid` : Prisma.empty;
    const routeTx = Prisma.sql`${routeId ? Prisma.sql`AND tr."routeId" = ${routeId}::uuid` : Prisma.empty} ${busId ? Prisma.sql`AND tx."busId" = ${busId}::uuid` : Prisma.empty}`;
    const [ledger] = await this.prisma.$queryRaw<Array<Record<string, number | null>>>(Prisma.sql`
      SELECT
        COALESCE(SUM(CASE WHEN l.account = 'CUSTOMER_COLLECTIONS' AND split_part(l.memo, ':', 1) = 'CUSTOMER_PAYMENT' THEN CASE WHEN l.direction = 'DEBIT' THEN l.amount ELSE -l.amount END END), 0)::float8 AS collections,
        COALESCE(SUM(CASE WHEN l.account = 'CUSTOMER_COLLECTIONS' AND split_part(l.memo, ':', 1) = 'REFUND_PAYOUT' THEN CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END END), 0)::float8 AS refunds,
        COALESCE(SUM(CASE WHEN l.account = 'PLATFORM_REVENUE' AND split_part(l.memo, ':', 1) IN ('COMMISSION', 'COMMISSION_REVERSAL') THEN CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END END), 0)::float8 AS commission,
        COALESCE(SUM(CASE WHEN l.account = 'TAX_PAYABLE' AND split_part(l.memo, ':', 1) IN ('COMMISSION_TAX', 'COMMISSION_TAX_REVERSAL') THEN CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END END), 0)::float8 AS "commissionTax",
        COALESCE(SUM(CASE WHEN l.account = 'PLATFORM_REVENUE' AND split_part(l.memo, ':', 1) IN ('REGISTRATION_FEE', 'SUBSCRIPTION_FEE', 'PROFIT_SHARE') THEN CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END END), 0)::float8 AS "otherFees",
        COUNT(DISTINCT tx.id)::int AS transactions
      FROM "FinancialTransaction" tx JOIN "FinancialTransactionLine" l ON l."transactionId" = tx.id LEFT JOIN "Trip" tr ON tr.id = tx."tripId"
      WHERE tx."occurredAt" >= ${w.start} AND tx."occurredAt" < ${w.end} ${ownerTx} ${routeTx}`);

    const status = (col: string) => Prisma.raw(`COALESCE(${col}::text, 'NOT_STARTED')`);
    const payments = await this.prisma.$queryRaw<Array<{ status: string; n: number; amount: number }>>(Prisma.sql`
      SELECT ${status('fp.status')} AS status, COUNT(*)::int AS n, COALESCE(SUM(p.amount), 0)::float8 AS amount
      FROM "Payment" p JOIN "Booking" b ON b.id = p."bookingId" JOIN "Trip" t ON t.id = b."tripId"
      LEFT JOIN "FinancialPosting" fp ON fp."paymentId" = p.id AND fp.kind::text = 'COLLECTION'
      WHERE p.status::text IN ('SUCCESS', 'REFUNDED') AND b."confirmedAt" IS NOT NULL AND p."paidAt" >= ${w.start} AND p."paidAt" < ${w.end} ${ownerB} ${routeT} GROUP BY 1`);
    const refunds = await this.prisma.$queryRaw<Array<{ status: string; n: number; amount: number }>>(Prisma.sql`
      SELECT ${status('fp.status')} AS status, COUNT(*)::int AS n, COALESCE(SUM(r.amount), 0)::float8 AS amount
      FROM "Refund" r JOIN "Booking" b ON b.id = r."bookingId" JOIN "Trip" t ON t.id = b."tripId"
      LEFT JOIN "FinancialPosting" fp ON fp."refundId" = r.id AND fp.kind::text = 'REFUND'
      WHERE r.status::text = 'PROCESSED' AND r."processedAt" >= ${w.start} AND r."processedAt" < ${w.end} ${ownerB} ${routeT} GROUP BY 1`);
    const group = (rows: Array<{ status: string; n: number; amount: number }>) => {
      const by = Object.fromEntries(rows.map((r) => [r.status, { count: int(r.n), amount: num(r.amount) }]));
      const posted = by.POSTED ?? { count: 0, amount: 0 };
      const notApplicable = by.NOT_APPLICABLE ?? { count: 0, amount: 0 };
      const unposted = rows.filter((r) => !['POSTED', 'NOT_APPLICABLE'].includes(r.status));
      return {
        byStatus: by,
        posted,
        notApplicable,
        notPosted: { count: unposted.reduce((n, r) => n + int(r.n), 0), amount: Math.round(unposted.reduce((n, r) => n + num(r.amount) * 100, 0)) / 100 },
      };
    };

    const balances = await this.ledgerQuery.balances(user, { ownerId });
    return {
      collectionsPosted: num(ledger?.collections),
      refundsPosted: num(ledger?.refunds),
      platformCommission: num(ledger?.commission),
      commissionTax: num(ledger?.commissionTax),
      otherPlatformFees: num(ledger?.otherFees),
      ledgerTransactions: int(ledger?.transactions),
      ownerPayable: { outstandingPayable: balances.totals.outstandingPayable, outstandingReceivable: balances.totals.outstandingReceivable, net: balances.totals.net, availableForSettlement: balances.totals.availableForSettlement, onHold: balances.totals.onHold, owners: balances.owners.length },
      unposted: { collections: group(payments), refunds: group(refunds) },
    };
  }

  private async approvals(user: AuthUser, ownerId?: string) {
    const can = (...p: string[]) => p.some((c) => user.permissions.includes(c));
    const o = ownerId ? { ownerId } : {};
    /** `link` is null when the decision cannot be made in the admin console yet (no screen) – the count is still shown. */
    const items: Array<{ key: string; label: string; count: number; link: string | null }> = [];
    const push = async (key: string, label: string, link: string | null, run: () => Promise<number>) => items.push({ key, label, link, count: await run() });

    if (!ownerId && can('owners.view')) {
      await push('owners', 'Owners awaiting approval', '/owners?status=PENDING_APPROVAL', () => this.prisma.busOwner.count({ where: { status: 'PENDING_APPROVAL' } }));
      await push('ownerChanges', 'Owner change requests', '/owners?tab=changes', () => this.prisma.ownerChangeRequest.count({ where: { status: 'PENDING' } }));
    }
    if (can('buses.approve')) {
      await push('buses', 'Buses awaiting approval', '/buses?status=PENDING_APPROVAL', () => this.prisma.bus.count({ where: { approvalStatus: 'PENDING_APPROVAL', ...o } }));
      await push('busDocuments', 'Bus documents awaiting review', '/fleet?tab=buses', () => this.prisma.busDocument.count({ where: { status: 'PENDING', bus: o } }));
    }
    if (can('trips.view')) {
      await push('tripChanges', 'Trip cancel / reschedule requests', '/trips?tab=requests', () => this.prisma.tripChangeRequest.count({ where: { status: 'PENDING', ...o } }));
    }
    if (can('pricing.approve')) {
      await push('pricing', 'Pricing rules awaiting approval', '/pricing?tab=rules', () => this.prisma.pricingRule.count({ where: { status: 'PENDING', ...o } }));
    }
    if (can('agreements.view')) {
      await push('agreements', 'Agreement versions awaiting approval', '/agreements?status=PENDING_APPROVAL', () => this.prisma.agreementVersion.count({ where: { status: 'PENDING_APPROVAL', agreement: o } }));
    }
    if (can('settlements.view')) {
      await push('settlements', 'Settlements awaiting approval', '/finance?tab=settlements&status=PENDING_APPROVAL', () => this.prisma.ownerSettlement.count({ where: { status: 'PENDING_APPROVAL', ...o } }));
    }
    if (can('expenses.approve')) {
      await push('expenses', 'Expenses awaiting approval', '/expenses', () => this.prisma.expense.count({ where: { status: 'SUBMITTED', ...o } }));
    }
    if (can('config.approve')) {
      await push('config', 'Configuration changes awaiting approval', '/config?tab=approvals', () => this.prisma.configurationVersion.count({ where: { status: 'PENDING' } }));
    }
    if (can('bookings.view')) {
      await push('cancellations', 'Cancellation requests', '/bookings?status=CANCELLATION_REQUESTED', () => this.prisma.booking.count({ where: { status: 'CANCELLATION_REQUESTED', ...o } }));
    }
    if (can('finance.view')) {
      await push('failedPostings', 'Failed financial postings', '/finance?tab=postings&status=FAILED', () => this.prisma.financialPosting.count({ where: { status: 'FAILED', ...o } }));
    }
    return items;
  }
}
