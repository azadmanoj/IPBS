import { ConflictException, GoneException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { Env } from '../config/env';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess } from '../common/owner-scope';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { ConfigContext } from '../platform/config/config.types';
import { PrismaService } from '../prisma/prisma.service';

type Tx = Prisma.TransactionClient;

/**
 * Seat inventory. Every state change is a single conditional UPDATE inside a transaction:
 * Postgres row locks serialise concurrent writers, and the re-evaluated WHERE clause guarantees
 * that exactly one request can win a seat. We never read-then-write.
 */
@Injectable()
export class SeatsService {
  private readonly logger = new Logger(SeatsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly engine: ConfigEngine,
    private readonly audit: AuditService,
  ) {}

  /** Owner isolation for admin seat operations. */
  async assertTripAccess(tripId: string, user: AuthUser) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { ownerId: true } });
    if (!trip) throw new NotFoundException('Trip not found');
    assertOwnerAccess(user, trip.ownerId);
  }

  static ctx(trip: { ownerId: string; busId: string; routeId: string; id: string }): ConfigContext {
    return { ownerId: trip.ownerId, busId: trip.busId, routeId: trip.routeId, tripId: trip.id };
  }

  /** Seat map for a trip with per-seat status as seen by `userId` (anonymous allowed). */
  async getSeatMap(tripId: string, userId?: string, forAdmin = false, showPassengers = true) {
    const trip = await this.prisma.trip.findUnique({
      where: { id: tripId },
      include: {
        bus: { include: { seatLayout: true } },
        route: { include: { sourceCity: true, destinationCity: true } },
        seats: {
          include: {
            busSeat: true,
            passengers: forAdmin
              ? { include: { booking: { select: { pnr: true, status: true } } }, where: { booking: { status: { in: ['CONFIRMED', 'PENDING', 'CANCELLATION_REQUESTED'] } } } }
              : false,
          },
        },
      },
    });
    if (!trip || (!forAdmin && !trip.isActive)) throw new NotFoundException('Trip not found');

    const now = new Date();
    const seats = trip.seats.map((s: any) => {
      const lockActive = s.status === 'LOCKED' && s.lockExpiresAt && s.lockExpiresAt > now;
      const reserveActive = s.status === 'RESERVED' && (!s.reservedUntil || s.reservedUntil > now);
      // Customers cannot tell a reserved seat from a blocked one: both are simply not for sale online.
      const status =
        s.status === 'BOOKED' ? 'BOOKED' : s.status === 'BLOCKED' ? 'BLOCKED' : reserveActive ? (forAdmin ? 'RESERVED' : 'BLOCKED') : lockActive ? 'LOCKED' : 'AVAILABLE';
      const heldByMe = !!userId && lockActive && s.lockedByUserId === userId;
      const passenger = forAdmin && showPassengers ? s.passengers?.[0] : undefined;
      return {
        id: s.id,
        seatNumber: s.seatNumber,
        seatType: s.busSeat.seatType,
        deck: s.busSeat.deck,
        rowIndex: s.busSeat.rowIndex,
        colIndex: s.busSeat.colIndex,
        colSpan: s.busSeat.colSpan,
        rowSpan: s.busSeat.rowSpan,
        price: s.price.toNumber(),
        status,
        heldByMe,
        ...(heldByMe ? { lockExpiresAt: s.lockExpiresAt } : {}),
        ...(forAdmin
          ? {
              blockReason: s.blockReason,
              ...(status === 'RESERVED' ? { reservedFor: s.reservedFor, reservedUntil: s.reservedUntil } : {}),
              passenger: passenger
                ? { name: passenger.name, gender: passenger.gender, age: passenger.age, pnr: passenger.booking.pnr }
                : null,
            }
          : {}),
      };
    });

    const decks = (['LOWER', 'UPPER'] as const)
      .map((deck) => ({
        deck,
        seats: seats
          .filter((s) => s.deck === deck)
          .sort((a, b) => a.rowIndex - b.rowIndex || a.colIndex - b.colIndex),
      }))
      .filter((d) => d.seats.length > 0);

    const count = (st: string) => seats.filter((s) => s.status === st).length;
    return {
      tripId: trip.id,
      busName: trip.bus.name,
      route: { source: trip.route.sourceCity.name, destination: trip.route.destinationCity.name },
      departureTime: trip.departureTime,
      layout: { id: trip.bus.seatLayout.id, name: trip.bus.seatLayout.name, rows: trip.bus.seatLayout.rows, columns: trip.bus.seatLayout.columns },
      lockMinutes: await this.engine.get('seat_lock.minutes', SeatsService.ctx(trip)),
      decks,
      summary: {
        total: seats.length,
        available: count('AVAILABLE'),
        locked: count('LOCKED'),
        booked: count('BOOKED'),
        blocked: count('BLOCKED'),
        reserved: count('RESERVED'),
      },
    };
  }

  /**
   * Replace the user's current holds on this trip with exactly `seatIds`.
   * All-or-nothing: if any requested seat is taken the whole transaction rolls back.
   */
  async lockSeats(userId: string, tripId: string, seatIds: string[]) {
    const unique = [...new Set(seatIds)].sort();
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip || !trip.isActive) throw new NotFoundException('Trip not found');
    const cfg = SeatsService.ctx(trip);
    const [max, lockMinutes, buffer] = await Promise.all([
      this.engine.get('booking.max_seats_per_booking', cfg),
      this.engine.get('seat_lock.minutes', cfg),
      this.engine.get('booking.min_departure_buffer_minutes', cfg),
    ]);
    if (unique.length > max) {
      throw new ConflictException({ code: 'TOO_MANY_SEATS', message: `You can book at most ${max} seats at a time.` });
    }
    if (trip.departureTime.getTime() - buffer * 60_000 <= Date.now()) {
      throw new GoneException({ code: 'TRIP_DEPARTED', message: buffer ? 'Bookings for this trip are closed.' : 'This trip has already departed.' });
    }
    if (!(await this.engine.get('route.booking_enabled', cfg))) {
      throw new ConflictException({ code: 'ROUTE_BOOKING_DISABLED', message: 'Bookings are currently closed for this route.' });
    }

    const lockExpiresAt = new Date(Date.now() + lockMinutes * 60_000);
    await this.prisma.$transaction(async (tx) => {
      await tx.tripSeat.updateMany({
        where: { tripId, lockedByUserId: userId, status: 'LOCKED', bookingId: null, id: { notIn: unique } },
        data: { status: 'AVAILABLE', lockExpiresAt: null, lockedByUserId: null },
      });
      const found = await tx.tripSeat.count({ where: { tripId, id: { in: unique } } });
      if (found !== unique.length) throw new NotFoundException('One or more seats do not belong to this trip.');

      const now = new Date();
      const res = await tx.tripSeat.updateMany({
        where: {
          tripId,
          id: { in: unique },
          OR: [
            { status: 'AVAILABLE' },
            { status: 'LOCKED', lockExpiresAt: { lt: now } },
            { status: 'RESERVED', reservedUntil: { lt: now } },
            { status: 'LOCKED', lockedByUserId: userId, bookingId: null },
          ],
        },
        data: { status: 'LOCKED', lockExpiresAt, lockedByUserId: userId, bookingId: null, reservedFor: null, reservedUntil: null },
      });
      if (res.count !== unique.length) {
        const current = await tx.tripSeat.findMany({
          where: { tripId, id: { in: unique } },
          select: { seatNumber: true, status: true, lockExpiresAt: true, lockedByUserId: true, bookingId: true, reservedUntil: true },
        });
        const unavailable = current
          .filter(
            (s) =>
              !(
                s.status === 'AVAILABLE' ||
                (s.status === 'RESERVED' && s.reservedUntil && s.reservedUntil < now) ||
                (s.status === 'LOCKED' && s.lockExpiresAt && s.lockExpiresAt < now) ||
                (s.status === 'LOCKED' && s.lockedByUserId === userId && !s.bookingId)
              ),
          )
          .map((s) => s.seatNumber);
        throw new ConflictException({
          code: 'SEAT_UNAVAILABLE',
          message: `Seat ${unavailable.join(', ') || 'selection'} is no longer available. Please choose different seats.`,
          details: { unavailable },
        });
      }
    });
    return { seatIds: unique, lockExpiresAt, lockMinutes };
  }

  /** Release the user's un-booked holds (all of them on the trip, or just `seatIds`). */
  async unlockSeats(userId: string, tripId: string, seatIds?: string[]) {
    const res = await this.prisma.tripSeat.updateMany({
      where: {
        tripId,
        lockedByUserId: userId,
        status: 'LOCKED',
        bookingId: null,
        ...(seatIds?.length ? { id: { in: seatIds } } : {}),
      },
      data: { status: 'AVAILABLE', lockExpiresAt: null, lockedByUserId: null },
    });
    return { released: res.count };
  }

  /** Free seats whose hold has lapsed. Safe to run concurrently and repeatedly. */
  async releaseExpiredLocks(): Promise<number> {
    const res = await this.prisma.tripSeat.updateMany({
      where: { status: 'LOCKED', lockExpiresAt: { lt: new Date() } },
      data: { status: 'AVAILABLE', lockExpiresAt: null, lockedByUserId: null, bookingId: null },
    });
    if (res.count) this.logger.log(`Released ${res.count} expired seat lock(s)`);
    const reserved = await this.prisma.tripSeat.updateMany({
      where: { status: 'RESERVED', reservedUntil: { lt: new Date() } },
      data: { status: 'AVAILABLE', reservedFor: null, reservedUntil: null },
    });
    if (reserved.count) this.logger.log(`Released ${reserved.count} expired seat reservation(s)`);
    return res.count + reserved.count;
  }

  /** Release all seats held/booked by a booking (used on expiry, failure and cancellation). */
  releaseBookingSeats(tx: Tx, bookingId: string) {
    return tx.tripSeat.updateMany({
      where: { bookingId },
      data: { status: 'AVAILABLE', lockExpiresAt: null, lockedByUserId: null, bookingId: null, reservedFor: null, reservedUntil: null },
    });
  }

  // ───── Admin seat management ─────
  async blockSeats(tripId: string, seatIds: string[], reason?: string) {
    const unique = [...new Set(seatIds)];
    return this.prisma.$transaction(async (tx) => {
      const res = await tx.tripSeat.updateMany({
        where: {
          tripId,
          id: { in: unique },
          OR: [{ status: 'AVAILABLE' }, { status: 'LOCKED', lockExpiresAt: { lt: new Date() } }, { status: 'BLOCKED' }],
        },
        data: { status: 'BLOCKED', blockReason: reason ?? 'Blocked by admin', lockExpiresAt: null, lockedByUserId: null, bookingId: null },
      });
      if (res.count !== unique.length) {
        throw new ConflictException({
          code: 'SEAT_UNAVAILABLE',
          message: 'Only available seats can be blocked. Booked or currently held seats were selected.',
        });
      }
      return { blocked: res.count };
    });
  }

  async releaseBlockedSeats(tripId: string, seatIds: string[]) {
    const res = await this.prisma.tripSeat.updateMany({
      where: { tripId, id: { in: seatIds }, status: 'BLOCKED' },
      data: { status: 'AVAILABLE', blockReason: null },
    });
    return { released: res.count };
  }

  /** Holds seats back from online sale for a named party. Only free seats can be reserved; staff sell or release them. */
  async reserveSeats(actor: AuthUser, tripId: string, seatIds: string[], reservedFor: string, until?: Date) {
    const unique = [...new Set(seatIds)];
    if (until && until <= new Date()) throw new ConflictException({ code: 'INVALID_RESERVATION', message: 'The reservation must end in the future.' });
    const result = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const res = await tx.tripSeat.updateMany({
        where: {
          tripId, id: { in: unique },
          OR: [{ status: 'AVAILABLE' }, { status: 'LOCKED', lockExpiresAt: { lt: now } }, { status: 'RESERVED' }],
        },
        data: { status: 'RESERVED', reservedFor, reservedUntil: until ?? null, blockReason: null, lockExpiresAt: null, lockedByUserId: null, bookingId: null },
      });
      if (res.count !== unique.length) {
        throw new ConflictException({ code: 'SEAT_UNAVAILABLE', message: 'Only free seats can be reserved. Booked, blocked or currently held seats were selected.' });
      }
      return { reserved: res.count };
    });
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { ownerId: true } });
    await this.audit.log({ actor, action: 'SEATS_RESERVED', entityType: 'Trip', entityId: tripId, ownerId: trip?.ownerId, after: { seatIds: unique, reservedFor, until: until ?? null } });
    return result;
  }

  async releaseReservedSeats(actor: AuthUser, tripId: string, seatIds: string[]) {
    const res = await this.prisma.tripSeat.updateMany({
      where: { tripId, id: { in: seatIds }, status: 'RESERVED' },
      data: { status: 'AVAILABLE', reservedFor: null, reservedUntil: null },
    });
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { ownerId: true } });
    await this.audit.log({ actor, action: 'SEATS_UNRESERVED', entityType: 'Trip', entityId: tripId, ownerId: trip?.ownerId, after: { seatIds, released: res.count } });
    return { released: res.count };
  }
}
