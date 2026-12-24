import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BusinessClock } from '../common/business-clock';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { assertPassengerAccess, canSeePassengers, maskName, maskPhone, redactBookingDto, seesAllBookings } from '../common/pii';
import { BookingsService, bookingInclude } from '../bookings/bookings.service';
import { PrismaService } from '../prisma/prisma.service';
import { REVENUE_STATUSES, ReportsService } from '../reports/reports.service';
import { AdminBookingsQuery } from './dto/admin.dto';

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bookings: BookingsService,
    private readonly reports: ReportsService,
    private readonly clock: BusinessClock,
  ) {}

  async dashboard(actor: AuthUser) {
    const ownerId = ownerFilter(actor);
    const ownerWhere = ownerId ? { ownerId } : {};
    const tz = await this.clock.tz({ ownerId });
    const now = new Date();
    const today = BusinessClock.ymd(now, tz);
    const todayStart = BusinessClock.dayStart(today, tz);
    const tomorrowStart = BusinessClock.dayStart(BusinessClock.ymd(new Date(todayStart.getTime() + 36 * 3_600_000), tz), tz);
    const revenueWhere = { ...ownerWhere, status: { in: [...REVENUE_STATUSES] } } satisfies Prisma.BookingWhereInput;

    const [totalBookings, todayBookings, revenue, todayRevenue, pendingCancellations, seatTotals, upcoming, recent, last7] =
      await Promise.all([
        this.prisma.booking.count({ where: { ...ownerWhere, confirmedAt: { not: null } } }),
        this.prisma.booking.count({ where: { ...ownerWhere, confirmedAt: { gte: todayStart, lt: tomorrowStart } } }),
        this.prisma.booking.aggregate({ where: revenueWhere, _sum: { totalAmount: true } }),
        this.prisma.booking.aggregate({ where: { ...revenueWhere, confirmedAt: { gte: todayStart, lt: tomorrowStart } }, _sum: { totalAmount: true } }),
        this.prisma.booking.count({ where: { ...ownerWhere, status: 'CANCELLATION_REQUESTED' } }),
        this.occupancyForUpcoming(now, ownerId),
        this.prisma.trip.findMany({
          where: { ...ownerWhere, isActive: true, departureTime: { gt: now } },
          orderBy: { departureTime: 'asc' },
          take: 6,
          include: { route: { include: { sourceCity: true, destinationCity: true } }, bus: true, _count: { select: { seats: true } } },
        }),
        this.prisma.booking.findMany({
          where: { ...ownerWhere, confirmedAt: { not: null } },
          orderBy: { confirmedAt: 'desc' },
          take: 8,
          include: bookingInclude,
        }),
        this.reports.dailyRevenue(BusinessClock.ymd(new Date(now.getTime() - 6 * 86_400_000), tz), today, ownerId),
      ]);

    const booked = await this.prisma.tripSeat.groupBy({
      by: ['tripId'],
      where: { tripId: { in: upcoming.map((t) => t.id) }, status: 'BOOKED' },
      _count: { _all: true },
    });
    const bookedMap = new Map(booked.map((b) => [b.tripId, b._count._all]));

    return {
      totalBookings,
      todayBookings,
      revenue: revenue._sum.totalAmount?.toNumber() ?? 0,
      todayRevenue: todayRevenue._sum.totalAmount?.toNumber() ?? 0,
      occupancyPercent: seatTotals,
      pendingCancellations,
      upcomingTrips: upcoming.map((t) => ({
        id: t.id,
        route: `${t.route.sourceCity.name} → ${t.route.destinationCity.name}`,
        bus: t.bus.name,
        departureTime: t.departureTime,
        seatsBooked: bookedMap.get(t.id) ?? 0,
        totalSeats: t._count.seats,
      })),
      recentBookings: recent.map((b) => this.listItem(b, tz, actor)),
      revenueLast7Days: last7,
    };
  }

  private async occupancyForUpcoming(now: Date, ownerId?: string): Promise<number> {
    const tripWhere = { ...(ownerId ? { ownerId } : {}), isActive: true, departureTime: { gt: now } };
    const [total, booked] = await Promise.all([
      this.prisma.tripSeat.count({ where: { trip: tripWhere, status: { not: 'BLOCKED' } } }),
      this.prisma.tripSeat.count({ where: { trip: tripWhere, status: 'BOOKED' } }),
    ]);
    return total ? Math.round((booked / total) * 1000) / 10 : 0;
  }

  private listItem(b: Prisma.BookingGetPayload<{ include: typeof bookingInclude }>, tz: string, actor: AuthUser) {
    const pii = canSeePassengers(actor);
    const pay = b.payments.find((p) => p.status === 'SUCCESS' || p.status === 'REFUNDED') ?? b.payments[0];
    return {
      id: b.id,
      pnr: b.pnr,
      status: b.status,
      route: `${b.trip.route.sourceCity.name} → ${b.trip.route.destinationCity.name}`,
      journeyDate: BusinessClock.ymd(b.trip.departureTime, tz),
      departureTime: b.trip.departureTime,
      passengers: b.passengers.map((p) => (pii ? p.name : maskName(p.name))),
      seats: b.passengers.map((p) => p.seatNumber),
      contactName: pii ? b.contactName : maskName(b.contactName),
      contactPhone: pii ? b.contactPhone : maskPhone(b.contactPhone),
      totalAmount: b.totalAmount.toNumber(),
      paymentStatus: pay?.status ?? 'NONE',
      createdAt: b.createdAt,
      bookedAt: b.confirmedAt ?? b.createdAt,
    };
  }

  async listBookings(q: AdminBookingsQuery, actor: AuthUser) {
    const ownerId = ownerFilter(actor);
    const tz = await this.clock.tz({ ownerId });
    // Searching by passenger name would let a user without passenger access probe names one letter at a time.
    if (q.passenger) assertPassengerAccess(actor);
    const where: Prisma.BookingWhereInput = {
      ...(ownerId ? { ownerId } : {}),
      ...(seesAllBookings(actor) ? {} : { agentUserId: actor.id }),
      ...(q.pnr ? { pnr: { contains: q.pnr.toUpperCase() } } : {}),
      ...(q.status ? { status: q.status as never } : {}),
      ...(q.passenger ? { passengers: { some: { name: { contains: q.passenger, mode: 'insensitive' } } } } : {}),
      ...(q.journeyDate ? { trip: { journeyDate: new Date(`${q.journeyDate}T00:00:00Z`) } } : {}),
      ...(q.paymentStatus ? { payments: { some: { status: q.paymentStatus as never } } } : {}),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [total, rows] = await Promise.all([
      this.prisma.booking.count({ where }),
      this.prisma.booking.findMany({
        where,
        include: bookingInclude,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return paginate(rows.map((b) => this.listItem(b, tz, actor)), total, page, pageSize);
  }

  async getBooking(id: string, actor: AuthUser) {
    const b = await this.prisma.booking.findUnique({ where: { id }, include: bookingInclude });
    if (!b) throw new NotFoundException('Booking not found');
    assertOwnerAccess(actor, b.ownerId);
    if (!seesAllBookings(actor) && b.agentUserId !== actor.id) throw new NotFoundException('Booking not found');
    // Financial finalisation is tracked separately from the booking and payment status (POSTED / PENDING / FAILED / LEGACY / NOT_APPLICABLE).
    const postings = await this.prisma.financialPosting.findMany({ where: { bookingId: id }, select: { kind: true, status: true, failureCode: true, failureMessage: true, attempts: true }, orderBy: { createdAt: 'asc' } });
    return { ...redactBookingDto(await this.bookings.toDto(b, false), actor), financial: { postings, status: postings.length ? (postings.some((p) => p.status === 'FAILED') ? 'FAILED' : postings.some((p) => p.status === 'LEGACY') ? 'LEGACY' : postings.some((p) => p.status === 'PENDING') ? 'PENDING' : 'POSTED') : 'NONE' } };
  }
}
