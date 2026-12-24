import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { BusOwner, OwnerChangeKind, Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { paginate } from '../common/dto/pagination';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { AddBankAccountDto, ChangeRequestQuery } from './dto/owners.dto';
import { DataCryptoService } from './data-crypto.service';
import { appliesDirectly, assertCanEdit, assertCanRead, assertPlatform } from './owner-access';
import { bankView, mask } from './owner-view';

export const OWNER_EVENTS = { statusChanged: 'owner.status_changed' } as const;

/** Fields whose change on an approved owner needs an independent approver. */
export const SENSITIVE_PROFILE_FIELDS = ['legalName', 'type', 'pan', 'gstin', 'registrationNumber'] as const;
export type SensitiveProfileChange = Partial<Record<(typeof SENSITIVE_PROFILE_FIELDS)[number], string>>;

export interface BankPayload {
  accountHolderName: string;
  bankName: string;
  accountNumber: string;
  ifscOrSwift: string;
  isPrimary: boolean;
}

/** Bank accounts and sensitive-change requests – everything that carries PAN / GSTIN / account numbers. */
@Injectable()
export class OwnerSensitiveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: DataCryptoService,
    private readonly audit: AuditService,
    private readonly engine: ConfigEngine,
    private readonly events: EventEmitter2,
  ) {}

  private async owner(id: string): Promise<BusOwner> {
    const o = await this.prisma.busOwner.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('Owner not found');
    return o;
  }

  // ───────────────────────── Bank accounts ─────────────────────────

  async listBankAccounts(user: AuthUser, ownerId: string) {
    assertCanRead(user, ownerId);
    await this.owner(ownerId);
    const rows = await this.prisma.ownerBankAccount.findMany({ where: { ownerId }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] });
    return rows.map(bankView);
  }

  /** Creates the account at once (owner not yet approved) or stages a change request for an independent approver. */
  async addBankAccount(user: AuthUser, ownerId: string, dto: AddBankAccountDto) {
    const owner = await this.owner(ownerId);
    assertCanEdit(user, owner);
    const payload: BankPayload = {
      accountHolderName: dto.accountHolderName, bankName: dto.bankName, accountNumber: dto.accountNumber, ifscOrSwift: dto.ifscOrSwift, isPrimary: !!dto.isPrimary,
    };
    const last4 = dto.accountNumber.slice(-4);
    const dup = await this.prisma.ownerBankAccount.findFirst({ where: { ownerId, accountLast4: last4, ifscOrSwift: dto.ifscOrSwift, isActive: true } });
    if (dup) throw new ConflictException({ code: 'BANK_ACCOUNT_EXISTS', message: 'This bank account is already on file for the owner.' });

    if (appliesDirectly(owner.status)) {
      const created = await this.prisma.$transaction((tx) => this.createBank(tx, user, ownerId, payload));
      return { status: 'APPLIED' as const, bankAccount: bankView(created) };
    }
    const request = await this.stage(user, owner, 'BANK_ACCOUNT_ADD', payload as unknown as Record<string, unknown>, {
      bankName: dto.bankName, accountHolderName: dto.accountHolderName, accountNumber: mask(10, last4), ifscOrSwift: dto.ifscOrSwift, isPrimary: !!dto.isPrimary,
    }, dto.reason);
    return { status: 'PENDING_APPROVAL' as const, changeRequest: request };
  }

  /** Creates a bank account inside the caller's transaction (used by registration and by approved change requests). */
  async createBank(tx: Prisma.TransactionClient, actor: AuthUser | null, ownerId: string, p: BankPayload) {
    const active = await tx.ownerBankAccount.count({ where: { ownerId, isActive: true } });
    const primary = p.isPrimary || active === 0;
    if (primary) await tx.ownerBankAccount.updateMany({ where: { ownerId, isPrimary: true }, data: { isPrimary: false } });
    const row = await tx.ownerBankAccount.create({
      data: {
        ownerId, accountHolderName: p.accountHolderName, bankName: p.bankName, accountNumberEnc: this.crypto.encrypt(p.accountNumber),
        accountLast4: p.accountNumber.slice(-4), ifscOrSwift: p.ifscOrSwift, isPrimary: primary,
      },
    });
    await this.audit.log({ actor, action: 'OWNER_BANK_ACCOUNT_ADDED', entityType: 'OwnerBankAccount', entityId: row.id, ownerId, after: bankView(row) }, tx);
    return row;
  }

  async decideBankVerification(user: AuthUser, ownerId: string, bankId: string, approve: boolean, note?: string) {
    assertPlatform(user);
    await this.owner(ownerId);
    const bank = await this.prisma.ownerBankAccount.findFirst({ where: { id: bankId, ownerId } });
    if (!bank) throw new NotFoundException('Bank account not found');
    if (!approve && !note?.trim()) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'A reason is required to reject a bank account.' });
    const status = approve ? 'VERIFIED' : 'REJECTED';
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.ownerBankAccount.update({ where: { id: bankId }, data: { verificationStatus: status } });
      await this.audit.log({
        actor: user, action: approve ? 'OWNER_BANK_ACCOUNT_VERIFIED' : 'OWNER_BANK_ACCOUNT_REJECTED', entityType: 'OwnerBankAccount', entityId: bankId, ownerId,
        before: { verificationStatus: bank.verificationStatus }, after: { verificationStatus: status }, reason: note ?? null,
      }, tx);
      return row;
    });
    return bankView(updated);
  }

  async deactivateBank(user: AuthUser, ownerId: string, bankId: string, reason: string) {
    assertPlatform(user);
    await this.owner(ownerId);
    const bank = await this.prisma.ownerBankAccount.findFirst({ where: { id: bankId, ownerId } });
    if (!bank) throw new NotFoundException('Bank account not found');
    if (!bank.isActive) throw new ConflictException({ code: 'ALREADY_INACTIVE', message: 'This bank account is already inactive.' });
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.ownerBankAccount.update({ where: { id: bankId }, data: { isActive: false, isPrimary: false } });
      await this.audit.log({ actor: user, action: 'OWNER_BANK_ACCOUNT_DEACTIVATED', entityType: 'OwnerBankAccount', entityId: bankId, ownerId, before: bankView(bank), after: bankView(row), reason }, tx);
      return row;
    });
    return bankView(updated);
  }

  /** Full account number – platform users with `owners.bank.view` only; every reveal is audited. */
  async revealBank(user: AuthUser, ownerId: string, bankId: string) {
    assertPlatform(user, 'Full bank account numbers are only available to authorised platform administrators.');
    await this.owner(ownerId);
    const bank = await this.prisma.ownerBankAccount.findFirst({ where: { id: bankId, ownerId } });
    if (!bank) throw new NotFoundException('Bank account not found');
    await this.audit.log({ actor: user, action: 'OWNER_BANK_ACCOUNT_REVEALED', entityType: 'OwnerBankAccount', entityId: bankId, ownerId, after: { accountLast4: bank.accountLast4 } });
    return { ...bankView(bank), accountNumber: this.crypto.decrypt(bank.accountNumberEnc) };
  }

  // ───────────────────────── Change requests ─────────────────────────

  /** Parks a sensitive change; its values are encrypted and only a masked summary is readable. */
  async stage(user: AuthUser, owner: BusOwner, kind: OwnerChangeKind, payload: Record<string, unknown>, summary: Record<string, unknown>, reason?: string) {
    const pending = await this.prisma.ownerChangeRequest.count({ where: { ownerId: owner.id, kind, status: 'PENDING' } });
    if (pending >= 10) throw new ConflictException({ code: 'TOO_MANY_PENDING_CHANGES', message: 'Too many changes are already waiting for approval.' });
    const row = await this.prisma.$transaction(async (tx) => {
      const r = await tx.ownerChangeRequest.create({
        data: { ownerId: owner.id, kind, payloadEnc: this.crypto.encrypt(JSON.stringify(payload)), summary: summary as Prisma.InputJsonValue, reason: reason ?? null, requestedByUserId: user.id },
      });
      await this.audit.log({ actor: user, action: 'OWNER_CHANGE_REQUESTED', entityType: 'OwnerChangeRequest', entityId: r.id, ownerId: owner.id, after: { kind, summary }, reason: reason ?? null }, tx);
      return r;
    });
    return this.changeView(row);
  }

  private changeView(r: { id: string; ownerId: string; kind: OwnerChangeKind; status: string; summary: Prisma.JsonValue; reason: string | null; requestedByUserId: string | null; decidedByUserId: string | null; decidedAt: Date | null; decisionNote: string | null; createdAt: Date }) {
    return {
      id: r.id, ownerId: r.ownerId, kind: r.kind, status: r.status, summary: r.summary, reason: r.reason, requestedByUserId: r.requestedByUserId,
      decidedByUserId: r.decidedByUserId, decidedAt: r.decidedAt, decisionNote: r.decisionNote, createdAt: r.createdAt,
    };
  }

  async listChanges(user: AuthUser, q: ChangeRequestQuery, ownerIdParam?: string) {
    const ownerId = ownerFilter(user, ownerIdParam ?? q.ownerId);
    if (ownerId) assertCanRead(user, ownerId);
    else if (!user.permissions.includes('owners.view') && !user.permissions.includes('owners.approve')) assertPlatform(user);
    const where: Prisma.OwnerChangeRequestWhereInput = { ...(ownerId ? { ownerId } : {}), ...(q.status ? { status: q.status } : {}) };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.ownerChangeRequest.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.ownerChangeRequest.count({ where }),
    ]);
    return paginate(rows.map((r) => this.changeView(r)), total, page, pageSize);
  }

  async decideChange(user: AuthUser, id: string, approve: boolean, note?: string) {
    assertPlatform(user, 'Only platform administrators can decide on owner changes.');
    const req = await this.prisma.ownerChangeRequest.findUnique({ where: { id } });
    if (!req) throw new NotFoundException('Change request not found');
    if (req.status !== 'PENDING') throw new ConflictException({ code: 'ALREADY_DECIDED', message: `This change request was already ${req.status.toLowerCase()}.` });
    if (!approve && !note?.trim()) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'A reason is required to reject a change.' });
    if (approve) await this.engine.assertIndependentApprover(req.requestedByUserId, user.id, 'owner change');

    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.ownerChangeRequest.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: approve ? 'APPROVED' : 'REJECTED', decidedByUserId: user.id, decidedAt: new Date(), decisionNote: note ?? null },
      });
      if (claimed.count !== 1) throw new ConflictException({ code: 'ALREADY_DECIDED', message: 'This change request was already decided.' });
      if (approve) {
        const payload = JSON.parse(this.crypto.decrypt(req.payloadEnc)) as Record<string, unknown>;
        if (req.kind === 'BANK_ACCOUNT_ADD') await this.createBank(tx, user, req.ownerId, payload as unknown as BankPayload);
        else await this.applyProfileChange(tx, user, req.ownerId, payload as SensitiveProfileChange);
      }
      await this.audit.log({
        actor: user, action: approve ? 'OWNER_CHANGE_APPROVED' : 'OWNER_CHANGE_REJECTED', entityType: 'OwnerChangeRequest', entityId: id, ownerId: req.ownerId,
        before: { status: 'PENDING' }, after: { status: approve ? 'APPROVED' : 'REJECTED', kind: req.kind, summary: req.summary }, reason: note ?? null,
      }, tx);
    });
    return this.changeView((await this.prisma.ownerChangeRequest.findUniqueOrThrow({ where: { id } })));
  }

  /** Writes identity fields; PAN / GSTIN are encrypted, with only the last four characters kept in clear. */
  async applyProfileChange(tx: Prisma.TransactionClient, actor: AuthUser | null, ownerId: string, c: SensitiveProfileChange) {
    const data: Prisma.BusOwnerUpdateInput = { updatedByUserId: actor?.id ?? null };
    if (c.legalName !== undefined) data.legalName = c.legalName;
    if (c.type !== undefined) data.type = c.type as 'INDIVIDUAL' | 'BUSINESS';
    if (c.registrationNumber !== undefined) data.registrationNumber = c.registrationNumber;
    if (c.pan !== undefined) Object.assign(data, { panEnc: this.crypto.encrypt(c.pan), panLast4: c.pan.slice(-4) });
    if (c.gstin !== undefined) Object.assign(data, { gstinEnc: this.crypto.encrypt(c.gstin), gstinLast4: c.gstin.slice(-4) });
    const before = await tx.busOwner.findUniqueOrThrow({ where: { id: ownerId } });
    await tx.busOwner.update({ where: { id: ownerId }, data });
    const safe = (o: Pick<BusOwner, 'legalName' | 'type' | 'registrationNumber' | 'panLast4' | 'gstinLast4'>) => ({
      legalName: o.legalName, type: o.type, registrationNumber: o.registrationNumber, pan: mask(10, o.panLast4), gstin: mask(15, o.gstinLast4),
    });
    const after = await tx.busOwner.findUniqueOrThrow({ where: { id: ownerId } });
    await this.audit.log({ actor, action: 'OWNER_SENSITIVE_FIELDS_CHANGED', entityType: 'BusOwner', entityId: ownerId, ownerId, before: safe(before), after: safe(after) }, tx);
  }

  /** Used by access checks elsewhere: throws unless the actor may act on this owner. */
  assertAccess(user: AuthUser, ownerId: string) {
    assertOwnerAccess(user, ownerId);
  }
}
