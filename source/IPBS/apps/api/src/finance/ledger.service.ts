import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { FinancialTransaction, OwnerLedger, Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { fromPaise, toPaise } from '../common/utils';
import { AuditService } from '../platform/audit/audit.module';
import { PrismaService } from '../prisma/prisma.service';
import { PostInput, PostLedgerEntry } from './finance.types';

export interface PostResult {
  transaction: FinancialTransaction;
  /** false when the idempotency key had already been posted (the existing transaction is returned). */
  created: boolean;
  ledger: OwnerLedger[];
}

const TX_OPTIONS = { timeout: 20_000, maxWait: 20_000 } as const;

/**
 * Posting primitives of the immutable ledger. Every transaction is validated to balance (debits = credits, in integer
 * minor units), is written exactly once per idempotency key, and keeps the per-owner statement (OwnerLedger) consistent:
 * rows are appended under a per-owner advisory lock so the running balance can never fork under concurrency.
 * Rows are never updated or deleted (database triggers enforce it); corrections are reversal transactions.
 */
@Injectable()
export class LedgerService {
  private readonly logger = new Logger(LedgerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Throws unless the transaction is well-formed and balanced; the owner statement must mirror the OWNER_PAYABLE lines. */
  assertBalanced(input: PostInput): void {
    if (input.lines.length < 2) throw new BadRequestException('A financial transaction needs at least two lines.');
    let debit = 0;
    let credit = 0;
    const payable = new Map<string, number>();
    for (const l of input.lines) {
      if (!Number.isInteger(l.amount) || l.amount <= 0) throw new BadRequestException(`Ledger line amounts must be positive minor units (got ${l.amount}).`);
      if (l.direction === 'DEBIT') debit += l.amount;
      else credit += l.amount;
      if (l.account === 'OWNER_PAYABLE') {
        if (!l.ownerId) throw new BadRequestException('OWNER_PAYABLE lines must name the owner.');
        payable.set(l.ownerId, (payable.get(l.ownerId) ?? 0) + (l.direction === 'CREDIT' ? l.amount : -l.amount));
      }
    }
    if (debit !== credit) throw new BadRequestException({ code: 'UNBALANCED_TRANSACTION', message: `Debits (${debit}) must equal credits (${credit}).` });

    const statement = new Map<string, number>();
    for (const e of input.ledger ?? []) statement.set(e.ownerId, (statement.get(e.ownerId) ?? 0) + e.amount);
    for (const owner of new Set([...payable.keys(), ...statement.keys()])) {
      if ((payable.get(owner) ?? 0) !== (statement.get(owner) ?? 0)) {
        throw new BadRequestException({ code: 'LEDGER_MISMATCH', message: 'Owner statement entries must equal the OWNER_PAYABLE lines.' });
      }
    }
  }

  /** Post in its own database transaction. A duplicate idempotency key is success (the original is returned). */
  async post(input: PostInput): Promise<PostResult> {
    this.assertBalanced(input);
    const existing = await this.prisma.financialTransaction.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) return { transaction: existing, created: false, ledger: [] };
    try {
      return await this.prisma.$transaction((tx) => this.postWithin(tx, input), TX_OPTIONS);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const target = String((e.meta as { target?: unknown } | undefined)?.target ?? '');
        if (target.includes('reversalOfId')) throw new ConflictException({ code: 'ALREADY_REVERSED', message: 'This transaction has already been reversed.' });
        const dup = await this.prisma.financialTransaction.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
        if (dup) return { transaction: dup, created: false, ledger: [] };
      }
      throw e;
    }
  }

  /** Posting inside a caller-managed transaction (caller handles P2002 / rollbacks). */
  async postWithin(tx: Prisma.TransactionClient, input: PostInput): Promise<PostResult> {
    this.assertBalanced(input);
    const ledgerInput = input.ledger ?? [];
    const owners = [...new Set(ledgerInput.map((e) => e.ownerId))].sort();
    for (const ownerId of owners) await this.lockOwner(tx, ownerId);

    const transaction = await tx.financialTransaction.create({
      data: {
        kind: input.kind,
        description: input.description,
        ownerId: input.ownerId ?? null,
        busId: input.busId ?? null,
        tripId: input.tripId ?? null,
        bookingId: input.bookingId ?? null,
        paymentId: input.paymentId ?? null,
        refundId: input.refundId ?? null,
        expenseId: input.expenseId ?? null,
        settlementId: input.settlementId ?? null,
        categoryId: input.categoryId ?? null,
        currency: input.currency,
        occurredAt: input.occurredAt ?? new Date(),
        idempotencyKey: input.idempotencyKey,
        reversalOfId: input.reversalOfId ?? null,
        snapshot: (input.snapshot ?? undefined) as Prisma.InputJsonValue | undefined,
        createdByUserId: input.createdByUserId ?? null,
        lines: {
          create: input.lines.map((l) => ({
            account: l.account,
            direction: l.direction,
            amount: fromPaise(l.amount),
            ownerId: l.ownerId ?? null,
            memo: l.memo,
          })),
        },
      },
    });

    const ledger: OwnerLedger[] = [];
    for (const ownerId of owners) {
      const entries = ledgerInput.filter((e) => e.ownerId === ownerId);
      ledger.push(...(await this.appendOwnerEntries(tx, transaction, ownerId, entries, input)));
    }
    return { transaction, created: true, ledger };
  }

  /** Serialises all postings that touch one owner's statement for the rest of the DB transaction. */
  async lockOwner(tx: Prisma.TransactionClient, ownerId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`owner-ledger:${ownerId}`}, 0))`;
  }

  private async appendOwnerEntries(
    tx: Prisma.TransactionClient,
    transaction: FinancialTransaction,
    ownerId: string,
    entries: PostLedgerEntry[],
    input: PostInput,
  ): Promise<OwnerLedger[]> {
    const last = await tx.ownerLedger.findFirst({ where: { ownerId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    let balance = last ? toPaise(last.balanceAfter) : 0;
    // Strictly increasing timestamps give every owner statement a total order (ties would make the running balance ambiguous).
    let at = Math.max(Date.now(), last ? last.createdAt.getTime() + 1 : 0);
    const out: OwnerLedger[] = [];
    for (const e of entries) {
      balance += e.amount;
      const stamp = new Date(at++);
      out.push(
        await tx.ownerLedger.create({
          data: {
            ownerId,
            transactionId: transaction.id,
            entryType: e.entryType,
            description: e.description,
            amount: fromPaise(e.amount),
            balanceAfter: fromPaise(balance),
            currency: input.currency,
            availableOn: e.availableOn ?? input.availableOn ?? stamp,
            occurredAt: stamp,
            createdAt: stamp,
          },
        }),
      );
    }
    return out;
  }

  /** Current statement balance of an owner (positive = the platform owes the owner). */
  async balanceOf(ownerId: string, tx?: Prisma.TransactionClient): Promise<number> {
    const last = await (tx ?? this.prisma).ownerLedger.findFirst({ where: { ownerId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    return last ? toPaise(last.balanceAfter) : 0;
  }

  // ───────────────────────── Reversal ─────────────────────────

  /** Reverse a transaction with an equal-and-opposite one. A transaction can be reversed only once (reversalOfId is unique). */
  async reverse(transactionId: string, reason: string, actor: AuthUser | null, opts: { allowedOwnerId?: string } = {}) {
    const original = await this.prisma.financialTransaction.findUnique({
      where: { id: transactionId },
      include: { lines: true, ledger: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }, reversedBy: { select: { id: true } } },
    });
    if (!original || (opts.allowedOwnerId && original.ownerId !== opts.allowedOwnerId)) throw new NotFoundException('Transaction not found');
    if (original.reversedBy) throw new ConflictException({ code: 'ALREADY_REVERSED', message: 'This transaction has already been reversed.' });
    if (original.kind === 'SETTLEMENT_PAYOUT') {
      throw new ConflictException({ code: 'PAYOUT_NOT_REVERSIBLE', message: 'Settlement payouts cannot be reversed; post an adjustment instead.' });
    }

    const result = await this.post({
      kind: 'REVERSAL',
      idempotencyKey: `reversal:${original.id}`,
      description: `Reversal of ${original.kind}: ${reason}`,
      currency: original.currency,
      ownerId: original.ownerId,
      busId: original.busId,
      tripId: original.tripId,
      bookingId: original.bookingId,
      paymentId: original.paymentId,
      refundId: original.refundId,
      expenseId: original.expenseId,
      settlementId: original.settlementId,
      categoryId: original.categoryId,
      reversalOfId: original.id,
      snapshot: { reason, reversalOf: original.id, originalKind: original.kind },
      createdByUserId: actor?.id ?? null,
      lines: original.lines.map((l) => ({
        account: l.account,
        direction: l.direction === 'DEBIT' ? 'CREDIT' : 'DEBIT',
        amount: toPaise(l.amount),
        ownerId: l.ownerId,
        memo: l.memo ?? '',
      })),
      ledger: original.ledger.map((e) => ({
        ownerId: e.ownerId,
        entryType: e.entryType,
        description: `Reversal: ${e.description}`,
        amount: -toPaise(e.amount),
      })),
    });
    await this.audit.log({
      actor,
      action: 'FINANCE_TRANSACTION_REVERSED',
      entityType: 'FinancialTransaction',
      entityId: original.id,
      ownerId: original.ownerId,
      before: { kind: original.kind },
      after: { reversalId: result.transaction.id },
      reason,
    });
    return result;
  }
}
