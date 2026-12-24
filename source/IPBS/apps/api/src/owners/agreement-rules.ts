import { BadRequestException } from '@nestjs/common';
import { AgreementComponentType, CalculationBasis, PaymentFrequency, RefundTreatment } from '@prisma/client';
import { AgreementComponentDto, SettlementTermsDto } from './dto/agreements.dto';

const PERIODIC: PaymentFrequency[] = ['DAILY', 'WEEKLY', 'FORTNIGHTLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'];
const PER_BOOKING_BASES: CalculationBasis[] = ['TICKET_FARE', 'BOOKING_TOTAL', 'NET_OF_DISCOUNT'];

interface TypeRule {
  uses: 'rate' | 'amount' | 'either';
  bases: CalculationBasis[];
  frequencies: PaymentFrequency[];
  describe: string;
}

/**
 * What each component type may contain. The calculation basis is always chosen explicitly by whoever writes the
 * agreement; these rules only reject combinations that cannot be calculated.
 */
export const COMPONENT_RULES: Record<AgreementComponentType, TypeRule> = {
  PERCENTAGE_COMMISSION: { uses: 'rate', bases: PER_BOOKING_BASES, frequencies: ['PER_BOOKING'], describe: 'Percentage of each booking' },
  FIXED_PER_BOOKING: { uses: 'amount', bases: ['FIXED'], frequencies: ['PER_BOOKING'], describe: 'Fixed amount per successful booking' },
  FIXED_PER_TICKET: { uses: 'amount', bases: ['FIXED'], frequencies: ['PER_TICKET'], describe: 'Fixed amount per ticket (seat)' },
  MONTHLY_SUBSCRIPTION: { uses: 'amount', bases: ['FIXED'], frequencies: PERIODIC, describe: 'Recurring subscription fee' },
  REGISTRATION_FEE: { uses: 'amount', bases: ['FIXED'], frequencies: ['ONE_TIME'], describe: 'One-time registration / onboarding fee' },
  REVENUE_SHARE: { uses: 'rate', bases: [...PER_BOOKING_BASES, 'NET_REVENUE'], frequencies: ['PER_BOOKING'], describe: 'Share of booking revenue' },
  PROFIT_SHARE: { uses: 'rate', bases: ['PROFIT'], frequencies: PERIODIC, describe: 'Share of the owner\'s periodic profit (revenue less approved expenses)' },
  CUSTOM: { uses: 'either', bases: [...PER_BOOKING_BASES, 'NET_REVENUE', 'FIXED'], frequencies: ['PER_BOOKING', 'PER_TICKET'], describe: 'Custom negotiated per-booking / per-ticket term (must be described)' },
};

/** Plain-language meaning of every basis – returned by the API so nothing is left to interpretation. */
export const BASIS_DESCRIPTIONS: Record<CalculationBasis, string> = {
  TICKET_FARE: 'Sum of seat fares for the booking before any coupon discount; excludes taxes and the convenience fee.',
  BOOKING_TOTAL: 'Everything the customer pays: fare − discount + taxes + convenience fee.',
  NET_OF_DISCOUNT: 'Sum of seat fares minus the coupon discount; excludes taxes and the convenience fee.',
  NET_REVENUE: 'Ticket fare after discounts, before taxes and fees (for revenue-share agreements; same amount as NET_OF_DISCOUNT per booking).',
  PROFIT: 'The owner\'s profit for a settlement period: revenue less approved expenses (evaluated at settlement time).',
  FIXED: 'Not based on any booking amount – a fixed amount is used.',
};

export const REFUND_TREATMENT_DESCRIPTIONS: Record<RefundTreatment, string> = {
  REVERSE_FULL: 'On any refund the whole charge for that booking is given back to the owner.',
  REVERSE_PROPORTIONAL: 'The charge is given back in proportion to the refunded share of the booking.',
  RETAIN: 'The platform keeps the charge even when the booking is refunded.',
};

export interface NormalizedComponent {
  label: string;
  type: AgreementComponentType;
  basis: CalculationBasis;
  rate: number | null;
  amount: number | null;
  minAmount: number | null;
  maxAmount: number | null;
  taxCodes: string[];
  frequency: PaymentFrequency;
  refundTreatment: RefundTreatment;
  description: string | null;
  sortOrder: number;
}

const fail = (issues: string[]): never => {
  throw new BadRequestException({ code: 'INVALID_AGREEMENT_TERMS', message: `The agreement terms are not valid: ${issues.join(' ')}`, details: { issues } });
};

/** Validates and normalises components. `validTaxCodes` comes from the owner's `tax.rules` configuration. */
export function normalizeComponents(input: AgreementComponentDto[], validTaxCodes: string[]): NormalizedComponent[] {
  const issues: string[] = [];
  const out: NormalizedComponent[] = [];
  const labels = new Set<string>();

  input.forEach((c, i) => {
    const at = `Component ${i + 1} (${c.label}):`;
    const rule = COMPONENT_RULES[c.type];
    if (labels.has(c.label.toLowerCase())) issues.push(`${at} labels must be unique within an agreement version.`);
    labels.add(c.label.toLowerCase());

    const hasRate = c.rate !== undefined && c.rate !== null;
    const hasAmount = c.amount !== undefined && c.amount !== null;
    if (rule.uses === 'rate' && (!hasRate || hasAmount)) issues.push(`${at} ${c.type} needs a rate (percentage) and no fixed amount.`);
    if (rule.uses === 'amount' && (!hasAmount || hasRate)) issues.push(`${at} ${c.type} needs a fixed amount and no rate.`);
    if (rule.uses === 'either' && hasRate === hasAmount) issues.push(`${at} CUSTOM needs exactly one of rate or amount.`);
    if (!rule.bases.includes(c.basis)) issues.push(`${at} basis ${c.basis} is not valid for ${c.type}; use one of ${rule.bases.join(', ')}.`);
    if (hasRate && (c.basis === 'FIXED')) issues.push(`${at} a percentage rate needs a monetary basis, not FIXED.`);
    if (hasAmount && c.basis !== 'FIXED') issues.push(`${at} a fixed amount must use basis FIXED.`);
    if (!rule.frequencies.includes(c.frequency)) issues.push(`${at} frequency ${c.frequency} is not valid for ${c.type}; use one of ${rule.frequencies.join(', ')}.`);
    if (c.type === 'CUSTOM' && !c.description?.trim()) issues.push(`${at} a CUSTOM component must be described.`);
    if (c.type === 'CUSTOM' && hasRate && c.frequency !== 'PER_BOOKING') issues.push(`${at} a CUSTOM percentage applies per booking (frequency PER_BOOKING).`);
    if (c.minAmount != null && c.maxAmount != null && c.minAmount > c.maxAmount) issues.push(`${at} minAmount cannot exceed maxAmount.`);
    const codes = [...new Set((c.taxCodes ?? []).map((t) => t.trim()).filter(Boolean))];
    const unknown = codes.filter((t) => !validTaxCodes.includes(t));
    if (unknown.length) issues.push(`${at} unknown tax code(s) ${unknown.join(', ')}; configured codes: ${validTaxCodes.join(', ') || 'none'}.`);

    out.push({
      label: c.label, type: c.type, basis: c.basis, rate: hasRate ? c.rate! : null, amount: hasAmount ? c.amount! : null, minAmount: c.minAmount ?? null, maxAmount: c.maxAmount ?? null,
      taxCodes: codes, frequency: c.frequency, refundTreatment: c.refundTreatment, description: c.description?.trim() || null, sortOrder: i,
    });
  });

  // Percentages taken from the same basis cannot add up to more than 100 % of it.
  const byBasis = new Map<CalculationBasis, number>();
  for (const c of out) if (c.rate !== null && c.frequency === 'PER_BOOKING') byBasis.set(c.basis, (byBasis.get(c.basis) ?? 0) + c.rate);
  for (const [basis, total] of byBasis) if (total > 100) issues.push(`Percentage components on ${basis} add up to ${total}% (more than 100%).`);

  if (issues.length) fail(issues);
  return out;
}

export interface NormalizedSettlementTerms {
  frequency: string;
  holdDays: number;
  minimumPayout: number;
  paymentTermsDays: number;
  deductExpenses: boolean;
}

export const normalizeSettlementTerms = (t: SettlementTermsDto): NormalizedSettlementTerms => ({
  frequency: t.frequency, holdDays: t.holdDays, minimumPayout: t.minimumPayout, paymentTermsDays: t.paymentTermsDays, deductExpenses: t.deductExpenses === true,
});

/** Agreement type shown to users: the component type when there is one component, otherwise HYBRID. */
export const agreementTypeOf = (components: Array<{ type: string }>): string => (components.length === 1 ? components[0].type : 'HYBRID');

export function checkWindow(from: Date, to: Date | null): void {
  if (Number.isNaN(from.getTime()) || (to && Number.isNaN(to.getTime()))) fail(['effectiveFrom / effectiveTo are not valid dates.']);
  if (to && to <= from) fail(['effectiveTo must be after effectiveFrom.']);
}
