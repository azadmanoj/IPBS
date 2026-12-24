import { describe, expect, it } from 'vitest';
import { columnLabel, FINANCIAL_REPORTS, isMoneyColumn, reportQuery } from './financial-reports';
import { settlementActions } from './settlement-actions';

const platform = { manage: true, approve: true, payout: true };
const owner = { manage: false, approve: false, payout: false };

describe('settlementActions', () => {
  it('walks the payout workflow and offers nothing for finished settlements', () => {
    expect(settlementActions('DRAFT', platform)).toEqual(['submit', 'approve', 'cancel']);
    expect(settlementActions('PENDING_APPROVAL', platform)).toEqual(['approve', 'cancel']);
    expect(settlementActions('APPROVED', platform)).toEqual(['initiate', 'cancel']);
    expect(settlementActions('PAYOUT_PENDING', platform, 'INITIATED')).toEqual(['confirm', 'fail']);
    expect(settlementActions('PAID', platform, 'CONFIRMED')).toEqual(['reverse']);
    expect(settlementActions('REVERSED', platform)).toEqual([]);
    expect(settlementActions('CANCELLED', platform)).toEqual([]);
  });

  it('never offers payment actions without the payout ability, and owners get no actions at all', () => {
    for (const s of ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PAYOUT_PENDING', 'PAID']) expect(settlementActions(s, owner, 'INITIATED')).toEqual([]);
    expect(settlementActions('APPROVED', { manage: true, approve: true, payout: false })).toEqual(['cancel']);
    expect(settlementActions('PAYOUT_PENDING', { manage: true, approve: true, payout: false }, 'INITIATED')).toEqual([]);
  });

  it('only confirms or fails a payout that is actually awaiting the bank, and only reverses a confirmed one', () => {
    expect(settlementActions('PAYOUT_PENDING', platform, null)).toEqual([]);
    expect(settlementActions('PAID', platform, 'REVERSED')).toEqual([]);
  });
});

describe('financial report definitions', () => {
  const def = (id: string) => FINANCIAL_REPORTS.find((r) => r.id === id)!;
  const f = { from: '2026-12-01', to: '2026-12-31', ownerId: 'o1', routeId: 'r1', busId: 'b1', granularity: 'week' as const, groupBy: 'bus' as const };

  it('every report states how its figures are dated', () => {
    expect(new Set(FINANCIAL_REPORTS.map((r) => r.id)).size).toBe(FINANCIAL_REPORTS.length);
    for (const r of FINANCIAL_REPORTS) expect(r.basis.length).toBeGreaterThan(20);
  });

  it('sends only the filters a report understands', () => {
    expect(reportQuery(def('owner-payables'), f)).toEqual({ ownerId: 'o1' });
    expect(reportQuery(def('settlements'), f)).toEqual({ from: '2026-12-01', to: '2026-12-31', ownerId: 'o1' });
    expect(reportQuery(def('revenue-trends'), f, 'xlsx')).toEqual({ from: '2026-12-01', to: '2026-12-31', ownerId: 'o1', routeId: 'r1', busId: 'b1', granularity: 'week', format: 'xlsx' });
  });

  it('only offers a grouping the report supports', () => {
    expect(reportQuery(def('occupancy'), f).groupBy).toBe('bus');
    expect(reportQuery(def('occupancy'), { ...f, groupBy: 'owner' }).groupBy).toBeUndefined();
    expect(reportQuery(def('expenses-pnl'), { ...f, groupBy: 'route' }).groupBy).toBeUndefined();
  });

  it('labels and classifies columns', () => {
    expect(columnLabel('seatsBooked')).toBe('Seats booked');
    expect(columnLabel('profitOrLoss')).toBe('Profit / loss');
    expect(columnLabel('someNewField')).toBe('Some New Field');
    expect(isMoneyColumn('netPayable')).toBe(true);
    expect(isMoneyColumn('bookings')).toBe(false);
    expect(isMoneyColumn('refundCount')).toBe(false);
  });
});
