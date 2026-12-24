import { basename } from 'node:path';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AgreementScope, AgreementStatus, Prisma } from '@prisma/client';
import { BusinessClock } from '../common/business-clock';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { agreementListItem, agreementDocumentView, agreementView, versionView } from './agreement-view';
import {
  BASIS_DESCRIPTIONS, checkWindow, COMPONENT_RULES, normalizeComponents, normalizeSettlementTerms, REFUND_TREATMENT_DESCRIPTIONS,
} from './agreement-rules';
import {
  AgreementComponentDto, AgreementListQuery, CreateAgreementDocumentDto, CreateAgreementDto, CreateVersionDto, ResolveAgreementQuery, SETTLEMENT_FREQUENCIES, TerminateAgreementDto, UpdateVersionDto,
} from './dto/agreements.dto';
import { DocumentStorageService } from './document-storage.service';
import { assertPlatform } from './owner-access';
import { UploadedFileInput } from './owner-documents.service';
import { AgreementResolutionService, SCOPE_SPECIFICITY } from './agreement-resolution.service';

export const AGREEMENT_EVENTS = {
  /** Emitted when a version becomes ACTIVE. Deliberately not `agreement.activated`: posting fees to the ledger is Phase 1B. */
  versionApproved: 'agreement.version_approved',
} as const;

const OPEN_STATUSES: AgreementStatus[] = ['DRAFT', 'PENDING_APPROVAL'];
const ELIGIBLE_OWNER_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED'];

const fullInclude = { owner: { select: { displayName: true, code: true } }, versions: { include: { components: { orderBy: { sortOrder: 'asc' as const } } } }, documents: { orderBy: { createdAt: 'desc' as const } } } satisfies Prisma.OwnerAgreementInclude;

/** Local midnight of a calendar date in the business timezone, as an instant. */
function startOfDay(ymd: string, tz: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - BusinessClock.offsetMinutes(tz, new Date(guess)) * 60_000;
  t = guess - BusinessClock.offsetMinutes(tz, new Date(t)) * 60_000;
  return new Date(t);
}

const parseInstant = (value: string, tz: string): Date => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? startOfDay(value, tz) : new Date(value));

/** Commercial agreements: scoped, versioned, approved by an independent person, never edited once approved. */
@Injectable()
export class AgreementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ConfigEngine,
    private readonly audit: AuditService,
    private readonly clock: BusinessClock,
    private readonly storage: DocumentStorageService,
    private readonly events: EventEmitter2,
    private readonly resolution: AgreementResolutionService,
  ) {}

  // ───────────────────────── Reference data ─────────────────────────

  async meta() {
    return {
      componentTypes: Object.entries(COMPONENT_RULES).map(([type, r]) => ({ type, uses: r.uses, allowedBases: r.bases, allowedFrequencies: r.frequencies, description: r.describe })),
      calculationBases: Object.entries(BASIS_DESCRIPTIONS).map(([basis, description]) => ({ basis, description })),
      refundTreatments: Object.entries(REFUND_TREATMENT_DESCRIPTIONS).map(([treatment, description]) => ({ treatment, description })),
      scopes: (Object.keys(SCOPE_SPECIFICITY) as AgreementScope[]).map((scope) => ({ scope, specificity: SCOPE_SPECIFICITY[scope] })),
      settlementFrequencies: SETTLEMENT_FREQUENCIES,
      documentTypes: await this.engine.get('agreements.document_types'),
      resolutionRule: 'The most specific scope in force wins (TRIP > BUS > ROUTE > OWNER). Two agreements at the same specificity that are both in force are an error, never a tie-break.',
    };
  }

  // ───────────────────────── Helpers ─────────────────────────

  private async loadFull(id: string) {
    const a = await this.prisma.ownerAgreement.findUnique({ where: { id }, include: fullInclude });
    if (!a) throw new NotFoundException('Agreement not found');
    return a;
  }

  private async loadVersion(agreementId: string, versionNo: number) {
    const v = await this.prisma.agreementVersion.findFirst({ where: { agreementId, version: versionNo }, include: { components: { orderBy: { sortOrder: 'asc' } }, agreement: true } });
    if (!v) throw new NotFoundException('Agreement version not found');
    return v;
  }

  private assertCanWrite(user: AuthUser, ownerId: string) {
    assertOwnerAccess(user, ownerId);
    if (!user.permissions.includes('agreements.create')) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to edit agreements.' });
  }

  /** Validates scope targets and that they belong to the owner. */
  private async checkScope(ownerId: string, dto: Pick<CreateAgreementDto, 'scopeType' | 'routeId' | 'busId' | 'tripId'>) {
    const { scopeType, routeId, busId, tripId } = dto;
    const given = [routeId, busId, tripId].filter(Boolean).length;
    const issue = (message: string) => new BadRequestException({ code: 'INVALID_SCOPE', message });
    if (scopeType === 'OWNER' && given) throw issue('An owner-wide agreement cannot name a route, bus or trip.');
    if (scopeType === 'ROUTE' && (!routeId || given !== 1)) throw issue('A ROUTE agreement needs exactly a routeId.');
    if (scopeType === 'BUS' && (!busId || given !== 1)) throw issue('A BUS agreement needs exactly a busId.');
    if (scopeType === 'TRIP' && (!tripId || given !== 1)) throw issue('A TRIP agreement needs exactly a tripId.');
    if (routeId && !(await this.prisma.route.findUnique({ where: { id: routeId }, select: { id: true } }))) throw issue('Unknown route.');
    if (busId) {
      const bus = await this.prisma.bus.findUnique({ where: { id: busId }, select: { ownerId: true } });
      if (!bus) throw issue('Unknown bus.');
      if (bus!.ownerId !== ownerId) throw new BadRequestException({ code: 'INVALID_SCOPE', message: 'The bus does not belong to this owner.' });
    }
    if (tripId) {
      const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { ownerId: true } });
      if (!trip) throw issue('Unknown trip.');
      if (trip!.ownerId !== ownerId) throw new BadRequestException({ code: 'INVALID_SCOPE', message: 'The trip does not belong to this owner.' });
    }
  }

  /** Normalises and validates the commercial terms. Currency, tax codes and timezone all come from configuration. */
  /** Profit is defined for the owner's whole operation, so a profit-share component is only allowed on an owner-wide agreement. */
  private assertProfitShareScope(scope: AgreementScope, components: Array<{ type: string }>) {
    if (scope !== 'OWNER' && components.some((c) => c.type === 'PROFIT_SHARE')) {
      throw new BadRequestException({ code: 'INVALID_AGREEMENT_TERMS', message: 'The agreement terms are not valid: a PROFIT_SHARE component is only supported on an owner-wide (OWNER scope) agreement.' });
    }
  }

  private async buildTerms(ownerId: string, t: { effectiveFrom: string; effectiveTo?: string | null; settlementTerms: Parameters<typeof normalizeSettlementTerms>[0]; components: AgreementComponentDto[] }) {
    const [tz, currency, taxRules] = await Promise.all([this.clock.tz({ ownerId }), this.engine.get('financial.currency', { ownerId }), this.engine.get('tax.rules', { ownerId })]);
    const from = parseInstant(t.effectiveFrom, tz);
    const to = t.effectiveTo ? parseInstant(t.effectiveTo, tz) : null;
    checkWindow(from, to);
    const components = normalizeComponents(t.components, taxRules.map((r) => r.code));
    return { from, to, currency, settlementTerms: normalizeSettlementTerms(t.settlementTerms), components };
  }

  private async assertNotBackdated(ownerId: string, from: Date) {
    const tz = await this.clock.tz({ ownerId });
    if (BusinessClock.ymd(from, tz) < BusinessClock.ymd(new Date(), tz) && !(await this.engine.get('agreements.allow_backdating'))) {
      throw new BadRequestException({
        code: 'BACKDATING_NOT_ALLOWED',
        message: 'An agreement cannot take effect before today: bookings and ledger entries already recorded are never re-priced.',
      });
    }
  }

  private componentData(c: ReturnType<typeof normalizeComponents>[number]): Prisma.AgreementComponentCreateWithoutVersionInput {
    return { ...c };
  }

  private auditTerms(v: Parameters<typeof versionView>[0]) {
    const x = versionView(v);
    return { version: x.version, status: x.status, effectiveFrom: x.effectiveFrom, effectiveTo: x.effectiveTo, settlementTerms: x.settlementTerms, components: x.components.map(({ id: _id, ...c }) => c) };
  }

  /** Which agreement applies? Owner users are confined to their own owner (foreign trips/buses look like "not found"). */
  async resolveFor(user: AuthUser, q: ResolveAgreementQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    try {
      return await this.resolution.resolveOrThrow({ ownerId, tripId: q.tripId, busId: q.busId, routeId: q.routeId, at: q.at ? new Date(q.at) : undefined });
    } catch (e) {
      const code = (e as { getResponse?: () => { code?: string } }).getResponse?.()?.code;
      if (user.ownerId && code === 'CONTEXT_MISMATCH') throw new NotFoundException('Not found');
      throw e;
    }
  }

  // ───────────────────────── Create / read ─────────────────────────

  async create(user: AuthUser, dto: CreateAgreementDto) {
    const ownerId = ownerFilter(user, dto.ownerId) ?? dto.ownerId;
    this.assertCanWrite(user, ownerId);
    const owner = await this.prisma.busOwner.findUnique({ where: { id: ownerId }, select: { id: true, status: true } });
    if (!owner) throw new NotFoundException('Owner not found');
    if (!ELIGIBLE_OWNER_STATUSES.includes(owner.status)) {
      throw new ConflictException({ code: 'OWNER_NOT_ELIGIBLE', message: `Agreements cannot be created for an owner in status ${owner.status}.` });
    }
    await this.checkScope(ownerId, dto);
    const terms = await this.buildTerms(ownerId, dto);
    this.assertProfitShareScope(dto.scopeType, terms.components);

    const agreement = await this.prisma.$transaction(async (tx) => {
      const a = await tx.ownerAgreement.create({
        data: {
          ownerId, title: dto.name, description: dto.description, status: 'DRAFT', currentVersion: 0, scopeType: dto.scopeType,
          routeId: dto.routeId, busId: dto.busId, tripId: dto.tripId, createdByUserId: user.id,
          versions: {
            create: {
              version: 1, status: 'DRAFT', effectiveFrom: terms.from, effectiveTo: terms.to, currency: terms.currency, settlementTerms: terms.settlementTerms as unknown as Prisma.InputJsonValue,
              notes: dto.notes, changeReason: dto.reason, createdByUserId: user.id, components: { create: terms.components.map((c) => this.componentData(c)) },
            },
          },
        },
        include: fullInclude,
      });
      await this.audit.log({
        actor: user, action: 'AGREEMENT_CREATED', entityType: 'OwnerAgreement', entityId: a.id, ownerId,
        after: { name: a.title, scope: { type: a.scopeType, routeId: a.routeId, busId: a.busId, tripId: a.tripId }, version: this.auditTerms(a.versions[0]) }, reason: dto.reason,
      }, tx);
      return a;
    });
    return agreementView(agreement);
  }

  async list(user: AuthUser, q: AgreementListQuery) {
    const ownerId = ownerFilter(user, q.ownerId);
    const at = q.effectiveOn ? new Date(q.effectiveOn) : null;
    const where: Prisma.OwnerAgreementWhereInput = {
      ...(ownerId ? { ownerId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.scopeType ? { scopeType: q.scopeType } : {}),
      ...(q.q ? { OR: [{ title: { contains: q.q, mode: 'insensitive' } }, { description: { contains: q.q, mode: 'insensitive' } }, { owner: { displayName: { contains: q.q, mode: 'insensitive' } } }] } : {}),
      ...(at ? { versions: { some: { status: 'ACTIVE', effectiveFrom: { lte: at }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }] } } } : {}),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.ownerAgreement.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize,
        include: { owner: { select: { displayName: true, code: true } }, versions: { include: { components: true } } },
      }),
      this.prisma.ownerAgreement.count({ where }),
    ]);
    return paginate(rows.map(agreementListItem), total, page, pageSize);
  }

  async get(user: AuthUser, id: string) {
    const a = await this.loadFull(id);
    assertOwnerAccess(user, a.ownerId);
    return agreementView(a);
  }

  /** Audit trail of one agreement: the agreement itself, each of its versions and its documents (who, what, when, why). */
  async activity(user: AuthUser, id: string, q: { page?: number; pageSize?: number }) {
    const a = await this.prisma.ownerAgreement.findUnique({ where: { id }, select: { ownerId: true, versions: { select: { id: true } }, documents: { select: { id: true } } } });
    if (!a) throw new NotFoundException('Agreement not found');
    assertOwnerAccess(user, a.ownerId);
    const where: Prisma.AuditLogWhereInput = {
      OR: [
        { entityType: 'OwnerAgreement', entityId: id },
        { entityType: 'AgreementVersion', entityId: { in: a.versions.map((v) => v.id) } },
        { entityType: 'AgreementDocument', entityId: { in: a.documents.map((d) => d.id) } },
      ],
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 25;
    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize, include: { actor: { select: { name: true } } } }),
      this.prisma.auditLog.count({ where }),
    ]);
    return paginate(
      rows.map((r) => ({ id: r.id, action: r.action, entityType: r.entityType, entityId: r.entityId, actorName: r.actor?.name ?? null, actorRole: r.actorRole, reason: r.reason, createdAt: r.createdAt })),
      total, page, pageSize,
    );
  }

  // ───────────────────────── Versions ─────────────────────────

  /** A further version of an existing agreement (the way to change terms). Older versions are never edited. */
  async createVersion(user: AuthUser, agreementId: string, dto: CreateVersionDto) {
    const a = await this.loadFull(agreementId);
    this.assertCanWrite(user, a.ownerId);
    if (!['ACTIVE', 'EXPIRED'].includes(a.status)) {
      throw new ConflictException({ code: 'INVALID_STATE_TRANSITION', message: `A new version can only be added to an ACTIVE or EXPIRED agreement (this one is ${a.status}). Edit the draft version instead.` });
    }
    if (a.versions.some((v) => OPEN_STATUSES.includes(v.status))) {
      throw new ConflictException({ code: 'OPEN_VERSION_EXISTS', message: 'Finish (approve, reject or edit) the open version before creating another.' });
    }
    const terms = await this.buildTerms(a.ownerId, dto);
    this.assertProfitShareScope(a.scopeType, terms.components);
    const next = Math.max(...a.versions.map((v) => v.version)) + 1;
    const created = await this.prisma.$transaction(async (tx) => {
      const v = await tx.agreementVersion.create({
        data: {
          agreementId, version: next, status: 'DRAFT', effectiveFrom: terms.from, effectiveTo: terms.to, currency: terms.currency,
          settlementTerms: terms.settlementTerms as unknown as Prisma.InputJsonValue, notes: dto.notes, changeReason: dto.reason, createdByUserId: user.id,
          components: { create: terms.components.map((c) => this.componentData(c)) },
        },
        include: { components: { orderBy: { sortOrder: 'asc' } } },
      });
      await this.audit.log({ actor: user, action: 'AGREEMENT_VERSION_CREATED', entityType: 'AgreementVersion', entityId: v.id, ownerId: a.ownerId, after: this.auditTerms(v), reason: dto.reason }, tx);
      return v;
    });
    return versionView(created);
  }

  /** Drafts (and rejected versions) can be edited; submitted, approved or historical versions never. */
  async updateVersion(user: AuthUser, agreementId: string, versionNo: number, dto: UpdateVersionDto) {
    const v = await this.loadVersion(agreementId, versionNo);
    this.assertCanWrite(user, v.agreement.ownerId);
    if (!['DRAFT', 'REJECTED'].includes(v.status)) {
      throw new ConflictException({ code: 'VERSION_LOCKED', message: `Version ${versionNo} is ${v.status} and cannot be edited. Create a new version to change the terms.` });
    }
    const current = versionView(v);
    const merged = await this.buildTerms(v.agreement.ownerId, {
      effectiveFrom: dto.effectiveFrom ?? current.effectiveFrom.toISOString(),
      effectiveTo: dto.effectiveTo === undefined ? current.effectiveTo?.toISOString() ?? null : dto.effectiveTo,
      settlementTerms: dto.settlementTerms ?? (current.settlementTerms as unknown as Parameters<typeof normalizeSettlementTerms>[0]),
      components: dto.components ?? (current.components.map((c) => ({ ...c, rate: c.rate ?? undefined, amount: c.amount ?? undefined, minAmount: c.minAmount ?? undefined, maxAmount: c.maxAmount ?? undefined, description: c.description ?? undefined })) as AgreementComponentDto[]),
    });
    this.assertProfitShareScope(v.agreement.scopeType, merged.components);
    const before = this.auditTerms(v);
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.agreementComponent.deleteMany({ where: { versionId: v.id } });
      const row = await tx.agreementVersion.update({
        where: { id: v.id },
        data: {
          status: 'DRAFT', effectiveFrom: merged.from, effectiveTo: merged.to, currency: merged.currency, settlementTerms: merged.settlementTerms as unknown as Prisma.InputJsonValue,
          notes: dto.notes ?? v.notes, changeReason: dto.reason ?? v.changeReason, rejectedAt: null, rejectedByUserId: null, rejectionReason: null,
          components: { create: merged.components.map((c) => this.componentData(c)) },
        },
        include: { components: { orderBy: { sortOrder: 'asc' } } },
      });
      if (v.agreement.status === 'REJECTED') await tx.ownerAgreement.update({ where: { id: agreementId }, data: { status: 'DRAFT' } });
      await this.audit.log({ actor: user, action: 'AGREEMENT_VERSION_UPDATED', entityType: 'AgreementVersion', entityId: v.id, ownerId: v.agreement.ownerId, before, after: this.auditTerms(row), reason: dto.reason ?? null }, tx);
      return row;
    });
    return versionView(updated);
  }

  async submitVersion(user: AuthUser, agreementId: string, versionNo: number) {
    const v = await this.loadVersion(agreementId, versionNo);
    this.assertCanWrite(user, v.agreement.ownerId);
    if (v.status !== 'DRAFT') throw new ConflictException({ code: 'INVALID_STATE_TRANSITION', message: `Only a DRAFT version can be submitted (version ${versionNo} is ${v.status}).` });
    // Re-validate so a version that is no longer valid (e.g. a tax code removed since drafting) is caught now, not at approval.
    await this.buildTerms(v.agreement.ownerId, {
      effectiveFrom: v.effectiveFrom.toISOString(), effectiveTo: v.effectiveTo?.toISOString() ?? null, settlementTerms: v.settlementTerms as never,
      components: versionView(v).components.map((c) => ({ ...c, rate: c.rate ?? undefined, amount: c.amount ?? undefined, minAmount: c.minAmount ?? undefined, maxAmount: c.maxAmount ?? undefined, description: c.description ?? undefined })) as AgreementComponentDto[],
    });
    await this.assertNotBackdated(v.agreement.ownerId, v.effectiveFrom);
    await this.prisma.$transaction(async (tx) => {
      await tx.agreementVersion.update({ where: { id: v.id }, data: { status: 'PENDING_APPROVAL', submittedByUserId: user.id, submittedAt: new Date() } });
      if (['DRAFT', 'REJECTED'].includes(v.agreement.status)) await tx.ownerAgreement.update({ where: { id: agreementId }, data: { status: 'PENDING_APPROVAL' } });
      await this.audit.log({
        actor: user, action: 'AGREEMENT_VERSION_SUBMITTED', entityType: 'AgreementVersion', entityId: v.id, ownerId: v.agreement.ownerId,
        before: { status: 'DRAFT' }, after: { status: 'PENDING_APPROVAL', version: versionNo },
      }, tx);
    });
    return versionView(await this.loadVersion(agreementId, versionNo));
  }

  /** Owner acceptance of the terms (required before approval when `commission.require_owner_acceptance` is on). */
  async acceptVersion(user: AuthUser, agreementId: string, versionNo: number) {
    const v = await this.loadVersion(agreementId, versionNo);
    assertOwnerAccess(user, v.agreement.ownerId);
    if (!user.permissions.includes('agreements.accept')) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to accept agreements.' });
    if (v.status !== 'PENDING_APPROVAL') throw new ConflictException({ code: 'INVALID_STATE_TRANSITION', message: `Only a version that is pending approval can be accepted (this one is ${v.status}).` });
    if (v.acceptedAt) throw new ConflictException({ code: 'ALREADY_ACCEPTED', message: 'This version was already accepted.' });
    await this.prisma.$transaction(async (tx) => {
      await tx.agreementVersion.update({ where: { id: v.id }, data: { acceptedAt: new Date(), acceptedByUserId: user.id } });
      await this.audit.log({ actor: user, action: 'AGREEMENT_VERSION_ACCEPTED', entityType: 'AgreementVersion', entityId: v.id, ownerId: v.agreement.ownerId, after: { version: versionNo } }, tx);
    });
    return versionView(await this.loadVersion(agreementId, versionNo));
  }

  async rejectVersion(user: AuthUser, agreementId: string, versionNo: number, reason: string) {
    assertPlatform(user, 'Agreements can only be rejected by platform administrators.');
    const v = await this.loadVersion(agreementId, versionNo);
    if (v.status !== 'PENDING_APPROVAL') throw new ConflictException({ code: 'INVALID_STATE_TRANSITION', message: `Only a version that is pending approval can be rejected (this one is ${v.status}).` });
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.agreementVersion.updateMany({
        where: { id: v.id, status: 'PENDING_APPROVAL' }, data: { status: 'REJECTED', rejectedAt: new Date(), rejectedByUserId: user.id, rejectionReason: reason },
      });
      if (claimed.count !== 1) throw new ConflictException({ code: 'ALREADY_DECIDED', message: 'This version was already decided.' });
      if (v.agreement.status === 'PENDING_APPROVAL') await tx.ownerAgreement.update({ where: { id: agreementId }, data: { status: 'REJECTED' } });
      await this.audit.log({
        actor: user, action: 'AGREEMENT_VERSION_REJECTED', entityType: 'AgreementVersion', entityId: v.id, ownerId: v.agreement.ownerId,
        before: { status: 'PENDING_APPROVAL' }, after: { status: 'REJECTED', version: versionNo }, reason,
      }, tx);
    });
    return versionView(await this.loadVersion(agreementId, versionNo));
  }

  /**
   * Approval makes the version binding. Runs under a per-owner lock so two approvals can never create overlapping
   * agreements for the same scope; the previous version of the same agreement is closed at the new start date.
   */
  async approveVersion(user: AuthUser, agreementId: string, versionNo: number, note?: string) {
    assertPlatform(user, 'Agreements can only be approved by platform administrators.');
    const head = await this.loadVersion(agreementId, versionNo);
    const ownerId = head.agreement.ownerId;

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`agreements:${ownerId}`}, 0))`;
      const v = await tx.agreementVersion.findFirstOrThrow({ where: { id: head.id }, include: { components: { orderBy: { sortOrder: 'asc' } }, agreement: true } });
      if (v.status !== 'PENDING_APPROVAL') throw new ConflictException({ code: 'INVALID_STATE_TRANSITION', message: `Only a version that is pending approval can be approved (this one is ${v.status}).` });
      if (v.agreement.status === 'TERMINATED') throw new ConflictException({ code: 'AGREEMENT_TERMINATED', message: 'A terminated agreement cannot be approved again.' });

      // Maker–checker: neither the author nor the submitter may approve (unless self-approval is explicitly switched on).
      await this.engine.assertIndependentApprover(v.submittedByUserId, user.id, 'agreement');
      await this.engine.assertIndependentApprover(v.createdByUserId, user.id, 'agreement');

      const owner = await tx.busOwner.findUniqueOrThrow({ where: { id: ownerId }, select: { status: true } });
      if (owner.status !== 'ACTIVE') throw new ConflictException({ code: 'OWNER_NOT_ACTIVE', message: `The owner is ${owner.status}; agreements can only be approved for an ACTIVE owner.` });
      if (!v.acceptedAt && (await this.engine.get('commission.require_owner_acceptance', { ownerId }))) {
        throw new ConflictException({ code: 'ACCEPTANCE_REQUIRED', message: 'The owner must accept this version before it can be approved.' });
      }
      await this.assertNotBackdated(ownerId, v.effectiveFrom);

      // Earlier versions of the same agreement: history must be linear; the one in force is closed at the new start.
      const siblings = await tx.agreementVersion.findMany({ where: { agreementId, status: 'ACTIVE', id: { not: v.id } } });
      if (siblings.some((s) => s.effectiveFrom >= v.effectiveFrom)) {
        throw new ConflictException({ code: 'VERSION_ORDER', message: 'A new version must take effect after every earlier approved version of this agreement.' });
      }

      // Other agreements of the same owner and exactly the same scope must not overlap in time.
      const a = v.agreement;
      const others = await tx.agreementVersion.findMany({
        where: { status: 'ACTIVE', agreement: { id: { not: a.id }, ownerId, scopeType: a.scopeType, routeId: a.routeId, busId: a.busId, tripId: a.tripId } },
        include: { agreement: { select: { id: true, title: true } } },
      });
      const far = new Date('9999-12-31T00:00:00Z').getTime();
      const overlaps = others.filter((o) => o.effectiveFrom.getTime() < (v.effectiveTo?.getTime() ?? far) && v.effectiveFrom.getTime() < (o.effectiveTo?.getTime() ?? far));
      if (overlaps.length) {
        throw new ConflictException({
          code: 'AGREEMENT_CONFLICT',
          message: 'Another approved agreement already covers the same owner and scope in this period. Terminate it or change the effective dates first.',
          details: { conflicts: overlaps.map((o) => ({ agreementId: o.agreementId, name: o.agreement.title, version: o.version, effectiveFrom: o.effectiveFrom, effectiveTo: o.effectiveTo })) },
        });
      }

      const closed: Array<{ version: number; effectiveTo: Date }> = [];
      for (const s of siblings) {
        if (s.effectiveTo === null || s.effectiveTo > v.effectiveFrom) {
          await tx.agreementVersion.update({ where: { id: s.id }, data: { effectiveTo: v.effectiveFrom } });
          closed.push({ version: s.version, effectiveTo: v.effectiveFrom });
        }
      }
      const approved = await tx.agreementVersion.update({
        where: { id: v.id }, data: { status: 'ACTIVE', approvedByUserId: user.id, approvedAt: new Date() }, include: { components: { orderBy: { sortOrder: 'asc' } } },
      });
      await tx.ownerAgreement.update({ where: { id: a.id }, data: { status: 'ACTIVE', currentVersion: Math.max(a.currentVersion, v.version) } });
      await this.audit.log({
        actor: user, action: 'AGREEMENT_VERSION_APPROVED', entityType: 'AgreementVersion', entityId: v.id, ownerId,
        before: { status: 'PENDING_APPROVAL' }, after: { ...this.auditTerms(approved), closedPreviousVersions: closed }, reason: note ?? null,
      }, tx);
      return approved;
    });
    this.events.emit(AGREEMENT_EVENTS.versionApproved, { agreementId, versionId: result.id, version: result.version, ownerId, actorUserId: user.id });
    return versionView(result);
  }

  // ───────────────────────── Termination & expiry ─────────────────────────

  /** Ends an agreement. Versions in force end at the termination time; versions not yet in force or still open are withdrawn. */
  async terminate(user: AuthUser, agreementId: string, dto: TerminateAgreementDto) {
    assertPlatform(user, 'Agreements can only be terminated by platform administrators.');
    const a = await this.loadFull(agreementId);
    if (a.status !== 'ACTIVE') throw new ConflictException({ code: 'INVALID_STATE_TRANSITION', message: `Only an ACTIVE agreement can be terminated (this one is ${a.status}).` });
    const tz = await this.clock.tz({ ownerId: a.ownerId });
    const now = new Date();
    const end = dto.effectiveTo ? parseInstant(dto.effectiveTo, tz) : now;
    if (end < new Date(now.getTime() - 60_000)) throw new BadRequestException({ code: 'INVALID_DATE', message: 'An agreement cannot be terminated in the past.' });

    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`agreements:${a.ownerId}`}, 0))`;
      const summary: Array<{ version: number; result: string }> = [];
      for (const v of a.versions) {
        if (v.status === 'ACTIVE') {
          if (v.effectiveFrom >= end) {
            await tx.agreementVersion.update({ where: { id: v.id }, data: { status: 'TERMINATED' } });
            summary.push({ version: v.version, result: 'withdrawn before taking effect' });
          } else if (v.effectiveTo === null || v.effectiveTo > end) {
            await tx.agreementVersion.update({ where: { id: v.id }, data: { effectiveTo: end } });
            summary.push({ version: v.version, result: `ends ${end.toISOString()}` });
          }
        } else if (OPEN_STATUSES.includes(v.status)) {
          await tx.agreementVersion.update({ where: { id: v.id }, data: { status: 'TERMINATED' } });
          summary.push({ version: v.version, result: 'open version withdrawn' });
        }
      }
      await tx.ownerAgreement.update({ where: { id: agreementId }, data: { status: 'TERMINATED', terminatedAt: now, terminatedByUserId: user.id, terminationReason: dto.reason } });
      await this.audit.log({
        actor: user, action: 'AGREEMENT_TERMINATED', entityType: 'OwnerAgreement', entityId: agreementId, ownerId: a.ownerId,
        before: { status: a.status }, after: { status: 'TERMINATED', effectiveTo: end, versions: summary }, reason: dto.reason,
      }, tx);
    });
    return agreementView(await this.loadFull(agreementId));
  }

  /** Marks versions whose end date has passed as EXPIRED, and agreements left with nothing in force. */
  async sweepExpired(now = new Date()) {
    const versions = await this.prisma.agreementVersion.findMany({ where: { status: 'ACTIVE', effectiveTo: { lte: now } }, select: { id: true } });
    if (versions.length) await this.prisma.agreementVersion.updateMany({ where: { id: { in: versions.map((v) => v.id) } }, data: { status: 'EXPIRED' } });
    const stale = await this.prisma.ownerAgreement.findMany({ where: { status: 'ACTIVE', versions: { none: { status: 'ACTIVE' } } }, select: { id: true, ownerId: true } });
    for (const a of stale) {
      await this.prisma.ownerAgreement.update({ where: { id: a.id }, data: { status: 'EXPIRED' } });
      await this.audit.log({ actor: null, action: 'AGREEMENT_EXPIRED', entityType: 'OwnerAgreement', entityId: a.id, ownerId: a.ownerId, after: { status: 'EXPIRED' } });
    }
    return { versionsExpired: versions.length, agreementsExpired: stale.length };
  }

  // ───────────────────────── Supporting documents ─────────────────────────

  async listDocuments(user: AuthUser, agreementId: string) {
    const a = await this.loadFull(agreementId);
    assertOwnerAccess(user, a.ownerId);
    return a.documents.map(agreementDocumentView);
  }

  async uploadDocument(user: AuthUser, agreementId: string, dto: CreateAgreementDocumentDto, file: UploadedFileInput | undefined) {
    const a = await this.loadFull(agreementId);
    this.assertCanWrite(user, a.ownerId);
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach the document in the "file" field.' });
    const allowed = await this.engine.get('agreements.document_types');
    if (!allowed.includes(dto.type)) throw new BadRequestException({ code: 'UNSUPPORTED_DOCUMENT_TYPE', message: `Document type must be one of: ${allowed.join(', ')}.`, details: { allowed } });
    if (dto.versionId && !a.versions.some((v) => v.id === dto.versionId)) throw new BadRequestException({ code: 'INVALID_VERSION', message: 'versionId does not belong to this agreement.' });

    const stored = await this.storage.save(`agreement-documents/${agreementId}`, { buffer: file.buffer, size: file.size, mimetype: file.mimetype });
    const fileName = basename(file.originalname).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'document';
    try {
      const doc = await this.prisma.$transaction(async (tx) => {
        const d = await tx.agreementDocument.create({
          data: { agreementId, versionId: dto.versionId, type: dto.type, fileName, mimeType: stored.mimeType, sizeBytes: file.size, storagePath: stored.storagePath, uploadedByUserId: user.id },
        });
        await this.audit.log({ actor: user, action: 'AGREEMENT_DOCUMENT_UPLOADED', entityType: 'AgreementDocument', entityId: d.id, ownerId: a.ownerId, after: agreementDocumentView(d) }, tx);
        return d;
      });
      return agreementDocumentView(doc);
    } catch (e) {
      await this.storage.remove(stored.storagePath);
      throw e;
    }
  }

  async openDocument(user: AuthUser, agreementId: string, docId: string) {
    const a = await this.loadFull(agreementId);
    assertOwnerAccess(user, a.ownerId);
    const doc = a.documents.find((d) => d.id === docId);
    if (!doc) throw new NotFoundException('Document not found');
    if (!(await this.storage.exists(doc.storagePath))) throw new NotFoundException('The stored file is missing.');
    await this.audit.log({ actor: user, action: 'AGREEMENT_DOCUMENT_DOWNLOADED', entityType: 'AgreementDocument', entityId: doc.id, ownerId: a.ownerId, after: { type: doc.type, fileName: doc.fileName } });
    return { stream: this.storage.open(doc.storagePath), fileName: doc.fileName, mime: doc.mimeType };
  }
}

