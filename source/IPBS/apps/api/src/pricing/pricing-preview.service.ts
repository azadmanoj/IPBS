import { BadRequestException, Injectable } from '@nestjs/common';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess } from '../common/owner-scope';
import { PricingService } from '../bookings/pricing.service';
import { PrismaService } from '../prisma/prisma.service';
import { PricingEngine } from './pricing-engine.service';
import { PreviewPricingDto } from './pricing.dto';

/** Dry-run of the real price calculation (rules, rounding, coupon, fee, taxes) so rules can be tested before activation. */
@Injectable()
export class PricingPreviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
    private readonly engine: PricingEngine,
  ) {}

  async preview(user: AuthUser, dto: PreviewPricingDto) {
    const trip = await this.prisma.trip.findUnique({ where: { id: dto.tripId }, select: { ownerId: true } });
    if (!trip) throw new BadRequestException('Trip not found.');
    assertOwnerAccess(user, trip.ownerId);

    const draftIds = dto.includeRuleIds ?? [];
    if (draftIds.length) {
      const drafts = await this.prisma.pricingRule.findMany({ where: { id: { in: draftIds } }, select: { id: true, ownerId: true } });
      if (drafts.length !== draftIds.length) throw new BadRequestException('One or more includeRuleIds do not exist.');
      drafts.forEach((d) => assertOwnerAccess(user, d.ownerId));
    }

    const run = () =>
      this.pricing.price({
        tripId: dto.tripId, seatIds: dto.seatIds, couponCode: dto.couponCode, boardingPointId: dto.boardingPointId, droppingPointId: dto.droppingPointId, at: dto.at,
      });
    const quote = await (draftIds.length ? this.engine.simulateWith(draftIds, run) : run());
    return {
      fare: quote.fare,
      seats: quote.seats,
      rulesApplied: quote.rulesApplied,
      coupon: quote.coupon ? { code: quote.coupon.code, discountType: quote.coupon.discountType, value: Number(quote.coupon.value.toString()) } : null,
      config: quote.snapshot.configSnapshot,
      simulatedRuleIds: draftIds,
      evaluatedAt: (dto.at ?? new Date()).toISOString(),
    };
  }
}
