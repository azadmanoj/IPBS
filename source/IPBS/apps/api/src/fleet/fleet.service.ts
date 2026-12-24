import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { BusDocument, MaintenanceSchedule, MaintenanceStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess } from '../common/owner-scope';
import { mimeForExtension, UploadPolicyService } from '../common/uploads/upload-policy';
import { istJourneyDate } from '../common/utils';
import { Env } from '../config/env';
import { AuditService } from '../platform/audit/audit.module';
import { PrismaService } from '../prisma/prisma.service';
import {
  CompleteMaintenanceDto,
  CreateBusDocumentDto,
  CreateMaintenanceDto,
  UpdateBusDocumentDto,
  UpdateMaintenanceDto,
} from './dto/fleet.dto';

export const FLEET_EVENTS = { maintenanceCompleted: 'maintenance.completed' } as const;

export interface MaintenanceCompletedEvent {
  maintenanceId: string;
  busId: string;
  ownerId: string;
  cost: number | null;
}

export interface UploadedDocumentFile {
  buffer: Buffer;
  size: number;
  originalname: string;
}

const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

function parseDay(value: string, field: string): Date {
  const d = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException({ code: 'INVALID_DATE', message: `${field} is not a valid calendar date.` });
  }
  return d;
}

export const documentDto = (d: BusDocument) => ({
  id: d.id,
  busId: d.busId,
  type: d.type,
  number: d.number,
  issuedOn: ymd(d.issuedOn),
  expiresOn: ymd(d.expiresOn),
  notes: d.notes,
  fileName: d.fileName,
  hasFile: !!d.storagePath,
  status: d.status,
  reviewedAt: d.reviewedAt,
  rejectionReason: d.rejectionReason,
  createdAt: d.createdAt,
  updatedAt: d.updatedAt,
});

export const maintenanceDto = (m: MaintenanceSchedule) => ({
  id: m.id,
  busId: m.busId,
  title: m.title,
  description: m.description,
  status: m.status,
  dueOn: ymd(m.dueOn),
  repeatEveryDays: m.repeatEveryDays,
  completedOn: ymd(m.completedOn),
  cost: m.cost ? m.cost.toNumber() : null,
  createdAt: m.createdAt,
  updatedAt: m.updatedAt,
});

const OPEN: MaintenanceStatus[] = ['SCHEDULED', 'IN_PROGRESS'];

@Injectable()
export class FleetService {
  private readonly logger = new Logger(FleetService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly env: ConfigService<Env, true>,
    private readonly audit: AuditService,
    private readonly events: EventEmitter2,
    private readonly uploads: UploadPolicyService,
  ) {}

  /** Owner isolation: the bus must exist and belong to the caller's owner (platform users see all). */
  async loadBus(busId: string, user: AuthUser) {
    const bus = await this.prisma.bus.findUnique({ where: { id: busId } });
    if (!bus) throw new NotFoundException('Bus not found');
    assertOwnerAccess(user, bus.ownerId);
    return bus;
  }

  // ───────────────────────── Availability (used by trip scheduling) ─────────────────────────

  /**
   * A bus with a maintenance task IN_PROGRESS cannot be scheduled: the task has no end date, so every trip
   * ending on/after its start day is blocked until it is completed or cancelled.
   */
  async assertBusAvailable(busId: string, from: Date, to: Date) {
    if (to <= from) return;
    const blocking = await this.prisma.maintenanceSchedule.findFirst({
      where: { busId, status: 'IN_PROGRESS', dueOn: { lte: istJourneyDate(to) } },
      select: { id: true, title: true },
    });
    if (blocking) {
      throw new ConflictException({
        code: 'BUS_IN_MAINTENANCE',
        message: `This bus is under maintenance ("${blocking.title}") and cannot be scheduled.`,
        details: { maintenanceId: blocking.id },
      });
    }
  }

  // ───────────────────────── Documents ─────────────────────────

  private storageRoot() {
    return resolve(this.env.get('STORAGE_DIR', { infer: true }), 'bus-documents');
  }

  private async saveFile(busId: string, file: UploadedDocumentFile) {
    const sig = await this.uploads.validate(file); // size/type limits come from configuration
    const relative = join(busId, `${randomUUID()}.${sig.ext}`);
    const full = join(this.storageRoot(), relative);
    await fs.mkdir(join(this.storageRoot(), busId), { recursive: true });
    await fs.writeFile(full, file.buffer, { mode: 0o600 });
    const safeName = basename(file.originalname).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || `document.${sig.ext}`;
    return { storagePath: relative, fileName: safeName };
  }

  private async removeFile(storagePath: string | null) {
    if (!storagePath) return;
    try {
      await fs.unlink(this.safePath(storagePath));
    } catch (e) {
      this.logger.warn(`Could not remove document file: ${(e as Error).message}`);
    }
  }

  private safePath(storagePath: string) {
    const root = this.storageRoot();
    const full = resolve(root, storagePath);
    if (!full.startsWith(root + sep)) throw new NotFoundException('File not found');
    return full;
  }

  private validateDates(issuedOn?: Date | null, expiresOn?: Date | null) {
    if (issuedOn && expiresOn && expiresOn < issuedOn) {
      throw new BadRequestException({ code: 'INVALID_DATE_RANGE', message: 'Expiry date cannot be before the issue date.' });
    }
  }

  async listDocuments(busId: string, user: AuthUser) {
    await this.loadBus(busId, user);
    const docs = await this.prisma.busDocument.findMany({ where: { busId }, orderBy: [{ type: 'asc' }, { expiresOn: 'desc' }] });
    return docs.map(documentDto);
  }

  async createDocument(busId: string, dto: CreateBusDocumentDto, file: UploadedDocumentFile | undefined, user: AuthUser) {
    const bus = await this.loadBus(busId, user);
    const issuedOn = dto.issuedOn ? parseDay(dto.issuedOn, 'issuedOn') : null;
    const expiresOn = dto.expiresOn ? parseDay(dto.expiresOn, 'expiresOn') : null;
    this.validateDates(issuedOn, expiresOn);
    const stored = file ? await this.saveFile(busId, file) : null;
    try {
      const doc = await this.prisma.busDocument.create({
        data: { busId, type: dto.type, number: dto.number, issuedOn, expiresOn, notes: dto.notes, ...(stored ?? {}) },
      });
      await this.audit.log({ actor: user, action: 'BUS_DOCUMENT_ADDED', entityType: 'BusDocument', entityId: doc.id, ownerId: bus.ownerId, after: documentDto(doc) });
      return documentDto(doc);
    } catch (e) {
      await this.removeFile(stored?.storagePath ?? null);
      throw e;
    }
  }

  /** Platform review of a submitted document. Owners cannot review their own documents. */
  async reviewDocument(busId: string, id: string, user: AuthUser, decision: { verify: true } | { verify: false; reason: string }) {
    const { bus, doc } = await this.loadDocument(busId, id, user);
    const updated = await this.prisma.busDocument.update({
      where: { id },
      data: { status: decision.verify ? 'VERIFIED' : 'REJECTED', reviewedByUserId: user.id, reviewedAt: new Date(), rejectionReason: decision.verify ? null : decision.reason },
    });
    await this.audit.log({ actor: user, action: decision.verify ? 'BUS_DOCUMENT_VERIFIED' : 'BUS_DOCUMENT_REJECTED', entityType: 'BusDocument', entityId: id, ownerId: bus.ownerId, before: documentDto(doc), after: documentDto(updated), reason: decision.verify ? undefined : decision.reason });
    return documentDto(updated);
  }

  private async loadDocument(busId: string, id: string, user: AuthUser) {
    const bus = await this.loadBus(busId, user);
    const doc = await this.prisma.busDocument.findFirst({ where: { id, busId } });
    if (!doc) throw new NotFoundException('Document not found');
    return { bus, doc };
  }

  async updateDocument(busId: string, id: string, dto: UpdateBusDocumentDto, file: UploadedDocumentFile | undefined, user: AuthUser) {
    const { bus, doc } = await this.loadDocument(busId, id, user);
    const issuedOn = dto.issuedOn ? parseDay(dto.issuedOn, 'issuedOn') : doc.issuedOn;
    const expiresOn = dto.expiresOn ? parseDay(dto.expiresOn, 'expiresOn') : doc.expiresOn;
    this.validateDates(issuedOn, expiresOn);
    const stored = file ? await this.saveFile(busId, file) : null;
    try {
      const updated = await this.prisma.busDocument.update({
        where: { id },
        data: {
          ...(dto.type ? { type: dto.type } : {}),
          ...(dto.number !== undefined ? { number: dto.number } : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
          issuedOn,
          expiresOn,
          ...(stored ?? {}),
          // Changed content has to be reviewed again, unless the platform itself made the change.
          ...(user.permissions.includes('buses.approve') ? {} : { status: 'PENDING' as const, reviewedAt: null, reviewedByUserId: null, rejectionReason: null }),
        },
      });
      if (stored) await this.removeFile(doc.storagePath);
      await this.audit.log({ actor: user, action: 'BUS_DOCUMENT_UPDATED', entityType: 'BusDocument', entityId: id, ownerId: bus.ownerId, before: documentDto(doc), after: documentDto(updated) });
      return documentDto(updated);
    } catch (e) {
      await this.removeFile(stored?.storagePath ?? null);
      throw e;
    }
  }

  async deleteDocument(busId: string, id: string, user: AuthUser) {
    const { bus, doc } = await this.loadDocument(busId, id, user);
    await this.prisma.busDocument.delete({ where: { id } });
    await this.removeFile(doc.storagePath);
    await this.audit.log({ actor: user, action: 'BUS_DOCUMENT_DELETED', entityType: 'BusDocument', entityId: id, ownerId: bus.ownerId, before: documentDto(doc) });
    return { deleted: true };
  }

  async openDocumentFile(busId: string, id: string, user: AuthUser) {
    const { doc } = await this.loadDocument(busId, id, user);
    if (!doc.storagePath) throw new NotFoundException('This document has no file attached.');
    const path = this.safePath(doc.storagePath);
    const mime = mimeForExtension(extname(path).slice(1));
    try {
      await fs.access(path);
    } catch {
      throw new NotFoundException('File not found');
    }
    return { path, mime, fileName: doc.fileName ?? basename(path) };
  }

  // ───────────────────────── Maintenance ─────────────────────────

  async listMaintenance(busId: string, status: MaintenanceStatus | undefined, user: AuthUser) {
    await this.loadBus(busId, user);
    const rows = await this.prisma.maintenanceSchedule.findMany({ where: { busId, ...(status ? { status } : {}) }, orderBy: { dueOn: 'asc' } });
    return rows.map(maintenanceDto);
  }

  async createMaintenance(busId: string, dto: CreateMaintenanceDto, user: AuthUser) {
    const bus = await this.loadBus(busId, user);
    const row = await this.prisma.maintenanceSchedule.create({
      data: {
        busId,
        title: dto.title.trim(),
        description: dto.description,
        dueOn: parseDay(dto.dueOn, 'dueOn'),
        repeatEveryDays: dto.repeatEveryDays,
        status: dto.status ?? 'SCHEDULED',
      },
    });
    await this.audit.log({ actor: user, action: 'MAINTENANCE_SCHEDULED', entityType: 'MaintenanceSchedule', entityId: row.id, ownerId: bus.ownerId, after: maintenanceDto(row) });
    return maintenanceDto(row);
  }

  private async loadMaintenance(busId: string, id: string, user: AuthUser) {
    const bus = await this.loadBus(busId, user);
    const row = await this.prisma.maintenanceSchedule.findFirst({ where: { id, busId } });
    if (!row) throw new NotFoundException('Maintenance task not found');
    return { bus, row };
  }

  async getMaintenance(busId: string, id: string, user: AuthUser) {
    return maintenanceDto((await this.loadMaintenance(busId, id, user)).row);
  }

  async updateMaintenance(busId: string, id: string, dto: UpdateMaintenanceDto, user: AuthUser) {
    const { bus, row } = await this.loadMaintenance(busId, id, user);
    if (row.status === 'COMPLETED') throw new ConflictException({ code: 'MAINTENANCE_COMPLETED', message: 'A completed maintenance task cannot be changed.' });
    const res = await this.prisma.maintenanceSchedule.updateMany({
      where: { id, status: { not: 'COMPLETED' } },
      data: {
        ...(dto.title ? { title: dto.title.trim() } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.dueOn ? { dueOn: parseDay(dto.dueOn, 'dueOn') } : {}),
        ...(dto.repeatEveryDays !== undefined ? { repeatEveryDays: dto.repeatEveryDays } : {}),
        ...(dto.status ? { status: dto.status } : {}),
      },
    });
    if (!res.count) throw new ConflictException({ code: 'MAINTENANCE_COMPLETED', message: 'A completed maintenance task cannot be changed.' });
    const updated = await this.prisma.maintenanceSchedule.findUniqueOrThrow({ where: { id } });
    await this.audit.log({ actor: user, action: 'MAINTENANCE_UPDATED', entityType: 'MaintenanceSchedule', entityId: id, ownerId: bus.ownerId, before: maintenanceDto(row), after: maintenanceDto(updated) });
    return maintenanceDto(updated);
  }

  async deleteMaintenance(busId: string, id: string, user: AuthUser) {
    const { bus, row } = await this.loadMaintenance(busId, id, user);
    if (row.status === 'COMPLETED') throw new ConflictException({ code: 'MAINTENANCE_COMPLETED', message: 'Completed maintenance history cannot be deleted.' });
    await this.prisma.maintenanceSchedule.delete({ where: { id } });
    await this.audit.log({ actor: user, action: 'MAINTENANCE_DELETED', entityType: 'MaintenanceSchedule', entityId: id, ownerId: bus.ownerId, before: maintenanceDto(row) });
    return { deleted: true };
  }

  /**
   * Completes an open task exactly once (conditional UPDATE) and, for recurring tasks, schedules the next occurrence
   * `repeatEveryDays` after the completion date.
   */
  async completeMaintenance(busId: string, id: string, dto: CompleteMaintenanceDto, user: AuthUser) {
    const { bus, row } = await this.loadMaintenance(busId, id, user);
    const completedOn = parseDay(dto.completedOn, 'completedOn');
    const cost = dto.cost !== undefined ? new Prisma.Decimal(dto.cost) : null;

    const next = await this.prisma.$transaction(async (tx) => {
      const res = await tx.maintenanceSchedule.updateMany({
        where: { id, busId, status: { in: OPEN } },
        data: { status: 'COMPLETED', completedOn, cost },
      });
      if (!res.count) throw new ConflictException({ code: 'MAINTENANCE_NOT_OPEN', message: 'Only scheduled or in-progress tasks can be completed.' });
      if (!row.repeatEveryDays) return null;
      return tx.maintenanceSchedule.create({
        data: {
          busId,
          title: row.title,
          description: row.description,
          repeatEveryDays: row.repeatEveryDays,
          dueOn: new Date(completedOn.getTime() + row.repeatEveryDays * 86_400_000),
          status: 'SCHEDULED',
        },
      });
    });

    const completed = await this.prisma.maintenanceSchedule.findUniqueOrThrow({ where: { id } });
    await this.audit.log({ actor: user, action: 'MAINTENANCE_COMPLETED', entityType: 'MaintenanceSchedule', entityId: id, ownerId: bus.ownerId, before: maintenanceDto(row), after: maintenanceDto(completed) });
    this.events.emit(FLEET_EVENTS.maintenanceCompleted, {
      maintenanceId: id,
      busId,
      ownerId: bus.ownerId,
      cost: cost ? cost.toNumber() : null,
    } satisfies MaintenanceCompletedEvent);
    return { completed: maintenanceDto(completed), next: next ? maintenanceDto(next) : null };
  }
}
