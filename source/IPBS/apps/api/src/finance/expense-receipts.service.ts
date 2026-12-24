import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ExpenseReceipt } from '@prisma/client';
import { createHash } from 'node:crypto';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess } from '../common/owner-scope';
import { DocumentStorageService } from '../owners/document-storage.service';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';

export interface UploadedReceipt {
  buffer: Buffer;
  mimetype: string;
  size: number;
  originalname?: string;
}

const view = (r: ExpenseReceipt) => ({ id: r.id, expenseId: r.expenseId, fileName: r.fileName, mimeType: r.mimeType, sizeBytes: r.sizeBytes, sha256: r.sha256, uploadedByUserId: r.uploadedByUserId, createdAt: r.createdAt });

/**
 * Expense receipts. Files go through the platform's central upload policy (size / type / content signature from configuration),
 * are stored privately with random names and are only served through authenticated, owner-isolated downloads.
 * Receipts can only change while the expense is still editable, so what an approver saw is what was approved.
 */
@Injectable()
export class ExpenseReceiptsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: DocumentStorageService,
    private readonly engine: ConfigEngine,
    private readonly audit: AuditService,
  ) {}

  private async expenseFor(user: AuthUser, expenseId: string) {
    const e = await this.prisma.expense.findUnique({ where: { id: expenseId }, select: { id: true, ownerId: true, status: true } });
    if (!e) throw new NotFoundException('Expense not found');
    try {
      assertOwnerAccess(user, e.ownerId);
    } catch {
      throw new NotFoundException('Expense not found');
    }
    return e;
  }

  async list(user: AuthUser, expenseId: string) {
    await this.expenseFor(user, expenseId);
    return (await this.prisma.expenseReceipt.findMany({ where: { expenseId }, orderBy: { createdAt: 'asc' } })).map(view);
  }

  async upload(user: AuthUser, expenseId: string, file: UploadedReceipt | undefined) {
    const e = await this.expenseFor(user, expenseId);
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach a receipt file.' });
    if (!['DRAFT', 'REJECTED'].includes(e.status)) throw new ConflictException({ code: 'EXPENSE_LOCKED', message: `Receipts cannot change on a ${e.status} expense.` });
    const max = await this.engine.get('finance.expense_receipt_max_files');
    if ((await this.prisma.expenseReceipt.count({ where: { expenseId } })) >= max) {
      throw new ConflictException({ code: 'TOO_MANY_RECEIPTS', message: `At most ${max} receipts can be attached to one expense.` });
    }
    const stored = await this.storage.save(`expense-receipts/${e.ownerId}`, file); // central policy: size, allowed types, content signature
    const safeName = (file.originalname ?? 'receipt').replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'receipt';
    const row = await this.prisma.expenseReceipt.create({
      data: {
        expenseId, ownerId: e.ownerId, fileName: safeName, mimeType: stored.mimeType, sizeBytes: file.size,
        sha256: createHash('sha256').update(file.buffer).digest('hex'), storagePath: stored.storagePath, uploadedByUserId: user.id,
      },
    });
    await this.audit.log({ actor: user, action: 'EXPENSE_RECEIPT_ADDED', entityType: 'Expense', entityId: expenseId, ownerId: e.ownerId, after: { receiptId: row.id, sha256: row.sha256 } });
    return view(row);
  }

  async remove(user: AuthUser, expenseId: string, receiptId: string) {
    const e = await this.expenseFor(user, expenseId);
    if (!['DRAFT', 'REJECTED'].includes(e.status)) throw new ConflictException({ code: 'EXPENSE_LOCKED', message: `Receipts cannot change on a ${e.status} expense.` });
    const r = await this.prisma.expenseReceipt.findFirst({ where: { id: receiptId, expenseId } });
    if (!r) throw new NotFoundException('Receipt not found');
    await this.prisma.expenseReceipt.delete({ where: { id: receiptId } });
    await this.storage.remove(r.storagePath);
    await this.audit.log({ actor: user, action: 'EXPENSE_RECEIPT_REMOVED', entityType: 'Expense', entityId: expenseId, ownerId: e.ownerId, before: { receiptId, sha256: r.sha256 } });
    return { deleted: true };
  }

  async open(user: AuthUser, expenseId: string, receiptId: string) {
    const e = await this.expenseFor(user, expenseId);
    const r = await this.prisma.expenseReceipt.findFirst({ where: { id: receiptId, expenseId } });
    if (!r || !(await this.storage.exists(r.storagePath))) throw new NotFoundException('Receipt not found');
    await this.audit.log({ actor: user, action: 'EXPENSE_RECEIPT_DOWNLOADED', entityType: 'Expense', entityId: expenseId, ownerId: e.ownerId, after: { receiptId } });
    return { stream: this.storage.open(r.storagePath), mime: r.mimeType, fileName: r.fileName };
  }

  /** Submit-time rule: when receipts are required (and the amount reaches the threshold) at least one must be attached. */
  async assertReceiptRule(expense: { id: string; ownerId: string; amount: { toString(): string } | number }) {
    const ctx = { ownerId: expense.ownerId };
    if (!(await this.engine.get('finance.expense_receipts_required', ctx))) return;
    const threshold = await this.engine.get('finance.expense_receipt_threshold', ctx);
    if (Number(expense.amount.toString()) < threshold) return;
    if (!(await this.prisma.expenseReceipt.count({ where: { expenseId: expense.id } }))) {
      throw new ConflictException({ code: 'RECEIPT_REQUIRED', message: 'Attach a receipt before submitting this expense.' });
    }
  }
}
