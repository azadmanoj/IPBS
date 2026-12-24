import { Injectable, Logger } from '@nestjs/common';
import { PaymentFrequency } from '@prisma/client';
import { BusinessClock } from '../common/business-clock';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { PostingService } from './posting.service';

const dayNumber = (ymd: string) => Math.floor(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) / 86_400_000);

/** ISO-8601 week label (YYYY-Www) of a calendar date. */
function isoWeek(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Billing-period label that makes a recurring charge idempotent; null = the frequency is not a time-based one. */
export function billingPeriod(frequency: PaymentFrequency, ymd: string): string | null {
  switch (frequency) {
    case 'DAILY': return ymd;
    case 'WEEKLY': return isoWeek(ymd);
    case 'FORTNIGHTLY': return `F${Math.floor(dayNumber(ymd) / 14)}`;
    case 'MONTHLY': return ymd.slice(0, 7);
    case 'QUARTERLY': return `${ymd.slice(0, 4)}-Q${Math.floor((+ymd.slice(5, 7) - 1) / 3) + 1}`;
    case 'YEARLY': return ymd.slice(0, 4);
    case 'ONE_TIME': return 'once';
    default: return null;
  }
}

/**
 * Bills recurring MONTHLY_SUBSCRIPTION components in advance – the first time the job sees the version in force during a
 * billing period (the full period, no proration), exactly once per agreement / fee label / period – and the one-time
 * REGISTRATION_FEE components of versions that are in force. Neither is ever treated as per-booking commission.
 */
@Injectable()
export class SubscriptionBilling {
  private readonly logger = new Logger(SubscriptionBilling.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PostingService,
    private readonly engine: ConfigEngine,
  ) {}

  async run(at = new Date()) {
    const tz = await this.engine.get('platform.timezone');
    const ymd = BusinessClock.ymd(at, tz);
    const versions = await this.prisma.agreementVersion.findMany({
      where: {
        status: 'ACTIVE',
        effectiveFrom: { lte: at },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
        components: { some: { type: 'MONTHLY_SUBSCRIPTION' } },
      },
      include: { components: true, agreement: true },
    });
    const out = { posted: 0, existing: 0, errors: 0, registrationFees: 0 };
    const withRegistration = await this.prisma.agreementVersion.findMany({
      where: { status: 'ACTIVE', effectiveFrom: { lte: at }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }], components: { some: { type: 'REGISTRATION_FEE' } } },
      include: { agreement: true },
    });
    for (const v of withRegistration) {
      try {
        out.registrationFees += (await this.posting.postRegistrationFees(v.agreementId, v.id, v.agreement.ownerId, at)).filter((r) => r.created).length;
      } catch (e) {
        out.errors += 1;
        this.logger.error(`Registration fee billing failed for version ${v.id}: ${(e as Error).message}`);
      }
    }
    for (const version of versions) {
      for (const component of version.components.filter((c) => c.type === 'MONTHLY_SUBSCRIPTION')) {
        const period = billingPeriod(component.frequency === 'PER_BOOKING' || component.frequency === 'PER_TICKET' ? 'MONTHLY' : component.frequency, ymd);
        if (!period) continue;
        const ownerId = version.agreement.ownerId;
        try {
          const r = await this.posting.postAgreementFee({ kind: 'SUBSCRIPTION_FEE', key: this.posting.feeKey('subscription', version.agreementId, component.label, period), ownerId, version, component, period });
          if (r?.created) out.posted += 1;
          else if (r) out.existing += 1;
        } catch (e) {
          out.errors += 1;
          this.logger.error(`Subscription billing failed for owner ${ownerId} component ${component.id}: ${(e as Error).message}`);
        }
      }
    }
    return out;
  }
}
