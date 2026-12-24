import { BadRequestException, Injectable } from '@nestjs/common';
import { Coupon, Prisma } from '@prisma/client';
import { fromPaise, toPaise } from '../common/utils';
import { BusinessClock } from '../common/business-clock';
import { PricingEngine } from '../pricing/pricing-engine.service';
import { PricedSeat, PricingEngineResult } from '../pricing/pricing.types';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';

export interface FareBreakdown {
  baseFare: number;
  discount: number;
  taxes: number;
  convenienceFee: number;
  totalAmount: number;
  couponCode: string | null;
  currency: string;
  taxBreakdown: Array<{ code: string; name: string; percent: number; amount: number }>;
}

export interface PriceQuote {
  fare: FareBreakdown;
  ownerId: string;
  seats: PricedSeat[];
  rulesApplied: PricingEngineResult['rulesApplied'];
  coupon: Coupon | null;
  /** Everything needed to reproduce this price later (stored against the booking). */
  snapshot: {
    currency: string;
    baseFare: number;
    seats: PricedSeat[];
    rulesApplied: PricingEngineResult['rulesApplied'];
    discount: { couponCode: string | null; amount: number; fundedBy: string | null };
    taxes: FareBreakdown['taxBreakdown'];
    fees: { convenienceFee: number; rule: unknown };
    configSnapshot: Record<string, unknown>;
  };
}

export interface PriceRequest {
  tripId: string;
  seatIds: string[];
  couponCode?: string;
  boardingPointId?: string | null;
  droppingPointId?: string | null;
  at?: Date;
  /** Customer the price is for (enables the per-customer coupon limit). */
  userId?: string;
  /** Total the customer was shown; when given and different, the booking is refused with PRICE_CHANGED instead of silently charging more. */
  expectedTotal?: number;
}

const roundTo = (paise: number, stepPaise: number) => (stepPaise <= 1 ? Math.round(paise) : Math.round(paise / stepPaise) * stepPaise);

/** All fare maths happens here, on the server, in integer paise, driven by configuration and pricing rules. */
@Injectable()
export class PricingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ConfigEngine,
    private readonly rules: PricingEngine,
    private readonly clock: BusinessClock,
  ) {}

  /**
   * Redemptions that currently count against a coupon's limits: confirmed / completed bookings, cancellation requests and payments
   * still being made. Cancelled, expired and failed bookings free the use again.
   */
  private liveRedemptions(tx: Prisma.TransactionClient | PrismaService, couponId: string, userId?: string) {
    return tx.booking.count({
      where: {
        couponId, ...(userId ? { userId } : {}),
        OR: [{ status: { in: ['CONFIRMED', 'COMPLETED', 'CANCELLATION_REQUESTED'] } }, { status: 'PENDING', lockExpiresAt: { gt: new Date() } }],
      },
    });
  }

  private async assertWithinLimits(tx: Prisma.TransactionClient | PrismaService, coupon: Coupon, userId?: string) {
    const invalid = (message: string) => new BadRequestException({ code: 'INVALID_COUPON', message });
    if (coupon.usageLimit !== null && (await this.liveRedemptions(tx, coupon.id)) >= coupon.usageLimit) throw invalid('This coupon has been fully redeemed.');
    if (coupon.perUserLimit !== null && userId && (await this.liveRedemptions(tx, coupon.id, userId)) >= coupon.perUserLimit) {
      throw invalid(coupon.perUserLimit === 1 ? 'You have already used this coupon.' : `You have already used this coupon ${coupon.perUserLimit} times.`);
    }
  }

  /** Inside the booking transaction: serialises redeemers of one coupon, then re-checks its limits so concurrent bookings cannot exceed them. */
  async lockAndCheckCoupon(tx: Prisma.TransactionClient, coupon: Coupon | null, userId?: string): Promise<void> {
    if (!coupon || (coupon.usageLimit === null && coupon.perUserLimit === null)) return;
    await tx.$queryRaw`SELECT id FROM "Coupon" WHERE id = ${coupon.id}::uuid FOR UPDATE`;
    await this.assertWithinLimits(tx, coupon, userId);
  }

  async resolveCoupon(code: string | undefined, basePaise: number, ownerId: string, opts: { routeId?: string; userId?: string } = {}): Promise<Coupon | null> {
    if (!code?.trim()) return null;
    const coupon = await this.prisma.coupon.findUnique({ where: { code: code.trim().toUpperCase() } });
    const now = new Date();
    const invalid = (message: string) => new BadRequestException({ code: 'INVALID_COUPON', message });
    if (!coupon || !coupon.isActive) throw invalid('This coupon code is not valid.');
    if (coupon.ownerId && coupon.ownerId !== ownerId) throw invalid('This coupon is not valid for this operator.');
    if (coupon.routeId && opts.routeId && coupon.routeId !== opts.routeId) throw invalid('This coupon is not valid for this route.');
    if (coupon.validFrom && coupon.validFrom > now) throw invalid('This coupon is not active yet.');
    if (coupon.validTo && coupon.validTo < now) throw invalid('This coupon has expired.');
    await this.assertWithinLimits(this.prisma, coupon, opts.userId);
    if (coupon.minAmount && basePaise < toPaise(coupon.minAmount)) {
      const [currency, locale] = await Promise.all([this.engine.get('financial.currency', { ownerId }), this.engine.get('platform.locale', { ownerId })]);
      const minimum = new Intl.NumberFormat(locale, { style: 'currency', currency }).format(Number(coupon.minAmount));
      throw invalid(`This coupon needs a minimum fare of ${minimum}.`);
    }
    return coupon;
  }

  async price(req: PriceRequest): Promise<PriceQuote> {
    const at = req.at ?? new Date();
    const trip = await this.prisma.trip.findUnique({ where: { id: req.tripId }, include: { bus: true } });
    if (!trip) throw new BadRequestException('Trip not found.');
    const tripSeats = await this.prisma.tripSeat.findMany({ where: { id: { in: req.seatIds }, tripId: trip.id }, include: { busSeat: true } });
    if (tripSeats.length !== new Set(req.seatIds).size) throw new BadRequestException('One or more seats do not belong to this trip.');

    const ctx = { ownerId: trip.ownerId, busId: trip.busId, routeId: trip.routeId, tripId: trip.id };
    const cfg = await this.engine.getMany(
      ['financial.currency', 'tax.rules', 'pricing.convenience_fee', 'pricing.fare_rounding_step', 'pricing.max_discount_percent', 'pricing.min_fare', 'platform.timezone'] as const,
      ctx,
    );
    const step = Math.round(cfg['pricing.fare_rounding_step'] * 100);

    const [sellable, taken] = await Promise.all([
      this.prisma.tripSeat.count({ where: { tripId: trip.id, status: { not: 'BLOCKED' } } }),
      this.prisma.tripSeat.count({ where: { tripId: trip.id, OR: [{ status: 'BOOKED' }, { status: 'LOCKED', lockExpiresAt: { gt: at } }] } }),
    ]);

    // 1. Seat prices after pricing rules.
    const evaluated = await this.rules.evaluate({
      trip: { id: trip.id, ownerId: trip.ownerId, busId: trip.busId, routeId: trip.routeId, departureTime: trip.departureTime, busType: trip.bus.busType, isAc: trip.bus.isAc },
      seats: req.seatIds.map((id) => {
        const s = tripSeats.find((t) => t.id === id)!;
        return { seatId: s.id, seatNumber: s.seatNumber, seatType: s.busSeat.seatType, deck: s.busSeat.deck, category: s.busSeat.category, basePrice: s.price.toNumber() };
      }),
      boardingPointId: req.boardingPointId, droppingPointId: req.droppingPointId,
      at, occupancyPercent: sellable ? (taken / sellable) * 100 : 0, timezone: cfg['platform.timezone'],
    });
    const minFare = toPaise(cfg['pricing.min_fare']);
    const seats = evaluated.seats.map((s) => ({ ...s, finalPrice: fromPaise(Math.max(minFare, roundTo(toPaise(s.finalPrice), step))) }));
    const subtotal = seats.reduce((n, s) => n + toPaise(s.finalPrice), 0);

    // 2. Coupon discount (capped by configuration).
    const coupon = await this.resolveCoupon(req.couponCode, subtotal, trip.ownerId, { routeId: trip.routeId, userId: req.userId });
    let discount = 0;
    if (coupon) {
      discount = coupon.discountType === 'PERCENT' ? Math.floor((subtotal * Number(coupon.value.toString())) / 100) : toPaise(coupon.value);
      if (coupon.maxDiscount) discount = Math.min(discount, toPaise(coupon.maxDiscount));
      discount = Math.min(discount, subtotal, Math.floor((subtotal * cfg['pricing.max_discount_percent']) / 100));
    }
    const taxableFare = subtotal - discount;

    // 3. Convenience fee.
    const feeRule = cfg['pricing.convenience_fee'];
    const fee =
      feeRule.mode === 'NONE' ? 0
      : feeRule.mode === 'FIXED' ? toPaise(feeRule.value) * (feeRule.perSeat ? seats.length : 1)
      : Math.round((taxableFare * feeRule.value) / 100);

    // 4. Taxes.
    const taxBreakdown = cfg['tax.rules'].map((t) => {
      const base = t.appliesTo === 'FARE' ? taxableFare : t.appliesTo === 'FEE' ? fee : taxableFare + fee;
      return { code: t.code, name: t.name, percent: t.percent, amount: roundTo((base * t.percent) / 100, step) };
    });
    const taxes = taxBreakdown.reduce((n, t) => n + t.amount, 0);
    const total = taxableFare + fee + taxes;
    const currency = cfg['financial.currency'];

    const fare: FareBreakdown = {
      baseFare: fromPaise(subtotal), discount: fromPaise(discount), taxes: fromPaise(taxes), convenienceFee: fromPaise(fee),
      totalAmount: fromPaise(total), couponCode: coupon?.code ?? null, currency,
      taxBreakdown: taxBreakdown.map((t) => ({ ...t, amount: fromPaise(t.amount) })),
    };
    return {
      fare, ownerId: trip.ownerId, seats, rulesApplied: evaluated.rulesApplied, coupon,
      snapshot: {
        currency, baseFare: fare.baseFare, seats, rulesApplied: evaluated.rulesApplied,
        discount: { couponCode: coupon?.code ?? null, amount: fare.discount, fundedBy: coupon?.fundedBy ?? null },
        taxes: fare.taxBreakdown, fees: { convenienceFee: fare.convenienceFee, rule: feeRule },
        configSnapshot: { ...cfg, evaluatedAt: at.toISOString() },
      },
    };
  }
}
