import { describe, expect, it } from 'vitest';
import type { AgreementMeta, AgreementVersion } from '@/lib/clients/agreements';
import { componentProblems, termsFromVersion, toTermsInput, type TermsFormValues } from './agreement-form';

const meta = {
  componentTypes: [
    { type: 'PERCENTAGE_COMMISSION', uses: 'rate', allowedBases: ['TICKET_FARE', 'BOOKING_TOTAL', 'NET_OF_DISCOUNT'], allowedFrequencies: ['PER_BOOKING'], description: '' },
    { type: 'FIXED_PER_TICKET', uses: 'amount', allowedBases: ['FIXED'], allowedFrequencies: ['PER_TICKET'], description: '' },
    { type: 'CUSTOM', uses: 'either', allowedBases: ['TICKET_FARE', 'FIXED'], allowedFrequencies: ['PER_BOOKING', 'PER_TICKET'], description: '' },
  ],
} as unknown as AgreementMeta;

const comp = (o: Partial<TermsFormValues['components'][number]> = {}): TermsFormValues['components'][number] => ({
  label: 'Commission', type: 'PERCENTAGE_COMMISSION', basis: 'TICKET_FARE', frequency: 'PER_BOOKING', rate: '10', amount: '', minAmount: '', maxAmount: '', taxCodes: [], refundTreatment: 'REVERSE_PROPORTIONAL', description: '', ...o,
});

describe('agreement form rules', () => {
  it('accepts a complete percentage component', () => {
    expect(componentProblems(comp(), meta)).toEqual([]);
  });

  it('accepts an explicit zero rate (a valid, approved agreement) but not a missing one', () => {
    expect(componentProblems(comp({ rate: '0' }), meta)).toEqual([]);
    expect(componentProblems(comp({ rate: '' }), meta)).not.toEqual([]);
  });

  it('refuses a rate on a fixed-amount type and both rate and amount on a percentage type', () => {
    expect(componentProblems(comp({ type: 'FIXED_PER_TICKET', basis: 'FIXED', frequency: 'PER_TICKET', rate: '5', amount: '' }), meta)).not.toEqual([]);
    expect(componentProblems(comp({ rate: '10', amount: '5' }), meta)).not.toEqual([]);
  });

  it('caps the rate at 100% and enforces min <= max', () => {
    expect(componentProblems(comp({ rate: '120' }), meta)).toContain('A rate cannot exceed 100%.');
    expect(componentProblems(comp({ minAmount: '50', maxAmount: '10' }), meta)).toContain('Minimum cannot exceed maximum.');
  });

  it('requires a description for a custom term and exactly one of rate / amount', () => {
    expect(componentProblems(comp({ type: 'CUSTOM', rate: '5', description: '' }), meta)).toContain('Describe the custom term.');
    expect(componentProblems(comp({ type: 'CUSTOM', rate: '5', amount: '4', description: 'x' }), meta)).not.toEqual([]);
    expect(componentProblems(comp({ type: 'CUSTOM', rate: '5', description: 'Negotiated' }), meta)).toEqual([]);
  });
});

describe('agreement form conversion', () => {
  const version = {
    effectiveFrom: '2027-01-01T00:00:00.000Z', effectiveTo: null, notes: null, settlementTerms: { frequency: 'WEEKLY', holdDays: 2, minimumPayout: 0, paymentTermsDays: 7, deductExpenses: false },
    components: [{ label: 'Commission', type: 'PERCENTAGE_COMMISSION', basis: 'TICKET_FARE', rate: 12.5, amount: null, minAmount: null, maxAmount: 90, taxCodes: ['GST'], frequency: 'PER_BOOKING', refundTreatment: 'REVERSE_PROPORTIONAL', description: null }],
  } as unknown as AgreementVersion;

  it('starts a brand-new agreement with no business values filled in', () => {
    const blank = termsFromVersion(null);
    expect(blank.settlementFrequency).toBe('');
    expect(blank.holdDays).toBe('');
    expect(blank.components).toEqual([]);
  });

  it('round-trips an existing version without inventing or losing values', () => {
    const form = { ...termsFromVersion(version), reason: 'Renewal' };
    expect(form.components[0]).toMatchObject({ rate: '12.5', maxAmount: '90', amount: '', minAmount: '' });
    const body = toTermsInput(form);
    expect(body.effectiveFrom).toBe('2027-01-01');
    expect(body.effectiveTo).toBeUndefined();
    expect(body.settlementTerms).toEqual({ frequency: 'WEEKLY', holdDays: 2, minimumPayout: 0, paymentTermsDays: 7, deductExpenses: false });
    expect(body.components[0]).toMatchObject({ rate: 12.5, maxAmount: 90, taxCodes: ['GST'], amount: undefined, minAmount: undefined });
  });

  it('keeps an explicit 0% rate as the number 0, not as "missing"', () => {
    const form = { ...termsFromVersion(version), reason: 'Zero', components: [comp({ rate: '0' })] };
    expect(toTermsInput(form).components[0].rate).toBe(0);
  });
});
