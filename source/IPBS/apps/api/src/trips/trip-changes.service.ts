import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BookingsService } from '../bookings/bookings.service';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { CreateTripChangeDto, TripChangeQuery } from './dto/trip-change.dto';
import { TripsService } from './trips.service';

const ACTIVE_BOOKINGS = ['PENDING', 'CONFIRMED', 'CANCELLATION_REQUESTED'] as const;

const include = {
  trip: { select: { id: true, departureTime: true, arrivalTime: true, isActive: true, route: { select: { sourceCity: { select: { name: true } }, destinationCity: { select: { name: true } } } }, bus: { select: { name: true, registrationNumber: true } } } },
  owner: { select: { id: true, displayName: true } },
} satisfies Prisma.TripChangeRequestInclude;
type Row = Prisma.TripChangeRequestGetPayload<{ include: typeof include }>;

/**
 * Owners cannot unilaterally cancel or move a trip people have booked: they ask, the platform decides. Approval applies the change
 * (a cancellation cancels and refunds every active booking through the central booking service; a reschedule re-checks bus and
 * crew availability like a new trip). A request can never be decided by the person who made it.
 */
@Injectable()
export class TripChangesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trips: TripsService,
    private readonly bookings: BookingsService,
    private readonly audit: AuditService,
    private readonly engine: ConfigEngine,
  ) {}

  private view(r: Row, bookings?: number) {
    return {
      id: r.id, tripId: r.tripId, ownerId: r.ownerId, ownerName: r.owner.displayName, kind: r.kind, status: r.status, reason: r.reason,
      newDepartureTime: r.newDepartureTime, newArrivalTime: r.newArrivalTime, requestedByUserId: r.requestedByUserId, decidedByUserId: r.decidedByUserId,
      decidedAt: r.decidedAt, decisionNote: r.decisionNote, createdAt: r.createdAt,
      trip: { route: `${r.trip.route.sourceCity.name} → ${r.trip.route.destinationCity.name}`, bus: `${r.trip.bus.name} (${r.trip.bus.registrationNumber})`, departureTime: r.trip.departureTime, arrivalTime: r.trip.arrivalTime, isActive: r.trip.isActive },
      ...(bookings !== undefined ? { activeBookings: bookings } : {}),
    };
  }

  async create(actor: AuthUser, tripId: string, dto: CreateTripChangeDto) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip) throw new NotFoundException('Trip not found');
    assertOwnerAccess(actor, trip.ownerId);
    if (!trip.isActive) throw new ConflictException({ code: 'TRIP_NOT_ACTIVE', message: 'This trip is already cancelled.' });
    if (trip.departureTime <= new Date()) throw new ConflictException({ code: 'TRIP_DEPARTED', message: 'This trip has already departed.' });
    if (await this.prisma.tripChangeRequest.findFirst({ where: { tripId, status: 'PENDING' } })) {
      throw new ConflictException({ code: 'REQUEST_PENDING', message: 'There is already a pending request for this trip.' });
    }
    let newDep: Date | null = null;
    let newArr: Date | null = null;
    if (dto.kind === 'RESCHEDULE') {
      if (!dto.newDepartureTime || !dto.newArrivalTime) throw new BadRequestException({ code: 'TIMES_REQUIRED', message: 'A reschedule needs the new departure and arrival time.' });
      newDep = new Date(dto.newDepartureTime);
      newArr = new Date(dto.newArrivalTime);
      if (newArr <= newDep) throw new BadRequestException('Arrival time must be after departure time.');
      if (newDep <= new Date()) throw new BadRequestException('The new departure must be in the future.');
    }
    const row = await this.prisma.tripChangeRequest.create({
      data: { tripId, ownerId: trip.ownerId, kind: dto.kind, reason: dto.reason.trim(), newDepartureTime: newDep, newArrivalTime: newArr, requestedByUserId: actor.id },
      include,
    });
    await this.audit.log({ actor, action: 'TRIP_CHANGE_REQUESTED', entityType: 'TripChangeRequest', entityId: row.id, ownerId: trip.ownerId, after: { tripId, kind: dto.kind, newDepartureTime: newDep, newArrivalTime: newArr }, reason: dto.reason });
    return this.view(row);
  }

  async list(actor: AuthUser, q: TripChangeQuery) {
    const ownerId = ownerFilter(actor);
    const where: Prisma.TripChangeRequestWhereInput = { ...(ownerId ? { ownerId } : {}), ...(q.status ? { status: q.status } : {}), ...(q.tripId ? { tripId: q.tripId } : {}) };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.tripChangeRequest.findMany({ where, include, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.tripChangeRequest.count({ where }),
    ]);
    const counts = await this.prisma.booking.groupBy({ by: ['tripId'], where: { tripId: { in: rows.map((r) => r.tripId) }, status: { in: [...ACTIVE_BOOKINGS] } }, _count: { _all: true } });
    const byTrip = new Map(counts.map((c) => [c.tripId, c._count._all]));
    return paginate(rows.map((r) => this.view(r, byTrip.get(r.tripId) ?? 0)), total, page, pageSize);
  }

  async decide(actor: AuthUser, id: string, approve: boolean, note?: string) {
    const req = await this.prisma.tripChangeRequest.findUnique({ where: { id }, include });
    if (!req) throw new NotFoundException('Request not found');
    if (req.status !== 'PENDING') throw new ConflictException({ code: 'ALREADY_DECIDED', message: `This request was already ${req.status.toLowerCase()}.` });
    if (!approve && !note?.trim()) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'A reason is required to reject a request.' });
    if (approve) await this.engine.assertIndependentApprover(req.requestedByUserId, actor.id, 'trip change');

    if (approve) {
      if (req.kind === 'RESCHEDULE') {
        await this.trips.applyReschedule(req.tripId, req.newDepartureTime!, req.newArrivalTime!);
      } else {
        await this.cancelTrip(req.tripId, actor, req.reason);
      }
    }
    const done = await this.prisma.tripChangeRequest.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: approve ? 'APPROVED' : 'REJECTED', decidedByUserId: actor.id, decidedAt: new Date(), decisionNote: note?.trim() || null },
    });
    if (!done.count) throw new ConflictException({ code: 'ALREADY_DECIDED', message: 'This request was decided at the same time by someone else.' });
    await this.audit.log({ actor, action: approve ? 'TRIP_CHANGE_APPROVED' : 'TRIP_CHANGE_REJECTED', entityType: 'TripChangeRequest', entityId: id, ownerId: req.ownerId, after: { tripId: req.tripId, kind: req.kind }, reason: note });
    return this.view((await this.prisma.tripChangeRequest.findUniqueOrThrow({ where: { id }, include })));
  }

  /**
   * Cancels a trip: every active booking is cancelled and refunded in full through the central booking service, then the trip is
   * switched off. Each booking cancellation is idempotent, so a failed run can simply be repeated.
   */
  async cancelTrip(tripId: string, actor: AuthUser, reason: string) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip) throw new NotFoundException('Trip not found');
    assertOwnerAccess(actor, trip.ownerId);
    const active = await this.prisma.booking.findMany({ where: { tripId, status: { in: [...ACTIVE_BOOKINGS] } }, select: { id: true } });
    for (const b of active) await this.bookings.cancelByAdmin(b.id, actor, `Trip cancelled: ${reason}`, 100);
    await this.prisma.trip.update({ where: { id: tripId }, data: { isActive: false } });
    await this.audit.log({ actor, action: 'TRIP_CANCELLED', entityType: 'Trip', entityId: tripId, ownerId: trip.ownerId, after: { cancelledBookings: active.length }, reason });
    return { tripId, cancelledBookings: active.length };
  }
}
