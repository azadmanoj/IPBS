import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { SeatType } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { CreateBusDto, CreateSeatLayoutDto, CreateStaffDto, UpdateBusDto, UpdateStaffDto } from './dto/buses.dto';

const busInclude = { seatLayout: true, owner: { select: { id: true, displayName: true, status: true } }, _count: { select: { trips: true } } } as const;

@Injectable()
export class BusesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly engine: ConfigEngine,
  ) {}

  private toDto(bus: any) {
    return {
      id: bus.id,
      owner: { id: bus.owner.id, name: bus.owner.displayName },
      registrationNumber: bus.registrationNumber,
      name: bus.name,
      busType: bus.busType,
      isAc: bus.isAc,
      amenities: bus.amenities,
      isActive: bus.isActive,
      approvalStatus: bus.approvalStatus,
      approvedAt: bus.approvedAt ?? null,
      rejectionReason: bus.rejectionReason ?? null,
      /** True only when the platform approved the bus AND it is switched on: the only state in which it may run trips. */
      operational: bus.approvalStatus === 'APPROVED' && bus.isActive,
      totalSeats: bus.seatLayout.totalSeats,
      totalBerths: bus.seatLayout.totalBerths,
      seatLayout: { id: bus.seatLayout.id, name: bus.seatLayout.name },
      tripCount: bus._count.trips,
    };
  }

  /** Owner for a new record: forced for owner users, required for platform users. Owner must not be terminated/suspended. */
  private async resolveOwnerId(actor: AuthUser, requested?: string) {
    const ownerId = ownerFilter(actor, requested);
    if (!ownerId) throw new BadRequestException({ code: 'OWNER_REQUIRED', message: 'Select the owner this record belongs to.' });
    const owner = await this.prisma.busOwner.findUnique({ where: { id: ownerId } });
    if (!owner) throw new BadRequestException('Unknown owner.');
    if (['TERMINATED', 'SUSPENDED', 'INACTIVE'].includes(owner.status)) throw new ConflictException({ code: 'OWNER_NOT_ACTIVE', message: 'This owner is suspended or terminated.' });
    return ownerId;
  }

  // ───── Buses ─────
  async list(actor: AuthUser, ownerId?: string) {
    const scoped = ownerFilter(actor, ownerId);
    const buses = await this.prisma.bus.findMany({ where: scoped ? { ownerId: scoped } : {}, include: busInclude, orderBy: { registrationNumber: 'asc' } });
    return buses.map((b) => this.toDto(b));
  }

  async get(id: string, actor: AuthUser) {
    const bus = await this.prisma.bus.findUnique({ where: { id }, include: busInclude });
    if (!bus) throw new NotFoundException('Bus not found');
    assertOwnerAccess(actor, bus.ownerId);
    return this.toDto(bus);
  }

  async create(dto: CreateBusDto, actor: AuthUser) {
    const ownerId = await this.resolveOwnerId(actor, dto.ownerId);
    const registrationNumber = dto.registrationNumber.trim().toUpperCase();
    if (await this.prisma.bus.findUnique({ where: { registrationNumber } })) {
      throw new ConflictException('A bus with this registration number already exists.');
    }
    const layout = await this.prisma.seatLayout.findUnique({ where: { id: dto.seatLayoutId } });
    if (!layout || !layout.isActive) throw new BadRequestException('Unknown seat layout.');
    if (layout.ownerId && layout.ownerId !== ownerId) throw new ForbiddenException('This seat layout belongs to another owner.');
    const { ownerId: _o, ...rest } = dto;
    // Owners register buses; a bus only becomes operational once someone with the approval permission accepts it.
    const approve = actor.permissions.includes('buses.approve');
    const bus = await this.prisma.bus.create({
      data: {
        ...rest, ownerId, registrationNumber, amenities: dto.amenities ?? [], createdByUserId: actor.id,
        approvalStatus: approve ? 'APPROVED' : 'PENDING_APPROVAL', ...(approve ? { approvedByUserId: actor.id, approvedAt: new Date() } : {}),
      },
    });
    await this.audit.log({ actor, action: 'BUS_CREATED', entityType: 'Bus', entityId: bus.id, ownerId, after: { registrationNumber, name: dto.name, approvalStatus: bus.approvalStatus } });
    return this.get(bus.id, actor);
  }

  async update(id: string, dto: UpdateBusDto, actor: AuthUser) {
    const bus = await this.prisma.bus.findUnique({ where: { id } });
    if (!bus) throw new NotFoundException('Bus not found');
    assertOwnerAccess(actor, bus.ownerId);
    const canApprove = actor.permissions.includes('buses.approve');
    // What the bus is (type, AC) was approved as it is: owners cannot change it afterwards, and cannot switch an unapproved bus on.
    if (!canApprove && bus.approvalStatus === 'APPROVED' && (dto.busType !== undefined && dto.busType !== bus.busType || dto.isAc !== undefined && dto.isAc !== bus.isAc)) {
      throw new ForbiddenException({ code: 'BUS_DETAILS_LOCKED', message: 'The bus type and AC setting of an approved bus can only be changed by the platform.' });
    }
    if (dto.isActive === true && bus.approvalStatus !== 'APPROVED') {
      throw new ConflictException({ code: 'BUS_NOT_APPROVED', message: 'This bus has not been approved yet, so it cannot be switched on.' });
    }
    await this.prisma.bus.update({ where: { id }, data: dto });
    await this.audit.log({ actor, action: 'BUS_UPDATED', entityType: 'Bus', entityId: id, ownerId: bus.ownerId, before: { name: bus.name, amenities: bus.amenities, isActive: bus.isActive }, after: dto });
    return this.get(id, actor);
  }

  async approve(id: string, actor: AuthUser, note?: string) {
    const bus = await this.prisma.bus.findUnique({ where: { id }, include: { owner: true } });
    if (!bus) throw new NotFoundException('Bus not found');
    if (bus.approvalStatus === 'APPROVED') throw new ConflictException({ code: 'ALREADY_APPROVED', message: 'This bus is already approved.' });
    if (bus.owner.status !== 'ACTIVE') throw new ConflictException({ code: 'OWNER_NOT_ACTIVE', message: 'The owner must be active before its buses can be approved.' });
    await this.engine.assertIndependentApprover(bus.createdByUserId, actor.id, 'bus registration');
    await this.prisma.bus.update({ where: { id }, data: { approvalStatus: 'APPROVED', approvedByUserId: actor.id, approvedAt: new Date(), rejectionReason: null } });
    await this.audit.log({ actor, action: 'BUS_APPROVED', entityType: 'Bus', entityId: id, ownerId: bus.ownerId, after: { registrationNumber: bus.registrationNumber }, reason: note });
    return this.get(id, actor);
  }

  async reject(id: string, actor: AuthUser, reason: string) {
    const bus = await this.prisma.bus.findUnique({ where: { id } });
    if (!bus) throw new NotFoundException('Bus not found');
    if (bus.approvalStatus === 'APPROVED') throw new ConflictException({ code: 'ALREADY_APPROVED', message: 'An approved bus cannot be rejected; deactivate it instead.' });
    await this.prisma.bus.update({ where: { id }, data: { approvalStatus: 'REJECTED', rejectionReason: reason, isActive: false } });
    await this.audit.log({ actor, action: 'BUS_REJECTED', entityType: 'Bus', entityId: id, ownerId: bus.ownerId, reason });
    return this.get(id, actor);
  }

  /** After a rejection the owner fixes the details / documents and asks for a new decision. */
  async resubmit(id: string, actor: AuthUser) {
    const bus = await this.prisma.bus.findUnique({ where: { id } });
    if (!bus) throw new NotFoundException('Bus not found');
    assertOwnerAccess(actor, bus.ownerId);
    if (bus.approvalStatus !== 'REJECTED') throw new ConflictException({ code: 'NOT_REJECTED', message: 'Only a rejected bus can be resubmitted.' });
    await this.prisma.bus.update({ where: { id }, data: { approvalStatus: 'PENDING_APPROVAL', rejectionReason: null, isActive: true } });
    await this.audit.log({ actor, action: 'BUS_RESUBMITTED', entityType: 'Bus', entityId: id, ownerId: bus.ownerId });
    return this.get(id, actor);
  }

  /** Buses with trip history are deactivated rather than deleted; unused buses are removed. */
  async remove(id: string, actor: AuthUser) {
    const bus = await this.prisma.bus.findUnique({ where: { id }, include: busInclude });
    if (!bus) throw new NotFoundException('Bus not found');
    assertOwnerAccess(actor, bus.ownerId);
    const dependants = await this.prisma.trip.count({ where: { busId: id } });
    if (dependants > 0) {
      await this.prisma.bus.update({ where: { id }, data: { isActive: false } });
      await this.audit.log({ actor, action: 'BUS_DEACTIVATED', entityType: 'Bus', entityId: id, ownerId: bus.ownerId });
      return { deleted: false, deactivated: true };
    }
    await this.prisma.bus.delete({ where: { id } });
    await this.audit.log({ actor, action: 'BUS_DELETED', entityType: 'Bus', entityId: id, ownerId: bus.ownerId, before: { registrationNumber: bus.registrationNumber } });
    return { deleted: true, deactivated: false };
  }

  // ───── Seat layouts (shared platform layouts + owner-private ones) ─────
  async listLayouts(actor: AuthUser) {
    return this.prisma.seatLayout.findMany({
      where: { isActive: true, ...(actor.ownerId ? { OR: [{ ownerId: null }, { ownerId: actor.ownerId }] } : {}) },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, description: true, totalSeats: true, totalBerths: true, rows: true, columns: true, ownerId: true },
    });
  }

  async getLayout(id: string, actor: AuthUser) {
    const layout = await this.prisma.seatLayout.findUnique({
      where: { id },
      include: { seats: { orderBy: [{ deck: 'asc' }, { rowIndex: 'asc' }, { colIndex: 'asc' }] } },
    });
    if (!layout) throw new NotFoundException('Seat layout not found');
    if (layout.ownerId) assertOwnerAccess(actor, layout.ownerId);
    return layout;
  }

  async createLayout(dto: CreateSeatLayoutDto, actor: AuthUser) {
    // Owner users create private layouts; platform users create shared layouts unless they name an owner.
    const ownerId = actor.ownerId ?? dto.ownerId ?? null;
    if (await this.prisma.seatLayout.findUnique({ where: { name: dto.name.trim() } })) {
      throw new ConflictException('A layout with this name already exists.');
    }
    const numbers = new Set<string>();
    const cells = new Set<string>();
    for (const s of dto.seats) {
      if (s.rowIndex >= dto.rows || s.colIndex >= dto.columns) {
        throw new BadRequestException(`Seat ${s.seatNumber} is outside the ${dto.rows}x${dto.columns} grid.`);
      }
      const cell = `${s.deck}:${s.rowIndex}:${s.colIndex}`;
      if (numbers.has(s.seatNumber) || cells.has(cell)) {
        throw new BadRequestException(`Duplicate seat number or grid cell at ${s.seatNumber}.`);
      }
      numbers.add(s.seatNumber);
      cells.add(cell);
    }
    const layout = await this.prisma.seatLayout.create({
      data: {
        name: dto.name.trim(),
        description: dto.description,
        rows: dto.rows,
        columns: dto.columns,
        ownerId,
        totalSeats: dto.seats.length,
        totalBerths: dto.seats.reduce((n, s) => n + (s.seatType === SeatType.SLEEPER_DOUBLE ? 2 : 1), 0),
        seats: { createMany: { data: dto.seats } },
      },
    });
    return this.getLayout(layout.id, actor);
  }

  // ───── Drivers & conductors (crew belong to an owner) ─────
  listDrivers(actor: AuthUser, ownerId?: string) {
    const scoped = ownerFilter(actor, ownerId);
    return this.prisma.driver.findMany({ where: scoped ? { ownerId: scoped } : {}, orderBy: { name: 'asc' } });
  }

  async createDriver(dto: CreateStaffDto, actor: AuthUser) {
    if (!dto.licenseNumber) throw new BadRequestException('Licence number is required for drivers.');
    const ownerId = await this.resolveOwnerId(actor, dto.ownerId);
    try {
      return await this.prisma.driver.create({ data: { ownerId, name: dto.name, phone: dto.phone, licenseNumber: dto.licenseNumber } });
    } catch {
      throw new ConflictException('A driver with this phone or licence number already exists.');
    }
  }

  async updateDriver(id: string, dto: UpdateStaffDto, actor: AuthUser) {
    const d = await this.prisma.driver.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Driver not found');
    assertOwnerAccess(actor, d.ownerId);
    return this.prisma.driver.update({ where: { id }, data: dto });
  }

  listConductors(actor: AuthUser, ownerId?: string) {
    const scoped = ownerFilter(actor, ownerId);
    return this.prisma.conductor.findMany({ where: scoped ? { ownerId: scoped } : {}, orderBy: { name: 'asc' } });
  }

  async createConductor(dto: CreateStaffDto, actor: AuthUser) {
    const ownerId = await this.resolveOwnerId(actor, dto.ownerId);
    try {
      return await this.prisma.conductor.create({ data: { ownerId, name: dto.name, phone: dto.phone } });
    } catch {
      throw new ConflictException('A conductor with this phone number already exists.');
    }
  }

  async updateConductor(id: string, dto: UpdateStaffDto, actor: AuthUser) {
    const c = await this.prisma.conductor.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Conductor not found');
    assertOwnerAccess(actor, c.ownerId);
    return this.prisma.conductor.update({ where: { id }, data: dto });
  }
}
