import { ConflictException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { AgreementComponentType } from '@prisma/client';
import { fromPaise, toPaise } from '../common/utils';
import { ConfigEngine } from '../platform/config/config.engine';
import { AgreementResolutionService, ResolvedAgreement } from './agreement-resolution.service';
import { CommissionCalculator, CommissionInput, CommissionLine, CommissionResult } from './commission.contract';

export const CALCULATOR_VERSION = 1;

/**
 * Component types charged on every booking. Everything else is billed on its own schedule and is never treated as
 * per-booking commission: subscriptions and registration fees by the billing job, profit share when its period closes.
 */
export const PER_BOOKING_TYPES: AgreementComponentType[] = ['PERCENTAGE_COMMISSION', 'REVENUE_SHARE', 'FIXED_PER_BOOKING', 'FIXED_PER_TICKET', 'CUSTOM'];

/** Exact half-up percentage of an integer amount: `percent` may have up to 4 decimals. */
export function percentOf(amountPaise: number, percent: number): number {
  const rate = BigInt(Math.round(percent * 10_000)); // percent × 10 000
  return Number((BigInt(amountPaise) * rate + 500_000n) / 1_000_000n);
}

/** Exact half-up share `part / whole` of an integer amount. */
export function shareOf(amountPaise: number, part: number, whole: number): number {
  if (whole <= 0) return part > 0 ? amountPaise : 0;
  return Number((BigInt(amountPaise) * BigInt(part) * 2n + BigInt(whole)) / (BigInt(whole) * 2n));
}

const notCalculable = (message: string, details?: Record<string, unknown>) => new UnprocessableEntityException({ code: 'COMMISSION_NOT_CALCULABLE', message, details });

/**
 * Commission for one booking, from the approved agreement that applies to its owner / route / bus / trip at the time the
 * booking was confirmed. It never defaults: no agreement → NO_ACTIVE_AGREEMENT, several equally specific agreements →
 * AGREEMENT_AMBIGUOUS, a component that cannot be evaluated → COMMISSION_NOT_CALCULABLE. An approved agreement whose rate
 * is explicitly 0 yields explicit zero lines.
 *
 * Rules (all amounts in integer paise, rounding HALF-UP to the paisa on every charge and every tax part):
 *  - PERCENTAGE_COMMISSION / REVENUE_SHARE: rate % of the basis chosen in the agreement
 *      TICKET_FARE = fares before discount · NET_OF_DISCOUNT / NET_REVENUE = fares − discount · BOOKING_TOTAL = what the customer paid.
 *  - FIXED_PER_BOOKING: the amount once; FIXED_PER_TICKET: amount × number of tickets.
 *  - CUSTOM: the same rules, as specified by its rate or amount, but only per booking / per ticket.
 *  - minimum / maximum clamp the charge of one component for one booking (after the ticket multiplication).
 *  - tax codes: each configured tax percent is applied to the component charge (exclusive – added on top, owed by the owner).
 *  - MONTHLY_SUBSCRIPTION, REGISTRATION_FEE, PROFIT_SHARE: excluded here (listed in the snapshot with the reason).
 */
@Injectable()
export class AgreementCommissionCalculator extends CommissionCalculator {
  constructor(
    private readonly resolver: AgreementResolutionService,
    private readonly engine: ConfigEngine,
  ) {
    super();
  }

  private validate(i: CommissionInput) {
    const nums: Array<[string, number]> = [['ticketFareTotal', i.ticketFareTotal], ['discountTotal', i.discountTotal], ['bookingTotal', i.bookingTotal], ['convenienceFee', i.convenienceFee]];
    for (const [name, v] of nums) if (!Number.isFinite(v) || v < 0) throw notCalculable(`The booking input "${name}" is missing or invalid.`, { input: name, value: v });
    if (!Number.isInteger(i.ticketCount) || i.ticketCount < 1) throw notCalculable('A booking needs at least one ticket to calculate commission.', { ticketCount: i.ticketCount });
    if (!i.ownerId || !i.tripId) throw notCalculable('ownerId and tripId are required to resolve the agreement.');
  }

  async calculate(input: CommissionInput): Promise<CommissionResult> {
    this.validate(input);
    const agreement: ResolvedAgreement = await this.resolver.resolveOrThrow({ ownerId: input.ownerId, tripId: input.tripId, at: input.at });
    if (agreement.currency !== input.currency) {
      throw new ConflictException({
        code: 'AGREEMENT_CURRENCY_MISMATCH',
        message: `The agreement is in ${agreement.currency} but the booking is in ${input.currency}; there is no automatic conversion.`,
        details: { agreementCurrency: agreement.currency, bookingCurrency: input.currency },
      });
    }
    const taxRules = await this.engine.get('tax.rules', { ownerId: input.ownerId, tripId: input.tripId });

    const fare = toPaise(input.ticketFareTotal);
    const discount = toPaise(input.discountTotal);
    const bases: Record<string, number> = { TICKET_FARE: fare, BOOKING_TOTAL: toPaise(input.bookingTotal), NET_OF_DISCOUNT: Math.max(0, fare - discount), NET_REVENUE: Math.max(0, fare - discount) };

    const lines: CommissionLine[] = [];
    const excluded: Array<{ componentId: string; label: string; type: string; reason: string }> = [];
    for (const c of agreement.components) {
      if (!PER_BOOKING_TYPES.includes(c.type as AgreementComponentType)) {
        const reason = c.type === 'PROFIT_SHARE' ? 'profit share is charged when its period closes and the period\'s expenses are known'
          : c.type === 'REGISTRATION_FEE' ? 'one-time fee billed when the agreement takes effect' : 'subscription fee billed per billing period';
        excluded.push({ componentId: c.id, label: c.label, type: c.type, reason });
        continue;
      }
      let base: number | null = null;
      let raw: number;
      if (c.rate !== null) {
        base = bases[c.basis] ?? null;
        if (base === null) throw notCalculable(`Component "${c.label}": basis ${c.basis} cannot be evaluated for a booking.`, { componentId: c.id, basis: c.basis });
        raw = percentOf(base, c.rate);
      } else if (c.amount !== null) {
        const unit = toPaise(c.amount);
        if (c.type === 'FIXED_PER_TICKET' || c.frequency === 'PER_TICKET') raw = unit * input.ticketCount;
        else if (c.type === 'FIXED_PER_BOOKING' || c.frequency === 'PER_BOOKING') raw = unit;
        else throw notCalculable(`Component "${c.label}": a ${c.frequency} fixed amount is not a per-booking charge.`, { componentId: c.id, frequency: c.frequency });
      } else {
        throw notCalculable(`Component "${c.label}" has neither a rate nor an amount.`, { componentId: c.id });
      }

      let amount = raw;
      let limitApplied: 'MIN' | 'MAX' | null = null;
      if (c.minAmount !== null && amount < toPaise(c.minAmount)) { amount = toPaise(c.minAmount); limitApplied = 'MIN'; }
      if (c.maxAmount !== null && amount > toPaise(c.maxAmount)) { amount = toPaise(c.maxAmount); limitApplied = 'MAX'; }

      const parts = c.taxCodes.map((code) => {
        const rule = taxRules.find((r) => r.code === code);
        if (!rule) throw notCalculable(`Component "${c.label}" refers to tax code ${code}, which is not configured.`, { componentId: c.id, taxCode: code });
        return { code, percent: rule.percent, amount: fromPaise(percentOf(amount, rule.percent)) };
      });
      lines.push({
        componentId: c.id, label: c.label, type: c.type, basis: c.basis, rateApplied: c.rate, amount: fromPaise(amount), taxAmount: fromPaise(parts.reduce((n, p) => n + toPaise(p.amount), 0)),
        refundTreatment: c.refundTreatment, baseAmount: base === null ? null : fromPaise(base), rawAmount: fromPaise(raw), limitApplied, taxParts: parts,
      });
    }

    const total = lines.reduce((n, l) => n + toPaise(l.amount), 0);
    const totalTax = lines.reduce((n, l) => n + toPaise(l.taxAmount), 0);
    return {
      agreementId: agreement.agreementId,
      agreementVersionId: agreement.versionId,
      lines,
      total: fromPaise(total),
      totalTax: fromPaise(totalTax),
      snapshot: {
        calculator: { version: CALCULATOR_VERSION, rounding: 'HALF_UP_TO_PAISA', tax: 'EXCLUSIVE_ON_TOP' },
        agreement: {
          id: agreement.agreementId, name: agreement.agreementName, version: agreement.version, versionId: agreement.versionId, matchedScope: agreement.matchedScope,
          scope: agreement.scope, effectiveFrom: agreement.effectiveFrom, effectiveTo: agreement.effectiveTo, currency: agreement.currency, resolvedAt: agreement.at,
        },
        inputs: { ...input, at: input.at.toISOString(), basesPaise: bases },
        settlementTerms: agreement.settlementTerms,
        excludedComponents: excluded,
        taxRulesUsed: taxRules.filter((r) => lines.some((l) => l.taxParts?.some((p) => p.code === r.code))),
      },
    };
  }

  /**
   * Share of a booking's charges to give back for a refund, per each component's refund treatment:
   * REVERSE_FULL – everything (not yet returned); REVERSE_PROPORTIONAL – refund ÷ booking total of the charge; RETAIN – nothing.
   * The caller (ledger posting) additionally caps the reversal at what has not been returned by earlier refunds.
   */
  reversalFor(result: CommissionResult, refundAmount: number, bookingTotal: number): CommissionResult {
    const refund = toPaise(refundAmount);
    const whole = toPaise(bookingTotal);
    const lines = result.lines.map((l) => {
      const share = (paise: number) => (l.refundTreatment === 'REVERSE_FULL' ? paise : l.refundTreatment === 'RETAIN' ? 0 : shareOf(paise, Math.min(refund, whole), whole));
      return { ...l, amount: fromPaise(share(toPaise(l.amount))), taxAmount: fromPaise(share(toPaise(l.taxAmount))), taxParts: undefined };
    });
    return {
      ...result,
      lines,
      total: fromPaise(lines.reduce((n, l) => n + toPaise(l.amount), 0)),
      totalTax: fromPaise(lines.reduce((n, l) => n + toPaise(l.taxAmount), 0)),
      snapshot: { reversal: { refundAmount, bookingTotal, rounding: 'HALF_UP_TO_PAISA' } },
    };
  }
}
