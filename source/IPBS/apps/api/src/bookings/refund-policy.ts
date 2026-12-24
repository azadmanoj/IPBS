import { Injectable } from '@nestjs/common';
import { ConfigEngine } from '../platform/config/config.engine';
import { ConfigContext } from '../platform/config/config.types';

/** Refund policy driven by `cancellation.refund_slabs` (highest matching hours threshold wins). */
@Injectable()
export class RefundPolicy {
  constructor(private readonly engine: ConfigEngine) {}

  async percentFor(departure: Date, ctx: ConfigContext, now = new Date()): Promise<number> {
    const slabs = await this.engine.get('cancellation.refund_slabs', ctx);
    const hours = (departure.getTime() - now.getTime()) / 3_600_000;
    const sorted = [...slabs].sort((a, b) => b.minHoursBeforeDeparture - a.minHoursBeforeDeparture);
    return sorted.find((s) => hours >= s.minHoursBeforeDeparture)?.refundPercent ?? 0;
  }

  /** Plain-language policy for tickets and notices, built from the same slabs that decide real refunds. */
  async describe(ctx: ConfigContext): Promise<string> {
    const [slabs, allowRequest] = await Promise.all([this.engine.get('cancellation.refund_slabs', ctx), this.engine.get('cancellation.allow_customer_request', ctx)]);
    if (!allowRequest) return 'Cancellations are handled by customer support; refunds follow the configured refund policy.';
    return `Cancellation refund – ${describeRefundSlabs(slabs).join('; ')}.`;
  }
}

/** One phrase per slab, highest threshold first (e.g. "24+ hours before departure: 90% refund"). */
export function describeRefundSlabs(slabs: Array<{ minHoursBeforeDeparture: number; refundPercent: number }>): string[] {
  const sorted = [...slabs].sort((a, b) => b.minHoursBeforeDeparture - a.minHoursBeforeDeparture);
  return sorted.map((s, i) => {
    const upper = i > 0 ? sorted[i - 1].minHoursBeforeDeparture : null;
    const pct = s.refundPercent === 0 ? 'no refund' : `${s.refundPercent}% refund`;
    if (upper === null) return `${s.minHoursBeforeDeparture}+ hours before departure: ${pct}`;
    if (s.minHoursBeforeDeparture === 0) return `less than ${upper} hours before departure: ${pct}`;
    return `${s.minHoursBeforeDeparture}–${upper} hours before departure: ${pct}`;
  });
}
