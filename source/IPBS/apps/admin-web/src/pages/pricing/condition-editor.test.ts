import { describe, expect, it } from 'vitest';
import { describeAction, describeCondition } from '@/lib/clients/pricing';
import { fromCondition, toCondition, type CondDraft } from './condition-editor';

const d = (o: Partial<CondDraft>): CondDraft => ({ field: 'DAY_OF_WEEK', operator: 'IN', a: '', b: '', list: [], ...o });

describe('pricing condition editor', () => {
  it('builds the API shape for each kind of condition', () => {
    expect(toCondition(d({ list: ['6', '0'] }))).toEqual({ ok: true, value: { field: 'DAY_OF_WEEK', operator: 'IN', value: [6, 0] } });
    expect(toCondition(d({ field: 'IS_HOLIDAY', operator: 'EQ', a: 'true' }))).toEqual({ ok: true, value: { field: 'IS_HOLIDAY', operator: 'EQ', value: true } });
    expect(toCondition(d({ field: 'DATE_RANGE', operator: 'BETWEEN', a: '2030-12-20', b: '2031-01-05' }))).toEqual({ ok: true, value: { field: 'DATE_RANGE', operator: 'BETWEEN', value: { from: '2030-12-20', to: '2031-01-05' } } });
    expect(toCondition(d({ field: 'ADVANCE_DAYS', operator: 'BETWEEN', a: '0', b: '3' }))).toEqual({ ok: true, value: { field: 'ADVANCE_DAYS', operator: 'BETWEEN', value: { min: 0, max: 3 } } });
    expect(toCondition(d({ field: 'DECK', operator: 'EQ', a: 'UPPER' }))).toEqual({ ok: true, value: { field: 'DECK', operator: 'EQ', value: 'UPPER' } });
    expect(toCondition(d({ field: 'SEAT_TYPE', operator: 'IN', list: ['SLEEPER_SINGLE'] }))).toEqual({ ok: true, value: { field: 'SEAT_TYPE', operator: 'IN', value: ['SLEEPER_SINGLE'] } });
  });

  it('refuses incomplete or inconsistent input with a message that names the field', () => {
    expect(toCondition(d({ list: [] }))).toMatchObject({ ok: false, error: expect.stringContaining('Day of week') });
    expect(toCondition(d({ field: 'DATE_RANGE', operator: 'BETWEEN', a: '2031-01-05', b: '2030-12-20' }))).toMatchObject({ ok: false });
    expect(toCondition(d({ field: 'ADVANCE_DAYS', operator: 'BETWEEN', a: '5', b: '2' }))).toMatchObject({ ok: false, error: expect.stringContaining('minimum') });
    expect(toCondition(d({ field: 'OCCUPANCY_PERCENT', operator: 'GTE', a: '' }))).toMatchObject({ ok: false });
  });

  it('round-trips a stored condition back into a draft', () => {
    const stored = { field: 'ADVANCE_DAYS' as const, operator: 'BETWEEN' as const, value: { min: 1, max: 7 } };
    expect(toCondition(fromCondition(stored))).toEqual({ ok: true, value: stored });
    const range = { field: 'DATE_RANGE' as const, operator: 'BETWEEN' as const, value: { from: '2030-01-01', to: '2030-01-31' } };
    expect(toCondition(fromCondition(range))).toEqual({ ok: true, value: range });
  });

  it('describes rules in plain language', () => {
    expect(describeCondition({ field: 'IS_WEEKEND', operator: 'EQ', value: true })).toBe('Weekend is true');
    expect(describeCondition({ field: 'ADVANCE_DAYS', operator: 'BETWEEN', value: { min: 0, max: 3 } })).toBe('Booking lead time (days) between 0 – 3');
    expect(describeAction({ type: 'ADD_PERCENT', value: 10, cap: 150, label: null })).toBe('+10% (max 150)');
    expect(describeAction({ type: 'SET_PRICE', value: 999, cap: null, label: null })).toBe('price = 999');
  });
});
