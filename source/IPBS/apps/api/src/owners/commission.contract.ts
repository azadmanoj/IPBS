/**
 * Contract between the Owners/Agreements domain (implements it) and the Finance domain (consumes it).
 * Amounts are in major currency units (e.g. rupees) with 2 decimals; all calculations use integer minor units internally.
 */
export interface CommissionInput {
  bookingId: string;
  ownerId: string;
  tripId: string;
  /** Instant the commission is evaluated at (booking confirmation time) – selects the effective agreement version. */
  at: Date;
  currency: string;
  ticketCount: number;
  /** Sum of seat fares after pricing rules, before coupon discount. */
  ticketFareTotal: number;
  discountTotal: number;
  /** Customer-paid total (fare − discount + taxes + convenience fee). */
  bookingTotal: number;
  /** Convenience/platform fee charged to the customer. */
  convenienceFee: number;
}

export interface CommissionLine {
  componentId: string;
  label: string;
  type: string;
  basis: string;
  rateApplied: number | null;
  /** Amount the owner owes the platform for this component (≥ 0). */
  amount: number;
  /** Tax charged on the component, per `taxCodes`/`tax.rules` (0 when none). Exclusive: added on top of `amount`. */
  taxAmount: number;
  refundTreatment: 'REVERSE_FULL' | 'REVERSE_PROPORTIONAL' | 'RETAIN';
  /** Amount the rate/amount was applied to (booking amount for percentage models, null for fixed amounts). */
  baseAmount?: number | null;
  /** Result before the agreement's minimum / maximum was applied. */
  rawAmount?: number;
  /** Which limit changed the result, if any. */
  limitApplied?: 'MIN' | 'MAX' | null;
  taxParts?: Array<{ code: string; percent: number; amount: number }>;
}

export interface CommissionResult {
  agreementId: string;
  agreementVersionId: string;
  lines: CommissionLine[];
  /** Sum of line amounts (before tax on commission). */
  total: number;
  totalTax: number;
  /** Full explanation of the inputs and agreement terms used – stored on the financial transaction. */
  snapshot: Record<string, unknown>;
}

/** DI token + contract. Owners module provides the implementation. */
export abstract class CommissionCalculator {
  /** Returns the commission for a confirmed booking, or throws `NoActiveAgreement` (409) when none applies. */
  abstract calculate(input: CommissionInput): Promise<CommissionResult>;

  /** Share of a previously calculated commission to give back on a refund, per each component's refundTreatment. */
  abstract reversalFor(result: CommissionResult, refundAmount: number, bookingTotal: number): CommissionResult;
}
