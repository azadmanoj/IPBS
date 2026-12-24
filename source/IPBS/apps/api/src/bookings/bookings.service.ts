import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { createHmac } from 'node:crypto';
import * as QRCode from 'qrcode';
import { BusinessClock } from '../common/business-clock';
import { Env } from '../config/env';
import { redactBookingDto, seesAllBookings } from '../common/pii';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess } from '../common/owner-scope';
import { generatePnr, toPaise } from '../common/utils';
import { NotificationsService } from '../notifications/notifications.service';
import { PaymentsService } from '../payments/payments.service';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { ConfigContext } from '../platform/config/config.types';
import { PrismaService } from '../prisma/prisma.service';
import { SeatsService } from '../seats/seats.service';
import { CreateBookingDto, QuoteDto } from './dto/bookings.dto';
import { PricingService } from './pricing.service';
import { RefundPolicy } from './refund-policy';

export const bookingInclude = {
  trip: { include: { route: { include: { sourceCity: true, destinationCity: true } }, bus: true } },
  boardingPoint: true,
  droppingPoint: true,
  passengers: { orderBy: { seatNumber: 'asc' } },
  payments: { orderBy: { createdAt: 'desc' } },
  refunds: { orderBy: { createdAt: 'desc' } },
  priceSnapshot: { select: { taxes: true } },
} satisfies Prisma.BookingInclude;

export type BookingFull = Prisma.BookingGetPayload<{ include: typeof bookingInclude }>;

/** Domain events other modules (finance, notifications, analytics) subscribe to – booking never imports them. */
export const BOOKING_EVENTS = {
  confirmed: 'booking.confirmed',
  cancelled: 'booking.cancelled',
} as const;

export interface BookingCancelledEvent {
  bookingId: string;
  refundId: string | null;
  refundPercent: number;
  cancelledByUserId: string | null;
  reason: string | null;
}

const ctxOf = (t: { ownerId: string; busId: string; routeId: string; id: string }): ConfigContext => ({
  ownerId: t.ownerId, busId: t.busId, routeId: t.routeId, tripId: t.id,
});

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly env: ConfigService<Env, true>,
    private readonly pricing: PricingService,
    private readonly seats: SeatsService,
    private readonly payments: PaymentsService,
    private readonly notifications: NotificationsService,
    private readonly engine: ConfigEngine,
    private readonly refundPolicy: RefundPolicy,
    private readonly events: EventEmitter2,
    private readonly audit: AuditService,
    private readonly clock: BusinessClock,
  ) {}

  // ───────────────────────── Quote ─────────────────────────

  async quote(dto: QuoteDto, userId?: string) {
    const q = await this.pricing.price({ tripId: dto.tripId, seatIds: dto.seatIds, couponCode: dto.couponCode, userId, boardingPointId: dto.boardingPointId, droppingPointId: dto.droppingPointId });
    return { ...q.fare, seatCount: q.seats.length, appliedRules: q.rulesApplied.map((r) => r.ruleName) };
  }

  // ───────────────────────── Create ─────────────────────────

  async create(user: AuthUser, dto: CreateBookingDto) {
    if (dto.idempotencyKey) {
      const existing = await this.prisma.booking.findUnique({
        where: { userId_idempotencyKey: { userId: user.id, idempotencyKey: dto.idempotencyKey } },
      });
      if (existing) return this.getDetail(existing.id, user);
    }

    const seatIds = dto.passengers.map((p) => p.seatId);
    if (new Set(seatIds).size !== seatIds.length) {
      throw new BadRequestException('Each passenger needs a different seat.');
    }

    const trip = await this.prisma.trip.findUnique({ where: { id: dto.tripId }, include: { owner: { select: { status: true } } } });
    if (!trip || !trip.isActive) throw new NotFoundException('Trip not found');
    const ctx = ctxOf(trip);
    await this.assertBookable(trip, ctx, 'ONLINE', seatIds.length, dto.passengers.map((p) => p.age));

    const [boarding, dropping] = await Promise.all([
      this.prisma.boardingPoint.findFirst({ where: { id: dto.boardingPointId, routeId: trip.routeId, isActive: true } }),
      this.prisma.droppingPoint.findFirst({ where: { id: dto.droppingPointId, routeId: trip.routeId, isActive: true } }),
    ]);
    if (!boarding || !dropping) throw new BadRequestException('Select valid boarding and dropping points for this trip.');

    const quote = await this.pricing.price({ tripId: trip.id, seatIds, couponCode: dto.couponCode, userId: user.id, boardingPointId: boarding.id, droppingPointId: dropping.id });
    // The customer confirms the price they were shown; if rules, coupons or taxes changed meanwhile they must see the new total first.
    if (dto.expectedTotal !== undefined && Math.abs(dto.expectedTotal - quote.fare.totalAmount) >= 0.005) {
      throw new ConflictException({
        code: 'PRICE_CHANGED', message: 'The fare for your selection has changed. Please review the new total before continuing.',
        details: { expectedTotal: dto.expectedTotal, currentTotal: quote.fare.totalAmount, fare: quote.fare },
      });
    }
    const priceBySeat = new Map(quote.seats.map((s) => [s.seatId, s]));
    const payWindow = await this.engine.get('seat_lock.payment_window_minutes', ctx);

    try {
      const booking = await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        const expiry = new Date(now.getTime() + payWindow * 60_000);

        // A retry from the payment page supersedes the user's own earlier pending booking on this trip.
        const stale = await tx.booking.findMany({ where: { userId: user.id, tripId: trip.id, status: 'PENDING' }, select: { id: true } });
        if (stale.length) {
          const staleIds = stale.map((s) => s.id);
          await tx.tripSeat.updateMany({ where: { bookingId: { in: staleIds }, status: 'LOCKED' }, data: { bookingId: null } });
          await tx.booking.updateMany({
            where: { id: { in: staleIds } },
            data: { status: 'CANCELLED', cancelledAt: now, cancellationReason: 'Superseded by a new booking attempt' },
          });
        }

        const tripSeats = await tx.tripSeat.findMany({ where: { id: { in: seatIds }, tripId: trip.id } });
        if (tripSeats.length !== seatIds.length) throw new BadRequestException('One or more seats do not belong to this trip.');

        // Conditional UPDATE: succeeds only for seats this user still holds and whose hold has not lapsed.
        const held = await tx.tripSeat.updateMany({
          where: { id: { in: seatIds }, tripId: trip.id, status: 'LOCKED', lockedByUserId: user.id, bookingId: null, lockExpiresAt: { gt: now } },
          data: { lockExpiresAt: expiry },
        });
        if (held.count !== seatIds.length) {
          throw new ConflictException({
            code: 'SEAT_LOCK_EXPIRED',
            message: 'Your seat hold has expired or the seats were taken. Please select your seats again.',
          });
        }

        await this.pricing.lockAndCheckCoupon(tx, quote.coupon, user.id);

        let pnr = generatePnr();
        while (await tx.booking.findUnique({ where: { pnr } })) pnr = generatePnr();

        const created = await tx.booking.create({
          data: {
            pnr,
            ownerId: trip.ownerId,
            source: 'ONLINE',
            currency: quote.fare.currency,
            userId: user.id,
            tripId: trip.id,
            boardingPointId: boarding.id,
            droppingPointId: dropping.id,
            status: 'PENDING',
            baseFare: quote.fare.baseFare,
            discount: quote.fare.discount,
            taxes: quote.fare.taxes,
            convenienceFee: quote.fare.convenienceFee,
            totalAmount: quote.fare.totalAmount,
            couponId: quote.coupon?.id,
            contactName: dto.contactName.trim(),
            contactPhone: dto.contactPhone,
            contactEmail: dto.contactEmail.toLowerCase(),
            lockExpiresAt: expiry,
            idempotencyKey: dto.idempotencyKey,
            passengers: {
              create: dto.passengers.map((p) => ({
                tripSeatId: p.seatId,
                seatNumber: priceBySeat.get(p.seatId)!.seatNumber,
                name: p.name.trim(),
                age: p.age,
                gender: p.gender,
                mobile: p.mobile,
                email: p.email.toLowerCase(),
                fare: priceBySeat.get(p.seatId)!.finalPrice,
              })),
            },
            priceSnapshot: {
              create: {
                currency: quote.snapshot.currency,
                baseFare: quote.snapshot.baseFare,
                seats: quote.snapshot.seats as unknown as Prisma.InputJsonValue,
                rulesApplied: quote.snapshot.rulesApplied as unknown as Prisma.InputJsonValue,
                discount: quote.snapshot.discount as unknown as Prisma.InputJsonValue,
                taxes: quote.snapshot.taxes as unknown as Prisma.InputJsonValue,
                fees: quote.snapshot.fees as unknown as Prisma.InputJsonValue,
                totalAmount: quote.fare.totalAmount,
                configSnapshot: quote.snapshot.configSnapshot as unknown as Prisma.InputJsonValue,
              },
            },
          },
        });
        await tx.tripSeat.updateMany({ where: { id: { in: seatIds } }, data: { bookingId: created.id } });
        return created;
      });
      return this.getDetail(booking.id, user);
    } catch (e) {
      // A concurrent retry with the same idempotency key lost the race – return the winner's booking.
      const raceLost =
        (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') ||
        (e instanceof ConflictException && (e.getResponse() as { code?: string }).code === 'SEAT_LOCK_EXPIRED');
      if (raceLost && dto.idempotencyKey) {
        const existing = await this.prisma.booking.findUnique({
          where: { userId_idempotencyKey: { userId: user.id, idempotencyKey: dto.idempotencyKey } },
        });
        if (existing) return this.getDetail(existing.id, user);
      }
      throw e;
    }
  }

  /** Configuration-driven eligibility checks shared by every booking channel. */
  async assertBookable(
    trip: { id: string; ownerId: string; busId: string; routeId: string; departureTime: Date; owner?: { status: string } },
    ctx: ConfigContext,
    source: 'ONLINE' | 'ADMIN' | 'OFFLINE' | 'WALK_IN' | 'AGENT',
    seatCount: number,
    ages: number[],
  ) {
    const cfg = await this.engine.getMany(
      ['booking.allowed_sources', 'booking.max_seats_per_booking', 'booking.min_departure_buffer_minutes', 'booking.advance_booking_days', 'route.booking_enabled', 'customer.passenger_age_min', 'customer.passenger_age_max'] as const,
      ctx,
    );
    if (trip.owner && trip.owner.status !== 'ACTIVE') throw new ConflictException({ code: 'OWNER_NOT_ACTIVE', message: 'This operator is not currently accepting bookings.' });
    if (!cfg['booking.allowed_sources'].includes(source)) throw new ForbiddenException({ code: 'SOURCE_DISABLED', message: `${source} bookings are disabled.` });
    if (!cfg['route.booking_enabled']) throw new ConflictException({ code: 'ROUTE_BOOKING_DISABLED', message: 'Bookings are currently closed for this route.' });
    if (seatCount > cfg['booking.max_seats_per_booking']) throw new BadRequestException(`You can book at most ${cfg['booking.max_seats_per_booking']} seats at a time.`);
    const bufferMs = cfg['booking.min_departure_buffer_minutes'] * 60_000;
    if (trip.departureTime.getTime() - bufferMs <= Date.now()) {
      throw new GoneException({ code: 'TRIP_DEPARTED', message: bufferMs ? 'Bookings for this trip are closed.' : 'This trip has already departed.' });
    }
    if (trip.departureTime.getTime() - Date.now() > cfg['booking.advance_booking_days'] * 86_400_000) {
      throw new BadRequestException({ code: 'TOO_FAR_AHEAD', message: `Bookings open ${cfg['booking.advance_booking_days']} days before departure.` });
    }
    const [min, max] = [cfg['customer.passenger_age_min'], cfg['customer.passenger_age_max']];
    if (ages.some((a) => a < min || a > max)) throw new BadRequestException({ code: 'INVALID_AGE', message: `Passenger age must be between ${min} and ${max}.` });
  }

  // ───────────────────────── Read ─────────────────────────

  private signPnr(pnr: string): string {
    return createHmac('sha256', this.env.get('JWT_ACCESS_SECRET', { infer: true })).update(pnr).digest('hex').slice(0, 16);
  }

  verifyUrl(pnr: string): string {
    return `${this.env.get('WEB_BASE_URL', { infer: true })}/verify?pnr=${pnr}&sig=${this.signPnr(pnr)}`;
  }

  async toDto(b: BookingFull, withQr = true) {
    const tz = await this.clock.tz({ ownerId: b.ownerId, busId: b.trip.busId, routeId: b.trip.routeId, tripId: b.tripId });
    const dep = b.trip.departureTime.getTime();
    const arr = b.trip.arrivalTime.getTime();
    const paid = b.payments.find((p) => p.status === 'SUCCESS' || p.status === 'REFUNDED');
    const latestPayment = paid ?? b.payments[0] ?? null;
    const refund = b.refunds[0] ?? null;
    const issued = ['CONFIRMED', 'COMPLETED', 'CANCELLATION_REQUESTED'].includes(b.status);
    const departed = b.trip.departureTime <= new Date();
    const ctx = ctxOf({ ownerId: b.ownerId, busId: b.trip.busId, routeId: b.trip.routeId, id: b.tripId });
    const allowRequest = await this.engine.get('cancellation.allow_customer_request', ctx);
    const cutoffHours = await this.engine.get('cancellation.cutoff_hours_before_departure', ctx);
    const withinCutoff = dep - Date.now() < cutoffHours * 3_600_000;
    return {
      id: b.id,
      pnr: b.pnr,
      status: b.status,
      source: b.source,
      currency: b.currency,
      createdAt: b.createdAt,
      confirmedAt: b.confirmedAt,
      cancelledAt: b.cancelledAt,
      cancellationReason: b.cancellationReason,
      lockExpiresAt: b.lockExpiresAt,
      trip: {
        id: b.trip.id,
        source: b.trip.route.sourceCity.name,
        destination: b.trip.route.destinationCity.name,
        journeyDate: BusinessClock.ymd(b.trip.departureTime, tz),
        departureTime: b.trip.departureTime,
        arrivalTime: b.trip.arrivalTime,
        bus: { name: b.trip.bus.name, registrationNumber: b.trip.bus.registrationNumber, busType: b.trip.bus.busType, isAc: b.trip.bus.isAc },
      },
      boardingPoint: {
        name: b.boardingPoint.name,
        address: b.boardingPoint.address,
        landmark: b.boardingPoint.landmark,
        time: new Date(dep + b.boardingPoint.offsetMinutes * 60_000),
      },
      droppingPoint: {
        name: b.droppingPoint.name,
        address: b.droppingPoint.address,
        landmark: b.droppingPoint.landmark,
        time: new Date(arr - b.droppingPoint.offsetMinutes * 60_000),
      },
      passengers: b.passengers.map((p) => ({
        id: p.id,
        name: p.name,
        age: p.age,
        gender: p.gender,
        mobile: p.mobile,
        email: p.email,
        seatNumber: p.seatNumber,
        fare: p.fare.toNumber(),
      })),
      contact: { name: b.contactName, phone: b.contactPhone, email: b.contactEmail },
      fare: {
        baseFare: b.baseFare.toNumber(),
        discount: b.discount.toNumber(),
        taxes: b.taxes.toNumber(),
        // Per-tax lines exactly as priced for this booking (null for bookings made before price snapshots existed).
        taxBreakdown: (b.priceSnapshot?.taxes as Array<{ code: string; name: string; percent: number; amount: number }> | null | undefined) ?? null,
        convenienceFee: b.convenienceFee.toNumber(),
        totalAmount: b.totalAmount.toNumber(),
      },
      amountPaid: b.amountPaid.toNumber(),
      payment: latestPayment
        ? {
            status: latestPayment.status,
            provider: latestPayment.provider,
            method: latestPayment.method,
            orderId: latestPayment.providerOrderId,
            paymentId: latestPayment.providerPaymentId,
            amount: latestPayment.amount.toNumber(),
            paidAt: latestPayment.paidAt,
          }
        : null,
      refund: refund ? { id: refund.id, amount: refund.amount.toNumber(), status: refund.status, processedAt: refund.processedAt, manual: latestPayment?.provider === 'offline' } : null,
      canRequestCancellation: b.status === 'CONFIRMED' && !departed && allowRequest && !withinCutoff,
      refundEstimatePercent: b.status === 'CONFIRMED' ? await this.refundPolicy.percentFor(b.trip.departureTime, ctx) : null,
      verifyUrl: issued ? this.verifyUrl(b.pnr) : null,
      qrCode: issued && withQr ? await QRCode.toDataURL(this.verifyUrl(b.pnr), { margin: 1, width: 260 }) : null,
    };
  }

  async load(id: string): Promise<BookingFull> {
    const b = await this.prisma.booking.findUnique({ where: { id }, include: bookingInclude });
    if (!b) throw new NotFoundException('Booking not found');
    return b;
  }

  /** Customers see their own bookings; staff need `bookings.view` and are confined to their owner. */
  async loadAuthorized(id: string, user: AuthUser): Promise<BookingFull> {
    const b = await this.load(id);
    if (b.userId === user.id) return b;
    if (!user.permissions.includes('bookings.view')) throw new NotFoundException('Booking not found');
    try {
      assertOwnerAccess(user, b.ownerId);
    } catch {
      throw new NotFoundException('Booking not found');
    }
    return b;
  }

  async getDetail(id: string, user: AuthUser) {
    const b = await this.loadAuthorized(id, user);
    const dto = await this.toDto(b);
    // The customer sees their own booking in full; staff see passenger details only with the passenger permission.
    if (b.userId === user.id) return dto;
    if (!seesAllBookings(user) && b.agentUserId !== user.id) throw new NotFoundException('Booking not found');
    return redactBookingDto(dto, user);
  }

  async listMine(userId: string, tab?: 'upcoming' | 'completed' | 'cancelled') {
    const now = new Date();
    const where: Prisma.BookingWhereInput =
      tab === 'cancelled'
        ? { status: { in: ['CANCELLED', 'EXPIRED', 'FAILED'] } }
        : tab === 'completed'
          ? { status: { in: ['CONFIRMED', 'COMPLETED'] }, trip: { arrivalTime: { lt: now } } }
          : tab === 'upcoming'
            ? {
                OR: [
                  { status: { in: ['CONFIRMED', 'CANCELLATION_REQUESTED'] }, trip: { arrivalTime: { gte: now } } },
                  { status: 'PENDING', lockExpiresAt: { gt: now } },
                ],
              }
            : {};
    const bookings = await this.prisma.booking.findMany({
      where: { userId, ...where },
      include: bookingInclude,
      orderBy: { trip: { departureTime: tab === 'upcoming' ? 'asc' : 'desc' } },
      take: 100,
    });
    return Promise.all(bookings.map((b) => this.toDto(b, false)));
  }

  /** Public ticket check used by the QR code. */
  async verifyTicket(pnr: string, sig: string) {
    const invalid = { valid: false as const };
    if (sig !== this.signPnr(pnr)) return invalid;
    const b = await this.prisma.booking.findUnique({ where: { pnr }, include: bookingInclude });
    if (!b) return invalid;
    const tz = await this.clock.tz({ ownerId: b.ownerId });
    return {
      valid: ['CONFIRMED', 'COMPLETED'].includes(b.status),
      pnr: b.pnr,
      status: b.status,
      route: `${b.trip.route.sourceCity.name} → ${b.trip.route.destinationCity.name}`,
      journeyDate: BusinessClock.ymd(b.trip.departureTime, tz),
      departureTime: b.trip.departureTime,
      bus: b.trip.bus.name,
      boardingPoint: b.boardingPoint.name,
      passengers: b.passengers.map((p) => ({ name: p.name, seatNumber: p.seatNumber })),
    };
  }

  // ───────────────────────── Cancellation ─────────────────────────

  /** Customer: release an unpaid hold instantly, or raise a cancellation request for a paid booking. */
  async cancelByCustomer(id: string, user: AuthUser, reason?: string) {
    const b = await this.load(id);
    if (b.userId !== user.id) throw new NotFoundException('Booking not found');

    if (b.status === 'PENDING') {
      await this.prisma.$transaction(async (tx) => {
        const res = await tx.booking.updateMany({
          where: { id, status: 'PENDING' },
          data: { status: 'CANCELLED', cancelledAt: new Date(), cancellationReason: reason ?? 'Cancelled before payment' },
        });
        if (res.count) await this.seats.releaseBookingSeats(tx, id);
      });
      return this.getDetail(id, user);
    }
    if (b.status === 'CANCELLATION_REQUESTED') return this.getDetail(id, user);
    if (b.status !== 'CONFIRMED') {
      throw new BadRequestException({ code: 'NOT_CANCELLABLE', message: 'This booking cannot be cancelled.' });
    }
    const ctx = ctxOf({ ownerId: b.ownerId, busId: b.trip.busId, routeId: b.trip.routeId, id: b.tripId });
    if (!(await this.engine.get('cancellation.allow_customer_request', ctx))) {
      throw new ForbiddenException({ code: 'CANCELLATION_DISABLED', message: 'Online cancellation is not available for this journey. Please contact support.' });
    }
    if (b.trip.departureTime <= new Date()) {
      throw new BadRequestException({ code: 'TRIP_DEPARTED', message: 'This journey has already started.' });
    }
    const cutoff = await this.engine.get('cancellation.cutoff_hours_before_departure', ctx);
    if (b.trip.departureTime.getTime() - Date.now() < cutoff * 3_600_000) {
      throw new BadRequestException({ code: 'CANCELLATION_CUTOFF', message: `Cancellation requests close ${cutoff} hours before departure.` });
    }
    await this.prisma.booking.updateMany({
      where: { id, status: 'CONFIRMED' },
      data: { status: 'CANCELLATION_REQUESTED', cancellationReason: reason ?? 'Requested by customer' },
    });
    await this.notifications.notify(user.id, 'Cancellation requested', `We received your cancellation request for ${b.pnr}. You will be notified once it is processed.`, { bookingId: id });
    await this.notifications.notify(null, 'Cancellation request', `Booking ${b.pnr} needs review.`, { bookingId: id });
    return this.getDetail(id, user);
  }

  /** Staff: cancel a booking, free the seats and refund (policy percentage unless overridden). */
  async cancelByAdmin(id: string, actor: AuthUser, reason?: string, refundPercentOverride?: number) {
    const b = await this.load(id);
    assertOwnerAccess(actor, b.ownerId);
    if (!['CONFIRMED', 'CANCELLATION_REQUESTED', 'PENDING'].includes(b.status)) {
      throw new BadRequestException({ code: 'NOT_CANCELLABLE', message: 'This booking cannot be cancelled.' });
    }
    const wasPaid = b.status !== 'PENDING';
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.booking.updateMany({
        where: { id, status: { in: ['CONFIRMED', 'CANCELLATION_REQUESTED', 'PENDING'] } },
        data: { status: 'CANCELLED', cancelledAt: new Date(), cancellationReason: reason ?? b.cancellationReason ?? 'Cancelled by operator' },
      });
      if (!res.count) throw new ConflictException('Booking was already updated.');
      await this.seats.releaseBookingSeats(tx, id);
    });
    let refundId: string | null = null;
    let percent = 0;
    if (wasPaid) {
      const ctx = ctxOf({ ownerId: b.ownerId, busId: b.trip.busId, routeId: b.trip.routeId, id: b.tripId });
      percent = refundPercentOverride ?? (await this.refundPolicy.percentFor(b.trip.departureTime, ctx));
      const feeRefundable = await this.engine.get('cancellation.convenience_fee_refundable', ctx);
      const refund = await this.payments.refundBooking(id, reason ?? 'Booking cancelled', percent, {
        excludeFee: !feeRefundable ? b.convenienceFee.toNumber() : 0,
        calculation: { percent, overridden: refundPercentOverride !== undefined, feeRefundable, policy: 'cancellation.refund_slabs' },
      });
      refundId = refund?.id ?? null;
    }
    await this.audit.log({ actor, action: 'BOOKING_CANCELLED', entityType: 'Booking', entityId: id, ownerId: b.ownerId, before: { status: b.status }, after: { status: 'CANCELLED', refundPercent: percent }, reason });
    this.events.emit(BOOKING_EVENTS.cancelled, { bookingId: id, refundId, refundPercent: percent, cancelledByUserId: actor.id, reason: reason ?? null } satisfies BookingCancelledEvent);
    await this.notifications.notify(b.userId, 'Booking cancelled', `Your booking ${b.pnr} has been cancelled.${wasPaid ? ' Any eligible refund has been initiated.' : ''}`, { bookingId: id });
    return this.toDto(await this.load(id), false);
  }

  // ───────────────────────── Maintenance (scheduler) ─────────────────────────

  /** Expire unpaid bookings whose hold lapsed and free their seats. */
  async expirePendingBookings(): Promise<number> {
    const stale = await this.prisma.booking.findMany({
      where: { status: 'PENDING', lockExpiresAt: { lt: new Date() } },
      select: { id: true },
      take: 500,
    });
    if (!stale.length) return 0;
    const ids = stale.map((s) => s.id);
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.booking.updateMany({ where: { id: { in: ids }, status: 'PENDING' }, data: { status: 'EXPIRED' } });
      await tx.tripSeat.updateMany({
        where: { bookingId: { in: ids }, status: 'LOCKED' },
        data: { status: 'AVAILABLE', lockExpiresAt: null, lockedByUserId: null, bookingId: null },
      });
      if (res.count) this.logger.log(`Expired ${res.count} unpaid booking(s)`);
    });
    return ids.length;
  }

  async completeFinishedBookings(): Promise<number> {
    const res = await this.prisma.booking.updateMany({
      where: { status: 'CONFIRMED', trip: { arrivalTime: { lt: new Date() } } },
      data: { status: 'COMPLETED' },
    });
    return res.count;
  }
}
