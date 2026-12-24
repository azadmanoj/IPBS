import { ConflictException, ForbiddenException, Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { OwnerSettlement, Prisma, SettlementPayout } from '@prisma/client';
import { BusinessClock } from '../common/business-clock';
import { AuthUser } from '../common/decorators';
import { isPlatformUser } from '../common/owner-scope';
import { fromPaise, toPaise } from '../common/utils';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { ConfirmPayoutDto } from './dto/settlements.dto';
import { memo, TAG } from './finance.types';
import { LedgerService } from './ledger.service';

export const payoutView = (p: SettlementPayout) => ({
  id: p.id, settlementId: p.settlementId, ownerId: p.ownerId, amount: toPaise(p.amount) / 100, currency: p.currency, status: p.status, method: p.method,
  reference: p.reference, bank: p.bankSnapshot, initiatedByUserId: p.initiatedByUserId, confirmedByUserId: p.confirmedByUserId, confirmedAt: p.confirmedAt,
  paidOn: p.paidOn, failedAt: p.failedAt, failureReason: p.failureReason, reversedAt: p.reversedAt, reversalReason: p.reversalReason, createdAt: p.createdAt,
});

/**
 * Paying a settlement.
 *   APPROVED ─initiate→ PAYOUT_PENDING ─confirm(bank reference)→ PAID ─reverse→ REVERSED
 *                              └──fail──→ APPROVED (a new payout can be initiated, or the settlement cancelled)
 * A settlement is PAID only through a CONFIRMED payout record that carries the bank's reference, and the ledger payout
 * (DR OWNER_PAYABLE / CR BANK) is posted in the same database transaction as that confirmation – never before it.
 * Ledger entries are linked to the settlement when it is created (unique link), so no entry can be settled twice, and a
 * reversed payout re-credits the owner through a new ledger entry that the next settlement picks up; finalised entries are never edited.
 */
@Injectable()
export class SettlementPayoutsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ConfigEngine,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  private assertPlatform(user: AuthUser) {
    if (!isPlatformUser(user)) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Settlement payouts are handled by platform finance.' });
  }

  private async locked<T>(settlementId: string, fn: (tx: Prisma.TransactionClient, s: OwnerSettlement) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "OwnerSettlement" WHERE id = ${settlementId}::uuid FOR UPDATE`;
      const s = await tx.ownerSettlement.findUnique({ where: { id: settlementId } });
      if (!s) throw new NotFoundException('Settlement not found');
      return fn(tx, s);
    }, { timeout: 30_000, maxWait: 20_000 });
  }

  private async loadPayout(id: string) {
    const p = await this.prisma.settlementPayout.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Payout not found');
    return p;
  }

  async list(user: AuthUser, settlementId: string) {
    const s = await this.prisma.ownerSettlement.findUnique({ where: { id: settlementId }, select: { ownerId: true } });
    if (!s || (user.ownerId && s.ownerId !== user.ownerId)) throw new NotFoundException('Settlement not found');
    const rows = await this.prisma.settlementPayout.findMany({ where: { settlementId }, orderBy: { createdAt: 'asc' } });
    return rows.map(payoutView);
  }

  /** Payout methods that configuration allows (for the payout form). */
  methods(): Promise<string[]> {
    return this.engine.get('settlement.payout_methods');
  }

  async initiate(user: AuthUser, settlementId: string, method: string) {
    this.assertPlatform(user);
    const settlement = await this.prisma.ownerSettlement.findUnique({ where: { id: settlementId }, select: { ownerId: true } });
    if (!settlement) throw new NotFoundException('Settlement not found');
    const ctx = { ownerId: settlement.ownerId };
    const [approvalRequired, minimum, methods] = await Promise.all([
      this.engine.get('settlement.approval_required', ctx),
      this.engine.get('settlement.minimum_payout', ctx),
      this.engine.get('settlement.payout_methods', ctx),
    ]);
    if (!methods.includes(method)) throw new BadRequestException({ code: 'INVALID_PAYOUT_METHOD', message: `Payout method must be one of: ${methods.join(', ')}.` });

    const payout = await this.locked(settlementId, async (tx, s) => {
      const payable = approvalRequired ? s.status === 'APPROVED' : ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(s.status);
      if (!payable) throw new ConflictException({ code: 'INVALID_STATE', message: `A ${s.status} settlement cannot be paid out.` });
      const net = toPaise(s.netPayable);
      if (net <= 0 || net < toPaise(minimum)) {
        throw new ConflictException({ code: 'BELOW_MINIMUM_PAYOUT', message: `Net payable ${fromPaise(net)} is below the minimum payout ${minimum}; it stays in the ledger and carries forward.` });
      }
      const bank = s.bankAccountId ? await tx.ownerBankAccount.findUnique({ where: { id: s.bankAccountId } }) : null;
      if (!bank || !bank.isActive || bank.verificationStatus !== 'VERIFIED') {
        throw new ConflictException({ code: 'NO_VERIFIED_BANK_ACCOUNT', message: 'The payout bank account is not verified.' });
      }
      const live = await tx.settlementPayout.count({ where: { settlementId, status: { in: ['INITIATED', 'CONFIRMED'] } } });
      if (live) throw new ConflictException({ code: 'PAYOUT_ALREADY_EXISTS', message: 'This settlement already has a payout in progress or completed.' });
      const created = await tx.settlementPayout.create({
        data: {
          settlementId, ownerId: s.ownerId, amount: fromPaise(net), currency: s.currency, method, initiatedByUserId: user.id,
          bankSnapshot: { bankAccountId: bank.id, accountHolderName: bank.accountHolderName, bankName: bank.bankName, accountLast4: bank.accountLast4, ifscOrSwift: bank.ifscOrSwift },
        },
      });
      await tx.ownerSettlement.update({
        where: { id: settlementId },
        data: { status: 'PAYOUT_PENDING', ...(s.status === 'APPROVED' ? {} : { approvedByUserId: user.id, approvedAt: new Date() }) },
      });
      return created;
    });
    await this.audit.log({ actor: user, action: 'SETTLEMENT_PAYOUT_INITIATED', entityType: 'SettlementPayout', entityId: payout.id, ownerId: payout.ownerId, after: { settlementId, amount: toPaise(payout.amount) / 100, method } });
    return payoutView(payout);
  }

  /** Records the bank's confirmation; this is the only way a settlement becomes PAID. */
  async confirm(user: AuthUser, payoutId: string, dto: ConfirmPayoutDto) {
    this.assertPlatform(user);
    const first = await this.loadPayout(payoutId);
    if (first.status === 'CONFIRMED') {
      if (first.reference === dto.reference) return payoutView(first); // replay of the same confirmation
      throw new ConflictException({ code: 'ALREADY_CONFIRMED', message: 'This payout was already confirmed with a different reference.' });
    }
    if (first.status !== 'INITIATED') throw new ConflictException({ code: 'INVALID_STATE', message: `A ${first.status} payout cannot be confirmed.` });
    // The person who initiated the payout is not the one who confirms that the money left the bank.
    await this.engine.assertIndependentApprover(first.initiatedByUserId, user.id, 'payout confirmation');

    const tz = await this.engine.get('platform.timezone', { ownerId: first.ownerId });
    const today = BusinessClock.ymd(new Date(), tz);
    if (dto.paidOn && dto.paidOn > today) throw new BadRequestException({ code: 'PAID_ON_IN_FUTURE', message: 'The payment date cannot be in the future.' });
    const paidOn = BusinessClock.dayStart(dto.paidOn ?? today, tz);

    let confirmed: SettlementPayout;
    try {
      confirmed = await this.locked(first.settlementId, async (tx, s) => {
        const p = await tx.settlementPayout.findUniqueOrThrow({ where: { id: payoutId } });
        if (p.status === 'CONFIRMED') return p;
        if (p.status !== 'INITIATED' || s.status !== 'PAYOUT_PENDING') throw new ConflictException({ code: 'INVALID_STATE', message: `A ${p.status} payout of a ${s.status} settlement cannot be confirmed.` });
        const net = toPaise(p.amount);
        const bank = p.bankSnapshot as { accountLast4: string; bankName: string };
        const text = `Settlement payout ${s.periodStart.toISOString().slice(0, 10)} – ${s.periodEnd.toISOString().slice(0, 10)}`;
        const res = await this.ledger.postWithin(tx, {
          kind: 'SETTLEMENT_PAYOUT',
          idempotencyKey: `settlement:${s.id}:payout:${p.id}`,
          description: text,
          currency: s.currency,
          ownerId: s.ownerId,
          settlementId: s.id,
          createdByUserId: user.id,
          lines: [
            { account: 'OWNER_PAYABLE', direction: 'DEBIT', amount: net, ownerId: s.ownerId, memo: memo(TAG.SETTLEMENT_PAYOUT, text) },
            { account: 'BANK', direction: 'CREDIT', amount: net, ownerId: s.ownerId, memo: memo(TAG.SETTLEMENT_PAYOUT, `${bank.bankName} ****${bank.accountLast4}`) },
          ],
          ledger: [{ ownerId: s.ownerId, entryType: TAG.SETTLEMENT_PAYOUT, description: text, amount: -net }],
          snapshot: { settlementId: s.id, payoutId: p.id, netPayable: fromPaise(net), reference: dto.reference, method: p.method, bank: p.bankSnapshot },
        });
        for (const row of res.ledger) await tx.settlementLedgerLink.create({ data: { settlementId: s.id, ledgerEntryId: row.id } });
        const updated = await tx.settlementPayout.update({
          where: { id: p.id },
          data: { status: 'CONFIRMED', reference: dto.reference, paidOn, confirmedAt: new Date(), confirmedByUserId: user.id, transactionId: res.transaction.id },
        });
        await tx.ownerSettlement.update({ where: { id: s.id }, data: { status: 'PAID', paidAt: paidOn, paymentReference: dto.reference } });
        return updated;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && String((e.meta as { target?: unknown })?.target ?? '').includes('reference')) {
        throw new ConflictException({ code: 'DUPLICATE_PAYMENT_REFERENCE', message: 'This bank reference is already recorded against another payout.' });
      }
      throw e;
    }
    await this.audit.log({ actor: user, action: 'SETTLEMENT_PAID', entityType: 'SettlementPayout', entityId: payoutId, ownerId: confirmed.ownerId, after: { settlementId: confirmed.settlementId, amount: toPaise(confirmed.amount) / 100, reference: dto.reference } });
    return payoutView(confirmed);
  }

  /** The bank rejected / never executed the transfer: nothing was posted, the settlement is payable again. */
  async fail(user: AuthUser, payoutId: string, reason: string) {
    this.assertPlatform(user);
    const first = await this.loadPayout(payoutId);
    const failed = await this.locked(first.settlementId, async (tx, s) => {
      const res = await tx.settlementPayout.updateMany({ where: { id: payoutId, status: 'INITIATED' }, data: { status: 'FAILED', failedAt: new Date(), failureReason: reason } });
      if (!res.count) throw new ConflictException({ code: 'INVALID_STATE', message: 'Only an initiated payout can be marked failed.' });
      if (s.status === 'PAYOUT_PENDING') await tx.ownerSettlement.update({ where: { id: s.id }, data: { status: 'APPROVED' } });
      return tx.settlementPayout.findUniqueOrThrow({ where: { id: payoutId } });
    });
    await this.audit.log({ actor: user, action: 'SETTLEMENT_PAYOUT_FAILED', entityType: 'SettlementPayout', entityId: payoutId, ownerId: failed.ownerId, after: { settlementId: failed.settlementId }, reason });
    return payoutView(failed);
  }

  /** The bank returned a paid payout. Posts the exact opposite ledger transaction and credits the owner's payable again. */
  async reverse(user: AuthUser, payoutId: string, reason: string) {
    this.assertPlatform(user);
    const first = await this.loadPayout(payoutId);
    const reversed = await this.locked(first.settlementId, async (tx, s) => {
      const p = await tx.settlementPayout.findUniqueOrThrow({ where: { id: payoutId } });
      if (p.status !== 'CONFIRMED' || !p.transactionId) throw new ConflictException({ code: 'INVALID_STATE', message: 'Only a confirmed payout can be reversed.' });
      const original = await tx.financialTransaction.findUniqueOrThrow({ where: { id: p.transactionId }, include: { lines: true } });
      const net = toPaise(p.amount);
      await this.ledger.postWithin(tx, {
        kind: 'REVERSAL',
        idempotencyKey: `reversal:${original.id}`,
        description: `Reversal of settlement payout: ${reason}`,
        currency: original.currency,
        ownerId: original.ownerId,
        settlementId: s.id,
        reversalOfId: original.id,
        createdByUserId: user.id,
        snapshot: { reason, reversalOf: original.id, originalKind: original.kind, payoutId: p.id },
        lines: original.lines.map((l) => ({ account: l.account, direction: l.direction === 'DEBIT' ? 'CREDIT' : 'DEBIT', amount: toPaise(l.amount), ownerId: l.ownerId, memo: l.memo ?? '' })),
        // A distinct entry type: the generic reversal would copy SETTLEMENT_PAYOUT, which settlement generation deliberately skips.
        ledger: [{ ownerId: s.ownerId, entryType: TAG.PAYOUT_REVERSAL, description: `Payout reversed (${p.reference}): ${reason}`, amount: net }],
      });
      await tx.settlementPayout.update({ where: { id: p.id }, data: { status: 'REVERSED', reversedAt: new Date(), reversalReason: reason, reversedByUserId: user.id } });
      await tx.ownerSettlement.update({ where: { id: s.id }, data: { status: 'REVERSED', notes: [s.notes, `Payout ${p.reference} reversed: ${reason}`].filter(Boolean).join(' | ') } });
      return tx.settlementPayout.findUniqueOrThrow({ where: { id: payoutId } });
    });
    await this.audit.log({ actor: user, action: 'SETTLEMENT_PAYOUT_REVERSED', entityType: 'SettlementPayout', entityId: payoutId, ownerId: reversed.ownerId, after: { settlementId: reversed.settlementId, reference: reversed.reference }, reason });
    return payoutView(reversed);
  }
}
