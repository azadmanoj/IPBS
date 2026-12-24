import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, StaffAssignmentRole } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess } from '../common/owner-scope';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { CreateAssignmentDto } from './dto/fleet.dto';

const assignmentInclude = {
  driver: { select: { id: true, name: true, phone: true } },
  conductor: { select: { id: true, name: true, phone: true } },
} satisfies Prisma.TripAssignmentInclude;

type AssignmentRow = Prisma.TripAssignmentGetPayload<{ include: typeof assignmentInclude }>;

const toDto = (a: AssignmentRow) => ({
  id: a.id,
  tripId: a.tripId,
  role: a.role,
  driver: a.driver,
  conductor: a.conductor,
  createdAt: a.createdAt,
});

/**
 * Extra crew (co-driver, helper, additional conductor) for a trip. The primary driver/conductor stay on
 * Trip.driverId/conductorId; conflict rules mirror TripsService.assertCrewFree (overlap + `fleet.staff_rest_hours`).
 */
@Injectable()
export class AssignmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ConfigEngine,
    private readonly audit: AuditService,
  ) {}

  private async loadTrip(tripId: string, user: AuthUser) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip) throw new NotFoundException('Trip not found');
    assertOwnerAccess(user, trip.ownerId);
    return trip;
  }

  async list(tripId: string, user: AuthUser) {
    await this.loadTrip(tripId, user);
    const rows = await this.prisma.tripAssignment.findMany({ where: { tripId }, include: assignmentInclude, orderBy: { createdAt: 'asc' } });
    return rows.map(toDto);
  }

  async create(tripId: string, dto: CreateAssignmentDto, user: AuthUser) {
    const trip = await this.loadTrip(tripId, user);
    if (!trip.isActive) throw new ConflictException({ code: 'TRIP_INACTIVE', message: 'Crew cannot be assigned to an inactive trip.' });

    const wantsDriver = dto.role === 'CO_DRIVER' || (dto.role === 'HELPER' && !!dto.driverId);
    if (!!dto.driverId === !!dto.conductorId) throw new BadRequestException('Provide exactly one of driverId or conductorId.');
    if (dto.role === 'CO_DRIVER' && !dto.driverId) throw new BadRequestException('A co-driver must be a driver.');
    if (dto.role === 'CONDUCTOR' && !dto.conductorId) throw new BadRequestException('An additional conductor must be a conductor.');
    const kind = wantsDriver ? 'driver' : 'conductor';
    const personId = (wantsDriver ? dto.driverId : dto.conductorId)!;
    const field = wantsDriver ? 'driverId' : 'conductorId';

    const person = wantsDriver
      ? await this.prisma.driver.findUnique({ where: { id: personId } })
      : await this.prisma.conductor.findUnique({ where: { id: personId } });
    if (!person || !person.isActive) throw new BadRequestException(`Select an active ${kind}.`);
    if (person.ownerId !== trip.ownerId) {
      throw new BadRequestException({ code: 'CREW_OWNER_MISMATCH', message: `This ${kind} belongs to a different owner.` });
    }

    const restMs = (await this.engine.get('fleet.staff_rest_hours', { ownerId: trip.ownerId, busId: trip.busId })) * 3_600_000;

    const created = await this.prisma.$transaction(async (tx) => {
      // Serialises concurrent assignments of the same person so the check-then-insert below cannot interleave.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${personId}))`;

      const sameTrip = await tx.trip.findFirst({
        where: { id: tripId, OR: [{ [field]: personId }, { assignments: { some: { [field]: personId } } }] },
        select: { id: true },
      });
      if (sameTrip) throw new ConflictException({ code: 'DUPLICATE_ASSIGNMENT', message: `This ${kind} is already assigned to this trip.` });

      const clash = await tx.trip.findFirst({
        where: {
          isActive: true,
          id: { not: tripId },
          OR: [{ [field]: personId }, { assignments: { some: { [field]: personId } } }],
          departureTime: { lt: new Date(trip.arrivalTime.getTime() + restMs) },
          arrivalTime: { gt: new Date(trip.departureTime.getTime() - restMs) },
        },
        select: { id: true },
      });
      if (clash) {
        throw new ConflictException({
          code: 'CREW_CONFLICT',
          message: `This ${kind} is already assigned to another trip during that time.`,
          details: { conflictingTripId: clash.id },
        });
      }
      return tx.tripAssignment.create({
        data: { tripId, role: dto.role as StaffAssignmentRole, [field]: personId },
        include: assignmentInclude,
      });
    });
    await this.audit.log({ actor: user, action: 'TRIP_CREW_ASSIGNED', entityType: 'TripAssignment', entityId: created.id, ownerId: trip.ownerId, after: toDto(created) });
    return toDto(created);
  }

  async remove(tripId: string, id: string, user: AuthUser) {
    const trip = await this.loadTrip(tripId, user);
    const row = await this.prisma.tripAssignment.findFirst({ where: { id, tripId }, include: assignmentInclude });
    if (!row) throw new NotFoundException('Assignment not found');
    await this.prisma.tripAssignment.delete({ where: { id } });
    await this.audit.log({ actor: user, action: 'TRIP_CREW_UNASSIGNED', entityType: 'TripAssignment', entityId: id, ownerId: trip.ownerId, before: toDto(row) });
    return { deleted: true };
  }
}
