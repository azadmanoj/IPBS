import { Injectable, NotFoundException } from '@nestjs/common';
import { AuthUser } from '../common/decorators';
import { toPaise } from '../common/utils';
import { Sheet } from '../common/utils/xlsx';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { payoutView } from './settlement-payouts.service';
import { money, SETTLEMENT_BUCKETS, TAG } from './finance.types';

const bucketOf = (entryType: string): string => {
  for (const [bucket, types] of Object.entries(SETTLEMENT_BUCKETS)) if ((types as readonly string[]).includes(entryType)) return bucket;
  return 'adjustments';
};

/** Owner-facing statement of one settlement: what was settled, how the net payable was reached, and how it was paid. */
@Injectable()
export class SettlementStatementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ConfigEngine,
  ) {}

  async build(user: AuthUser, id: string) {
    const s = await this.prisma.ownerSettlement.findUnique({
      where: { id },
      include: {
        owner: { select: { id: true, code: true, displayName: true } },
        bankAccount: { select: { accountHolderName: true, bankName: true, accountLast4: true } },
        payouts: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!s || (user.ownerId && s.ownerId !== user.ownerId)) throw new NotFoundException('Settlement not found');
    const links = await this.prisma.settlementLedgerLink.findMany({
      where: { settlementId: id },
      include: { ledgerEntry: { include: { transaction: { select: { kind: true, booking: { select: { pnr: true } } } } } } },
      orderBy: { ledgerEntry: { createdAt: 'asc' } },
    });
    const tz = await this.engine.get('platform.timezone', { ownerId: s.ownerId });
    // The payout's own debit is not part of what was settled; the lines add up to the net payable.
    const lines = links
      .filter((l) => l.ledgerEntry.entryType !== TAG.SETTLEMENT_PAYOUT)
      .map((l) => ({
        date: l.ledgerEntry.occurredAt, type: l.ledgerEntry.entryType, bucket: bucketOf(l.ledgerEntry.entryType), description: l.ledgerEntry.description,
        pnr: l.ledgerEntry.transaction.booking?.pnr ?? null, amount: money(l.ledgerEntry.amount),
      }));
    const byType = new Map<string, { count: number; paise: number }>();
    for (const l of links.filter((x) => x.ledgerEntry.entryType !== TAG.SETTLEMENT_PAYOUT)) {
      const cur = byType.get(l.ledgerEntry.entryType) ?? { count: 0, paise: 0 };
      cur.count += 1;
      cur.paise += toPaise(l.ledgerEntry.amount);
      byType.set(l.ledgerEntry.entryType, cur);
    }
    return {
      settlement: {
        id: s.id, owner: s.owner, periodStart: s.periodStart, periodEnd: s.periodEnd, timezone: tz, currency: s.currency, frequency: s.frequency, status: s.status,
        approvedAt: s.approvedAt, paidAt: s.paidAt, paymentReference: s.paymentReference, generatedAt: s.createdAt,
      },
      breakdown: {
        grossCollections: money(s.grossCollections), commission: money(s.commission), taxes: money(s.taxes), refunds: money(s.refunds),
        expensesDeducted: money(s.expensesDeducted), adjustments: money(s.adjustments), netPayable: money(s.netPayable),
      },
      // Masked destination only – the account number is never part of a statement.
      bank: s.bankAccount,
      payouts: s.payouts.map(payoutView),
      totalsByType: [...byType.entries()].map(([entryType, v]) => ({ entryType, entries: v.count, amount: v.paise / 100 })),
      lines,
    };
  }

  /** Flat rows (CSV) plus a summary sheet (Excel). */
  exportSheets(st: Awaited<ReturnType<SettlementStatementService['build']>>): { rows: Array<Record<string, unknown>>; summary: Sheet } {
    const period = `${st.settlement.periodStart.toISOString().slice(0, 10)} to ${st.settlement.periodEnd.toISOString().slice(0, 10)}`;
    const rows = st.lines.map((l) => ({ Date: l.date, Type: l.type, Category: l.bucket, Booking: l.pnr ?? '', Description: l.description, Amount: l.amount, Currency: st.settlement.currency }));
    const b = st.breakdown;
    const summary: Sheet = {
      name: 'Summary',
      rows: [
        { Item: 'Owner', Value: `${st.settlement.owner.displayName} (${st.settlement.owner.code})` },
        { Item: 'Period', Value: period },
        { Item: 'Status', Value: st.settlement.status },
        { Item: 'Ticket collections', Value: b.grossCollections },
        { Item: 'Commission and platform fees', Value: -b.commission },
        { Item: 'Taxes on commission', Value: -b.taxes },
        { Item: 'Refunds', Value: -b.refunds },
        { Item: 'Expenses / income through the platform', Value: -b.expensesDeducted },
        { Item: 'Adjustments', Value: b.adjustments },
        { Item: 'Net payable', Value: b.netPayable },
        { Item: 'Currency', Value: st.settlement.currency },
        { Item: 'Payment reference', Value: st.settlement.paymentReference ?? '' },
      ],
    };
    return { rows, summary };
  }
}
