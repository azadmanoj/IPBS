import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { BusOwner, OwnerStatus, Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { ownerFilter } from '../common/owner-scope';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { ActivityQuery, ContactDto, CreateOwnerDto, OwnerGetQuery, OwnerListQuery, UpdateContactDto, UpdateOwnerDto } from './dto/owners.dto';
import { DataCryptoService } from './data-crypto.service';
import {
  appliesDirectly, assertCanEdit, assertCanRead, assertPlatform, assertTransition, OWNER_TARGET, OWNER_TRANSITIONS,
} from './owner-access';
import { bankView, contactView, documentView, ownerListItem, ownerView } from './owner-view';
import { OWNER_EVENTS, OwnerSensitiveService, SENSITIVE_PROFILE_FIELDS, SensitiveProfileChange } from './owner-sensitive.service';

type Transition = keyof typeof OWNER_TRANSITIONS;

const AUDIT_ACTION: Record<Transition, string> = {
  submit: 'OWNER_SUBMITTED', approve: 'OWNER_APPROVED', reject: 'OWNER_REJECTED', suspend: 'OWNER_SUSPENDED', deactivate: 'OWNER_DEACTIVATED', reactivate: 'OWNER_REACTIVATED',
};

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const generateCode = () => `OWN-${Array.from(randomBytes(6), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')}`;

/** Owner registration, profile, lifecycle (draft → approval → active → suspended …), history and activity. */
@Injectable()
export class OwnersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: DataCryptoService,
    private readonly audit: AuditService,
    private readonly engine: ConfigEngine,
    private readonly sensitive: OwnerSensitiveService,
    private readonly events: EventEmitter2,
  ) {}

  private async load(id: string): Promise<BusOwner> {
    const o = await this.prisma.busOwner.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('Owner not found');
    return o;
  }

  // ───────────────────────── Registration ─────────────────────────

  async create(user: AuthUser, dto: CreateOwnerDto) {
    assertPlatform(user, 'Owners are registered by platform administrators.');
    const code = dto.code ?? generateCode();
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const owner = await tx.busOwner.create({
          data: {
            code, type: dto.type, legalName: dto.legalName, displayName: dto.displayName, status: 'DRAFT',
            contactPerson: dto.contactPerson, email: dto.email, phone: dto.phone, addressLine: dto.addressLine, city: dto.city, state: dto.state,
            postalCode: dto.postalCode, countryCode: dto.countryCode, operatingLocations: dto.operatingLocations ?? [], registrationNumber: dto.registrationNumber,
            ...(dto.pan ? { panEnc: this.crypto.encrypt(dto.pan), panLast4: dto.pan.slice(-4) } : {}),
            ...(dto.gstin ? { gstinEnc: this.crypto.encrypt(dto.gstin), gstinLast4: dto.gstin.slice(-4) } : {}),
            internalNotes: dto.internalNotes, createdByUserId: user.id, updatedByUserId: user.id,
          },
        });
        if (dto.bankAccount) await this.sensitive.createBank(tx, user, owner.id, { ...dto.bankAccount, isPrimary: true });
        await this.history(tx, owner.id, null, 'DRAFT', 'CREATED', user.id, null);
        await this.audit.log({ actor: user, action: 'OWNER_CREATED', entityType: 'BusOwner', entityId: owner.id, ownerId: owner.id, after: this.auditShape(owner) }, tx);
        return owner;
      });
      return this.get(user, created.id, {});
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException({ code: 'OWNER_CODE_EXISTS', message: `Owner code ${code} is already in use.` });
      throw e;
    }
  }

  /** Audit-safe view: no tax ids, no encrypted columns, internal notes reduced to a presence flag. */
  private auditShape(o: BusOwner) {
    return {
      code: o.code, type: o.type, legalName: o.legalName, displayName: o.displayName, status: o.status, contactPerson: o.contactPerson, email: o.email,
      phone: o.phone, city: o.city, state: o.state, operatingLocations: o.operatingLocations, hasPan: !!o.panEnc, hasGstin: !!o.gstinEnc, hasInternalNotes: !!o.internalNotes,
    };
  }

  private history(tx: Prisma.TransactionClient, ownerId: string, from: OwnerStatus | null, to: OwnerStatus, action: string, actorUserId: string | null, reason: string | null) {
    return tx.ownerStatusHistory.create({ data: { ownerId, fromStatus: from, toStatus: to, action, actorUserId, reason } });
  }

  // ───────────────────────── Read ─────────────────────────

  async list(user: AuthUser, q: OwnerListQuery) {
    const forced = ownerFilter(user, undefined);
    const where: Prisma.BusOwnerWhereInput = {
      ...(forced ? { id: forced } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.type ? { type: q.type } : {}),
      ...(q.verificationStatus ? { verificationStatus: q.verificationStatus } : {}),
      ...(q.city ? { city: { equals: q.city, mode: 'insensitive' as const } } : {}),
      ...(q.state ? { state: { equals: q.state, mode: 'insensitive' as const } } : {}),
      ...(q.createdFrom || q.createdTo
        ? { createdAt: { ...(q.createdFrom ? { gte: new Date(`${q.createdFrom}T00:00:00.000Z`) } : {}), ...(q.createdTo ? { lte: new Date(`${q.createdTo}T23:59:59.999Z`) } : {}) } }
        : {}),
      ...(q.q
        ? {
            OR: ['code', 'legalName', 'displayName', 'contactPerson', 'email', 'phone', 'city'].map((f) => ({ [f]: { contains: q.q, mode: 'insensitive' as const } })) as Prisma.BusOwnerWhereInput[],
          }
        : {}),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.busOwner.findMany({ where, orderBy: { [q.sortBy ?? 'createdAt']: q.order ?? 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.busOwner.count({ where }),
    ]);
    return paginate(rows.map(ownerListItem), total, page, pageSize);
  }

  async get(user: AuthUser, id: string, q: OwnerGetQuery) {
    assertCanRead(user, id);
    const owner = await this.load(id);
    let reveal = false;
    if (q.revealTaxIds) {
      assertPlatform(user, 'PAN and GSTIN are only available to authorised platform administrators.');
      if (!user.permissions.includes('owners.kyc.view')) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to view tax identifiers.' });
      reveal = true;
      await this.audit.log({ actor: user, action: 'OWNER_TAX_IDS_REVEALED', entityType: 'BusOwner', entityId: id, ownerId: id });
    }
    const [contacts, banks, docs, pending] = await Promise.all([
      this.prisma.ownerContact.findMany({ where: { ownerId: id }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] }),
      this.prisma.ownerBankAccount.findMany({ where: { ownerId: id }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] }),
      this.prisma.ownerDocument.findMany({ where: { ownerId: id }, orderBy: { createdAt: 'desc' } }),
      this.prisma.ownerChangeRequest.count({ where: { ownerId: id, status: 'PENDING' } }),
    ]);
    return {
      ...ownerView(owner, user, this.crypto, { reveal }),
      contacts: contacts.map(contactView),
      bankAccounts: banks.map(bankView),
      documents: docs.map(documentView),
      pendingChangeRequests: pending,
    };
  }

  // ───────────────────────── Update ─────────────────────────

  async update(user: AuthUser, id: string, dto: UpdateOwnerDto) {
    const owner = await this.load(id);
    assertCanEdit(user, owner);
    if (dto.internalNotes !== undefined) assertPlatform(user, 'Internal notes are only available to platform administrators.');

    const sensitiveInput: SensitiveProfileChange = {};
    for (const f of SENSITIVE_PROFILE_FIELDS) if (dto[f] !== undefined) sensitiveInput[f] = dto[f];
    // Ignore "changes" to the value already on file so a no-op never creates an approval request.
    for (const f of SENSITIVE_PROFILE_FIELDS) {
      const current = f === 'pan' ? (owner.panEnc ? this.crypto.decrypt(owner.panEnc) : null) : f === 'gstin' ? (owner.gstinEnc ? this.crypto.decrypt(owner.gstinEnc) : null) : (owner[f] as string | null);
      if (sensitiveInput[f] !== undefined && sensitiveInput[f] === current) delete sensitiveInput[f];
    }
    const hasSensitive = Object.keys(sensitiveInput).length > 0;

    const data: Prisma.BusOwnerUpdateInput = { updatedByUserId: user.id };
    const plain = ['displayName', 'contactPerson', 'email', 'phone', 'addressLine', 'city', 'state', 'postalCode', 'countryCode', 'internalNotes'] as const;
    for (const f of plain) if (dto[f] !== undefined) (data as Record<string, unknown>)[f] = dto[f];
    if (dto.operatingLocations !== undefined) data.operatingLocations = dto.operatingLocations;

    const staged = hasSensitive && !appliesDirectly(owner.status);
    if (staged && !dto.reason?.trim()) {
      throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'A reason is required to change legal name, type, PAN, GSTIN or registration number of an approved owner.' });
    }

    let change: Awaited<ReturnType<OwnerSensitiveService['stage']>> | null = null;
    await this.prisma.$transaction(async (tx) => {
      const before = this.auditShape(owner);
      if (Object.keys(data).length > 1) {
        const updated = await tx.busOwner.update({ where: { id }, data });
        await this.audit.log({ actor: user, action: 'OWNER_PROFILE_UPDATED', entityType: 'BusOwner', entityId: id, ownerId: id, before, after: this.auditShape(updated) }, tx);
      }
      if (hasSensitive && !staged) await this.sensitive.applyProfileChange(tx, user, id, sensitiveInput);
    });
    if (staged) {
      const summary: Record<string, unknown> = {};
      for (const f of Object.keys(sensitiveInput) as Array<keyof SensitiveProfileChange>) {
        summary[f] = f === 'pan' || f === 'gstin' ? `ends with ${sensitiveInput[f]!.slice(-4)}` : sensitiveInput[f];
      }
      change = await this.sensitive.stage(user, owner, 'PROFILE_SENSITIVE', sensitiveInput as Record<string, unknown>, summary, dto.reason);
    }
    return { owner: await this.get(user, id, {}), ...(change ? { pendingChange: change } : {}) };
  }

  // ───────────────────────── Lifecycle ─────────────────────────

  /** Fields, bank account and documents required before submission (all configurable by the platform). */
  private async completeness(owner: BusOwner): Promise<string[]> {
    const [fields, needBank, requiredDocs] = await Promise.all([
      this.engine.get('registration.required_profile_fields'),
      this.engine.get('registration.require_bank_account_before_approval'),
      this.engine.get('registration.required_document_types'),
    ]);
    const missing: string[] = [];
    const filled: Record<string, boolean> = {
      contactPerson: !!owner.contactPerson, email: !!owner.email, phone: !!owner.phone, addressLine: !!owner.addressLine, city: !!owner.city, state: !!owner.state,
      postalCode: !!owner.postalCode, operatingLocations: (owner.operatingLocations ?? []).length > 0, pan: !!owner.panEnc, gstin: !!owner.gstinEnc, registrationNumber: !!owner.registrationNumber,
    };
    for (const f of fields) if (!filled[f]) missing.push(`profile:${f}`);
    if (needBank && (await this.prisma.ownerBankAccount.count({ where: { ownerId: owner.id, isActive: true } })) === 0) missing.push('bankAccount');
    if (requiredDocs.length) {
      const have = await this.prisma.ownerDocument.findMany({ where: { ownerId: owner.id, status: { not: 'REJECTED' } }, select: { type: true } });
      const types = new Set(have.map((d) => d.type));
      for (const t of requiredDocs) if (!types.has(t)) missing.push(`document:${t}`);
    }
    return missing;
  }

  private async transition(user: AuthUser, id: string, action: Transition, opts: { reason?: string; note?: string } = {}, extra: Prisma.BusOwnerUpdateInput = {}) {
    const owner = await this.load(id);
    assertTransition(action, owner.status);
    const to = OWNER_TARGET[action];
    const updated = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.busOwner.updateMany({ where: { id, status: owner.status }, data: { status: to } });
      if (claimed.count !== 1) throw new ConflictException({ code: 'INVALID_STATE_TRANSITION', message: 'The owner status changed while this request was processed; reload and try again.' });
      const row = await tx.busOwner.update({ where: { id }, data: { ...extra, updatedByUserId: user.id } });
      await this.history(tx, id, owner.status, to, action.toUpperCase(), user.id, opts.reason ?? opts.note ?? null);
      await this.audit.log({
        actor: user, action: AUDIT_ACTION[action],
        entityType: 'BusOwner', entityId: id, ownerId: id, before: { status: owner.status }, after: { status: to }, reason: opts.reason ?? opts.note ?? null,
      }, tx);
      return row;
    });
    this.events.emit(OWNER_EVENTS.statusChanged, { ownerId: id, from: owner.status, to, action, actorUserId: user.id });
    return this.get(user, updated.id, {});
  }

  /** Owner (or platform staff on their behalf) asks for approval; the submitter can never be the approver. */
  async submit(user: AuthUser, id: string) {
    const owner = await this.load(id);
    assertCanEdit(user, owner);
    assertTransition('submit', owner.status);
    const missing = await this.completeness(owner);
    if (missing.length) {
      throw new BadRequestException({ code: 'ONBOARDING_INCOMPLETE', message: 'The owner profile is incomplete: ' + missing.join(', '), details: { missing } });
    }
    return this.transition(user, id, 'submit', {}, { submittedAt: new Date(), submittedByUserId: user.id, rejectedAt: null, rejectionReason: null });
  }

  async approve(user: AuthUser, id: string, note?: string) {
    assertPlatform(user, 'Owners can only be approved by platform administrators.');
    const owner = await this.load(id);
    assertTransition('approve', owner.status);
    await this.engine.assertIndependentApprover(owner.submittedByUserId, user.id, 'owner onboarding');
    await this.engine.assertIndependentApprover(owner.createdByUserId, user.id, 'owner onboarding');
    const missing = await this.completeness(owner);
    if (missing.length) throw new BadRequestException({ code: 'ONBOARDING_INCOMPLETE', message: 'The owner profile is incomplete: ' + missing.join(', '), details: { missing } });
    if (await this.engine.get('registration.require_verification_before_activation')) {
      const required = await this.engine.get('registration.required_document_types');
      const verified = await this.prisma.ownerDocument.findMany({ where: { ownerId: id, status: 'VERIFIED' }, select: { type: true, expiresOn: true } });
      const now = new Date();
      const ok = new Set(verified.filter((d) => !d.expiresOn || d.expiresOn > now).map((d) => d.type));
      const unverified = required.filter((t) => !ok.has(t));
      if (unverified.length) {
        throw new ConflictException({ code: 'DOCUMENTS_NOT_VERIFIED', message: `These required documents are not verified (or have expired): ${unverified.join(', ')}.`, details: { documents: unverified } });
      }
    }
    const now = new Date();
    return this.transition(user, id, 'approve', { note }, {
      approvedAt: now, approvedByUserId: user.id, verificationStatus: 'VERIFIED', verifiedAt: now, verifiedByUserId: user.id, onboardedAt: owner.onboardedAt ?? now, rejectedAt: null, rejectionReason: null,
    });
  }

  async reject(user: AuthUser, id: string, reason: string) {
    assertPlatform(user, 'Owners can only be rejected by platform administrators.');
    return this.transition(user, id, 'reject', { reason }, { rejectedAt: new Date(), rejectionReason: reason, verificationStatus: 'REJECTED' });
  }

  private async guardPlatformOwner(id: string) {
    const o = await this.load(id);
    if (o.isPlatformOwned) throw new ConflictException({ code: 'PLATFORM_OWNER_PROTECTED', message: 'The platform-operated fleet cannot be suspended or deactivated.' });
  }

  async suspend(user: AuthUser, id: string, reason: string) {
    assertPlatform(user);
    await this.guardPlatformOwner(id);
    return this.transition(user, id, 'suspend', { reason }, { suspendedAt: new Date(), suspensionReason: reason, suspendedByUserId: user.id });
  }

  async deactivate(user: AuthUser, id: string, reason: string) {
    assertPlatform(user);
    await this.guardPlatformOwner(id);
    return this.transition(user, id, 'deactivate', { reason });
  }

  async reactivate(user: AuthUser, id: string, reason: string) {
    assertPlatform(user);
    return this.transition(user, id, 'reactivate', { reason }, { suspendedAt: null, suspensionReason: null, suspendedByUserId: null });
  }

  // ───────────────────────── History & activity ─────────────────────────

  async statusHistory(user: AuthUser, id: string) {
    assertCanRead(user, id);
    await this.load(id);
    const rows = await this.prisma.ownerStatusHistory.findMany({ where: { ownerId: id }, orderBy: { createdAt: 'asc' } });
    const names = await this.actorNames(rows.map((r) => r.actorUserId));
    return rows.map((r) => ({ id: r.id, from: r.fromStatus, to: r.toStatus, action: r.action, reason: r.reason, actorUserId: r.actorUserId, actorName: r.actorUserId ? names.get(r.actorUserId) ?? null : null, createdAt: r.createdAt }));
  }

  async activity(user: AuthUser, id: string, q: ActivityQuery) {
    assertCanRead(user, id);
    await this.load(id);
    const where: Prisma.AuditLogWhereInput = { ownerId: id, ...(q.action ? { action: { contains: q.action, mode: 'insensitive' as const } } : {}) };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 25;
    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize, include: { actor: { select: { name: true } } } }),
      this.prisma.auditLog.count({ where }),
    ]);
    return paginate(
      rows.map((r) => ({ id: r.id, action: r.action, entityType: r.entityType, entityId: r.entityId, actorName: r.actor?.name ?? null, actorRole: r.actorRole, before: r.before, after: r.after, reason: r.reason, createdAt: r.createdAt })),
      total, page, pageSize,
    );
  }

  private async actorNames(ids: Array<string | null>): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((i): i is string => !!i))];
    if (!unique.length) return new Map();
    const users = await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  // ───────────────────────── Contacts ─────────────────────────

  async addContact(user: AuthUser, ownerId: string, dto: ContactDto) {
    const owner = await this.load(ownerId);
    assertCanEdit(user, owner);
    const row = await this.prisma.$transaction(async (tx) => {
      const count = await tx.ownerContact.count({ where: { ownerId } });
      const primary = dto.isPrimary || count === 0;
      if (primary) await tx.ownerContact.updateMany({ where: { ownerId }, data: { isPrimary: false } });
      const c = await tx.ownerContact.create({ data: { ownerId, name: dto.name, designation: dto.designation, email: dto.email, phone: dto.phone, isPrimary: primary } });
      await this.audit.log({ actor: user, action: 'OWNER_CONTACT_ADDED', entityType: 'OwnerContact', entityId: c.id, ownerId, after: contactView(c) }, tx);
      return c;
    });
    return contactView(row);
  }

  async updateContact(user: AuthUser, ownerId: string, contactId: string, dto: UpdateContactDto) {
    const owner = await this.load(ownerId);
    assertCanEdit(user, owner);
    const existing = await this.prisma.ownerContact.findFirst({ where: { id: contactId, ownerId } });
    if (!existing) throw new NotFoundException('Contact not found');
    const row = await this.prisma.$transaction(async (tx) => {
      if (dto.isPrimary) await tx.ownerContact.updateMany({ where: { ownerId }, data: { isPrimary: false } });
      const c = await tx.ownerContact.update({ where: { id: contactId }, data: { name: dto.name, designation: dto.designation, email: dto.email, phone: dto.phone, isPrimary: dto.isPrimary } });
      await this.audit.log({ actor: user, action: 'OWNER_CONTACT_UPDATED', entityType: 'OwnerContact', entityId: contactId, ownerId, before: contactView(existing), after: contactView(c) }, tx);
      return c;
    });
    return contactView(row);
  }

  async removeContact(user: AuthUser, ownerId: string, contactId: string) {
    const owner = await this.load(ownerId);
    assertCanEdit(user, owner);
    const existing = await this.prisma.ownerContact.findFirst({ where: { id: contactId, ownerId } });
    if (!existing) throw new NotFoundException('Contact not found');
    await this.prisma.$transaction(async (tx) => {
      await tx.ownerContact.delete({ where: { id: contactId } });
      if (existing.isPrimary) {
        const next = await tx.ownerContact.findFirst({ where: { ownerId }, orderBy: { createdAt: 'asc' } });
        if (next) await tx.ownerContact.update({ where: { id: next.id }, data: { isPrimary: true } });
      }
      await this.audit.log({ actor: user, action: 'OWNER_CONTACT_REMOVED', entityType: 'OwnerContact', entityId: contactId, ownerId, before: contactView(existing) }, tx);
    });
    return { deleted: true };
  }
}
