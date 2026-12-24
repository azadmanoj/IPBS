import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BookingsService } from '../bookings/bookings.service';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess } from '../common/owner-scope';
import { assertPassengerAccess, seesAllBookings } from '../common/pii';
import { fromPaise, toCsv, toPaise } from '../common/utils';
import { AuditService } from '../platform/audit/audit.module';
import { PrismaService } from '../prisma/prisma.service';
import { balanceDue, paymentStatusOf } from './booking-view';

export const BOARDED_ACTION = 'TICKET_BOARDED';

const MANIFEST_STATUSES = ['CONFIRMED', 'COMPLETED', 'CANCELLATION_REQUESTED'] as const;

/** Spreadsheet apps execute cells starting with = + - @ – neutralise them in exports. */
const safeCell = (v: unknown) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

const seatCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

@Injectable()
export class BoardingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bookings: BookingsService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Conductor ticket check. The "boarded" marker is an AuditLog row (action TICKET_BOARDED, entity Booking) – no schema
   * column exists. It is written at most once per booking: a transaction-scoped advisory lock serialises scans of the same
   * ticket, so repeated or concurrent scans return `alreadyBoarded: true` with the first boarding time.
   * Validity window: CONFIRMED bookings until the trip's arrival time (afterwards the ticket is spent).
   * PNR lookups answer 404 for other owners' tickets so PNRs cannot be probed across tenants.
   */
  async verify(actor: AuthUser, pnr: string) {
    const b = await this.prisma.booking.findUnique({ where: { pnr: pnr.trim().toUpperCase() }, select: { id: true } });
    if (!b) throw new NotFoundException('Ticket not found');
    const booking = await this.bookings.load(b.id);
    try {
      assertOwnerAccess(actor, booking.ownerId);
    } catch {
      throw new NotFoundException('Ticket not found');
    }
    if (booking.status !== 'CONFIRMED') {
      throw new ConflictException({ code: 'TICKET_NOT_VALID', message: `This ticket is ${booking.status.toLowerCase().replace('_', ' ')}.`, details: { status: booking.status } });
    }
    if (booking.trip.arrivalTime.getTime() < Date.now()) {
      throw new ConflictException({ code: 'TRIP_COMPLETED', message: 'This journey has already ended.' });
    }

    const boarded = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`board:${booking.id}`}))`;
      const existing = await tx.auditLog.findFirst({ where: { action: BOARDED_ACTION, entityType: 'Booking', entityId: booking.id }, orderBy: { createdAt: 'asc' } });
      if (existing) return { alreadyBoarded: true, boardedAt: existing.createdAt };
      const row = await this.audit.log(
        { actor, action: BOARDED_ACTION, entityType: 'Booking', entityId: booking.id, ownerId: booking.ownerId, after: { pnr: booking.pnr, passengers: booking.passengers.length } },
        tx,
      );
      return { alreadyBoarded: false, boardedAt: row.createdAt };
    });

    return {
      valid: true,
      ...boarded,
      pnr: booking.pnr,
      status: booking.status,
      source: booking.source,
      trip: {
        id: booking.tripId,
        route: `${booking.trip.route.sourceCity.name} → ${booking.trip.route.destinationCity.name}`,
        departureTime: booking.trip.departureTime,
        bus: { name: booking.trip.bus.name, registrationNumber: booking.trip.bus.registrationNumber },
      },
      boardingPoint: booking.boardingPoint.name,
      droppingPoint: booking.droppingPoint.name,
      passengers: booking.passengers.map((p) => ({ name: p.name, age: p.age, gender: p.gender, seatNumber: p.seatNumber })),
      payment: {
        totalAmount: booking.totalAmount.toNumber(),
        amountPaid: booking.amountPaid.toNumber(),
        balanceDue: balanceDue(booking),
        status: paymentStatusOf(booking),
      },
    };
  }

  async manifest(actor: AuthUser, tripId: string) {
    const trip = await this.prisma.trip.findUnique({
      where: { id: tripId },
      include: { route: { include: { sourceCity: true, destinationCity: true } }, bus: true },
    });
    if (!trip) throw new NotFoundException('Trip not found');
    assertOwnerAccess(actor, trip.ownerId);
    // A manifest lists every passenger of the trip: it needs passenger access AND visibility of all bookings.
    assertPassengerAccess(actor);
    if (!seesAllBookings(actor)) throw new ForbiddenException({ code: 'PASSENGER_DATA_RESTRICTED', message: 'Your role cannot see all bookings of a trip.' });

    const bookings = await this.prisma.booking.findMany({
      where: { tripId, status: { in: [...MANIFEST_STATUSES] } },
      include: { passengers: true, boardingPoint: true, droppingPoint: true },
    });
    const boardedRows = await this.prisma.auditLog.findMany({
      where: { action: BOARDED_ACTION, entityType: 'Booking', entityId: { in: bookings.map((b) => b.id) } },
      select: { entityId: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });
    const boardedAt = new Map<string, Date>();
    for (const r of boardedRows) if (r.entityId && !boardedAt.has(r.entityId)) boardedAt.set(r.entityId, r.createdAt);

    const rows = bookings
      .flatMap((b) =>
        b.passengers.map((p) => ({
          seatNumber: p.seatNumber,
          passengerName: p.name,
          age: p.age,
          gender: p.gender,
          mobile: p.mobile,
          pnr: b.pnr,
          bookingStatus: b.status,
          source: b.source,
          boardingPoint: b.boardingPoint.name,
          droppingPoint: b.droppingPoint.name,
          fare: p.fare.toNumber(),
          bookingTotal: b.totalAmount.toNumber(),
          amountPaid: b.amountPaid.toNumber(),
          balanceDue: balanceDue(b),
          paymentStatus: paymentStatusOf(b),
          boarded: boardedAt.has(b.id),
          boardedAt: boardedAt.get(b.id) ?? null,
        })),
      )
      .sort((a, b) => seatCompare(a.seatNumber, b.seatNumber));

    return {
      trip: {
        id: trip.id,
        route: `${trip.route.sourceCity.name} → ${trip.route.destinationCity.name}`,
        departureTime: trip.departureTime,
        arrivalTime: trip.arrivalTime,
        bus: { name: trip.bus.name, registrationNumber: trip.bus.registrationNumber },
      },
      summary: {
        bookings: bookings.length,
        passengers: rows.length,
        boarded: rows.filter((r) => r.boarded).length,
        totalCollected: fromPaise(bookings.reduce((n, b) => n + toPaise(b.amountPaid), 0)),
        totalBalanceDue: fromPaise(bookings.reduce((n, b) => n + toPaise(balanceDue(b)), 0)),
      },
      rows,
    };
  }

  async manifestCsv(actor: AuthUser, tripId: string) {
    const { rows } = await this.manifest(actor, tripId);
    const csv = toCsv(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, safeCell(v)]))));
    return csv || 'seatNumber,passengerName,age,gender,mobile,pnr,bookingStatus,source,boardingPoint,droppingPoint,fare,bookingTotal,amountPaid,balanceDue,paymentStatus,boarded,boardedAt';
  }
}
