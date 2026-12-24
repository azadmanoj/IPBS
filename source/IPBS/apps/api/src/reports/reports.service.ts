import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BusinessClock } from '../common/business-clock';
import { maskName } from '../common/pii';
import { PrismaService } from '../prisma/prisma.service';

export const REVENUE_STATUSES = ['CONFIRMED', 'COMPLETED', 'CANCELLATION_REQUESTED'] as const;

const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

/**
 * Operational reports. Every report takes an optional `ownerId`; callers pass the *forced* owner for owner users
 * (see `ownerFilter`), which is how data isolation is enforced. The business timezone comes from configuration.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: BusinessClock,
  ) {}

  private async range(ownerId: string | undefined, from?: string, to?: string, defaultDays = 30) {
    const tz = await this.clock.tz({ ownerId });
    const toDay = to ?? BusinessClock.ymd(new Date(), tz);
    const fromDay = from ?? BusinessClock.ymd(addDays(BusinessClock.dayStart(toDay, tz), -(defaultDays - 1)), tz);
    return { tz, fromDay, toDay, start: BusinessClock.dayStart(fromDay, tz), end: BusinessClock.dayStart(BusinessClock.ymd(addDays(BusinessClock.dayStart(toDay, tz), 1.5), tz), tz) };
  }

  private ownerSql(ownerId?: string) {
    return ownerId ? Prisma.sql`AND "ownerId" = ${ownerId}::uuid` : Prisma.empty;
  }

  /** Revenue = total of bookings that are paid and not cancelled, bucketed by confirmation day (business timezone). */
  async dailyRevenue(from?: string, to?: string, ownerId?: string) {
    const { tz, fromDay, start, end } = await this.range(ownerId, from, to);
    const rows = await this.prisma.$queryRaw<Array<{ date: string; bookings: number; revenue: number }>>(Prisma.sql`
      SELECT to_char(("confirmedAt" AT TIME ZONE ${tz})::date, 'YYYY-MM-DD') AS date,
             COUNT(*)::int AS bookings,
             COALESCE(SUM("totalAmount"), 0)::float8 AS revenue
      FROM "Booking"
      WHERE "confirmedAt" >= ${start} AND "confirmedAt" < ${end}
        AND status::text IN ('CONFIRMED','COMPLETED','CANCELLATION_REQUESTED') ${this.ownerSql(ownerId)}
      GROUP BY 1 ORDER BY 1`);
    const byDate = new Map(rows.map((r) => [r.date, r]));
    const out: Array<{ date: string; bookings: number; revenue: number }> = [];
    for (let d = BusinessClock.dayStart(fromDay, tz); d < end; d = addDays(d, 1)) {
      const key = BusinessClock.ymd(new Date(d.getTime() + 3_600_000), tz);
      if (out.some((o) => o.date === key)) continue;
      out.push({ date: key, bookings: byDate.get(key)?.bookings ?? 0, revenue: byDate.get(key)?.revenue ?? 0 });
    }
    return out.filter((o) => o.date >= fromDay);
  }

  async monthlyRevenue(year?: number, ownerId?: string) {
    const tz = await this.clock.tz({ ownerId });
    const y = year ?? Number(BusinessClock.ymd(new Date(), tz).slice(0, 4));
    const start = BusinessClock.dayStart(`${y}-01-01`, tz);
    const end = BusinessClock.dayStart(`${y + 1}-01-01`, tz);
    const rows = await this.prisma.$queryRaw<Array<{ month: string; bookings: number; revenue: number }>>(Prisma.sql`
      SELECT to_char(("confirmedAt" AT TIME ZONE ${tz}), 'YYYY-MM') AS month,
             COUNT(*)::int AS bookings,
             COALESCE(SUM("totalAmount"), 0)::float8 AS revenue
      FROM "Booking"
      WHERE "confirmedAt" >= ${start} AND "confirmedAt" < ${end}
        AND status::text IN ('CONFIRMED','COMPLETED','CANCELLATION_REQUESTED') ${this.ownerSql(ownerId)}
      GROUP BY 1 ORDER BY 1`);
    const byMonth = new Map(rows.map((r) => [r.month, r]));
    return Array.from({ length: 12 }, (_, i) => {
      const key = `${y}-${String(i + 1).padStart(2, '0')}`;
      return { month: key, bookings: byMonth.get(key)?.bookings ?? 0, revenue: byMonth.get(key)?.revenue ?? 0 };
    });
  }

  async routeWise(from?: string, to?: string, ownerId?: string) {
    const { start, end } = await this.range(ownerId, from, to);
    const bookings = await this.prisma.booking.findMany({
      where: { ...(ownerId ? { ownerId } : {}), status: { in: [...REVENUE_STATUSES] }, confirmedAt: { gte: start, lt: end } },
      select: {
        totalAmount: true,
        _count: { select: { passengers: true } },
        trip: { select: { route: { select: { sourceCity: { select: { name: true } }, destinationCity: { select: { name: true } } } } } },
      },
    });
    const map = new Map<string, { route: string; bookings: number; passengers: number; revenue: number }>();
    for (const b of bookings) {
      const route = `${b.trip.route.sourceCity.name} → ${b.trip.route.destinationCity.name}`;
      const row = map.get(route) ?? { route, bookings: 0, passengers: 0, revenue: 0 };
      row.bookings += 1;
      row.passengers += b._count.passengers;
      row.revenue += b.totalAmount.toNumber();
      map.set(route, row);
    }
    return [...map.values()].sort((a, b) => b.revenue - a.revenue);
  }

  async busOccupancy(from?: string, to?: string, ownerId?: string) {
    const { fromDay, toDay } = await this.range(ownerId, from, to);
    const trips = await this.prisma.trip.findMany({
      where: { ...(ownerId ? { ownerId } : {}), isActive: true, journeyDate: { gte: new Date(`${fromDay}T00:00:00Z`), lte: new Date(`${toDay}T00:00:00Z`) } },
      select: { id: true, busId: true, bus: { select: { name: true, registrationNumber: true } }, _count: { select: { seats: true } } },
    });
    const booked = await this.prisma.tripSeat.groupBy({
      by: ['tripId'],
      where: { status: 'BOOKED', tripId: { in: trips.map((t) => t.id) } },
      _count: { _all: true },
    });
    const bookedByTrip = new Map(booked.map((b) => [b.tripId, b._count._all]));
    const map = new Map<string, { bus: string; registration: string; trips: number; seatCapacity: number; seatsBooked: number; occupancyPercent: number }>();
    for (const t of trips) {
      const row = map.get(t.busId) ?? { bus: t.bus.name, registration: t.bus.registrationNumber, trips: 0, seatCapacity: 0, seatsBooked: 0, occupancyPercent: 0 };
      row.trips += 1;
      row.seatCapacity += t._count.seats;
      row.seatsBooked += bookedByTrip.get(t.id) ?? 0;
      map.set(t.busId, row);
    }
    return [...map.values()]
      .map((r) => ({ ...r, occupancyPercent: r.seatCapacity ? Math.round((r.seatsBooked / r.seatCapacity) * 1000) / 10 : 0 }))
      .sort((a, b) => b.occupancyPercent - a.occupancyPercent);
  }

  async payments(from?: string, to?: string, status?: string, ownerId?: string, showCustomer = true) {
    const { start, end } = await this.range(ownerId, from, to);
    const rows = await this.prisma.payment.findMany({
      where: { ...(ownerId ? { booking: { ownerId } } : {}), createdAt: { gte: start, lt: end }, ...(status ? { status: status as never } : {}) },
      include: { booking: { select: { pnr: true, contactName: true } }, refunds: { select: { amount: true, status: true } } },
      orderBy: { createdAt: 'desc' },
      take: 2000,
    });
    return rows.map((p) => ({
      date: p.createdAt.toISOString(),
      pnr: p.booking.pnr,
      customer: showCustomer ? p.booking.contactName : maskName(p.booking.contactName),
      provider: p.provider,
      orderId: p.providerOrderId,
      paymentId: p.providerPaymentId ?? '',
      amount: p.amount.toNumber(),
      status: p.status,
      refunded: p.refunds.filter((r) => r.status === 'PROCESSED').reduce((s, r) => s + r.amount.toNumber(), 0),
    }));
  }
}
