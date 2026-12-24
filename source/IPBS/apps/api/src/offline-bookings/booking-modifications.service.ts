import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BookingsService } from '../bookings/bookings.service';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess } from '../common/owner-scope';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { ctxOf } from './booking-view';
import { OfflineBookingsService } from './offline-bookings.service';
import { UpdateContactDto, UpdatePassengersDto } from './dto/offline-bookings.dto';

type Mode = 'customer' | 'staff';
const PASSENGER_FIELDS = ['name', 'age', 'gender', 'mobile', 'email'] as const;

/**
 * Edits of passenger/contact details on a CONFIRMED booking. Seats, fares and payments are never touched.
 * Rules (all configuration driven): `booking.allow_modifications`, `booking.modification_cutoff_hours`,
 * `customer.passenger_age_min/max`. Every change is audited with before/after values.
 */
@Injectable()
export class BookingModificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bookings: BookingsService,
    private readonly views: OfflineBookingsService,
    private readonly engine: ConfigEngine,
    private readonly audit: AuditService,
  ) {}

  private async loadModifiable(id: string, actor: AuthUser, mode: Mode) {
    const b = await this.bookings.load(id);
    if (mode === 'customer') {
      if (b.userId !== actor.id) throw new NotFoundException('Booking not found');
    } else {
      assertOwnerAccess(actor, b.ownerId);
    }
    if (b.status !== 'CONFIRMED') {
      throw new ConflictException({ code: 'BOOKING_NOT_MODIFIABLE', message: 'Only confirmed bookings can be modified.' });
    }
    const ctx = ctxOf({ ownerId: b.ownerId, busId: b.trip.busId, routeId: b.trip.routeId, id: b.tripId });
    const cfg = await this.engine.getMany(
      ['booking.allow_modifications', 'booking.modification_cutoff_hours', 'customer.passenger_age_min', 'customer.passenger_age_max'] as const,
      ctx,
    );
    if (!cfg['booking.allow_modifications']) {
      throw new ForbiddenException({ code: 'MODIFICATIONS_DISABLED', message: 'Booking modifications are disabled.' });
    }
    const cutoffMs = cfg['booking.modification_cutoff_hours'] * 3_600_000;
    if (b.trip.departureTime.getTime() - cutoffMs <= Date.now()) {
      throw new ConflictException({
        code: 'MODIFICATION_CUTOFF',
        message: `Changes are closed ${cfg['booking.modification_cutoff_hours']} hour(s) before departure.`,
      });
    }
    return { b, cfg };
  }

  async updatePassengers(id: string, actor: AuthUser, dto: UpdatePassengersDto, mode: Mode) {
    const { b, cfg } = await this.loadModifiable(id, actor, mode);
    const ids = dto.passengers.map((p) => p.passengerId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Each passenger can appear only once.');

    const before: Record<string, unknown>[] = [];
    const after: Record<string, unknown>[] = [];
    const updates: Array<{ id: string; data: Prisma.PassengerUpdateInput }> = [];
    for (const change of dto.passengers) {
      const current = b.passengers.find((p) => p.id === change.passengerId);
      if (!current) throw new BadRequestException({ code: 'UNKNOWN_PASSENGER', message: 'Passenger does not belong to this booking.' });
      const data: Record<string, unknown> = {};
      const prev: Record<string, unknown> = { passengerId: current.id };
      const next: Record<string, unknown> = { passengerId: current.id };
      for (const f of PASSENGER_FIELDS) {
        let value = change[f];
        if (value === undefined) continue;
        if (f === 'email') value = (value as string).toLowerCase();
        if (f === 'name') value = (value as string).trim();
        if (value === current[f]) continue;
        data[f] = value;
        prev[f] = current[f];
        next[f] = value;
      }
      if (change.age !== undefined && (change.age < cfg['customer.passenger_age_min'] || change.age > cfg['customer.passenger_age_max'])) {
        throw new BadRequestException({ code: 'INVALID_AGE', message: `Passenger age must be between ${cfg['customer.passenger_age_min']} and ${cfg['customer.passenger_age_max']}.` });
      }
      if (!PASSENGER_FIELDS.some((f) => change[f] !== undefined)) throw new BadRequestException('Provide at least one field to change for each passenger.');
      if (Object.keys(data).length) {
        updates.push({ id: current.id, data: data as Prisma.PassengerUpdateInput });
        before.push(prev);
        after.push(next);
      }
    }

    if (updates.length) {
      await this.prisma.$transaction(async (tx) => {
        // Re-checks the status atomically so a concurrent cancellation cannot be followed by an edit.
        const guard = await tx.booking.updateMany({ where: { id, status: 'CONFIRMED' }, data: { updatedAt: new Date() } });
        if (!guard.count) throw new ConflictException({ code: 'BOOKING_NOT_MODIFIABLE', message: 'Only confirmed bookings can be modified.' });
        for (const u of updates) await tx.passenger.update({ where: { id: u.id }, data: u.data });
        await this.audit.log(
          { actor, action: 'BOOKING_PASSENGERS_MODIFIED', entityType: 'Booking', entityId: id, ownerId: b.ownerId, before: { passengers: before }, after: { passengers: after }, reason: dto.reason },
          tx,
        );
      });
    }
    return this.views.view(id);
  }

  async updateContact(id: string, actor: AuthUser, dto: UpdateContactDto, mode: Mode) {
    if (dto.name === undefined && dto.phone === undefined && dto.email === undefined) {
      throw new BadRequestException('Provide at least one contact field to change.');
    }
    const { b } = await this.loadModifiable(id, actor, mode);
    const data: Prisma.BookingUpdateManyMutationInput = {};
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const set = (field: 'contactName' | 'contactPhone' | 'contactEmail', label: string, value: string | undefined) => {
      if (value === undefined || value === b[field]) return;
      data[field] = value;
      before[label] = b[field];
      after[label] = value;
    };
    set('contactName', 'name', dto.name?.trim());
    set('contactPhone', 'phone', dto.phone);
    set('contactEmail', 'email', dto.email?.toLowerCase());

    if (Object.keys(data).length) {
      await this.prisma.$transaction(async (tx) => {
        const res = await tx.booking.updateMany({ where: { id, status: 'CONFIRMED' }, data });
        if (!res.count) throw new ConflictException({ code: 'BOOKING_NOT_MODIFIABLE', message: 'Only confirmed bookings can be modified.' });
        await this.audit.log({ actor, action: 'BOOKING_CONTACT_MODIFIED', entityType: 'Booking', entityId: id, ownerId: b.ownerId, before, after, reason: dto.reason }, tx);
      });
    }
    return this.views.view(id);
  }
}
