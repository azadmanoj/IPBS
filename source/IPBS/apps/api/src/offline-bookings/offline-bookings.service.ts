import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PaymentKind, PaymentMethod, Prisma } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import { BOOKING_EVENTS, BookingsService } from '../bookings/bookings.service';
import { PricingService } from '../bookings/pricing.service';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess } from '../common/owner-scope';
import { generatePnr, toPaise } from '../common/utils';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { ConfigContext } from '../platform/config/config.types';
import { PrismaService } from '../prisma/prisma.service';
import { balanceDue, ctxOf, decimalOf, paymentDto } from './booking-view';
import { CreateOfflineBookingDto, OfflineSource, RecordBalancePaymentDto } from './dto/offline-bookings.dto';

export const PAYMENT_EVENTS = { recorded: 'payment.recorded' } as const;

class SeatsTakenError extends Error {}

/**
 * Staff-assisted sales channels (ADMIN / OFFLINE / WALK_IN / AGENT) and offline payment collection.
 *
 * Customer identity: a Booking needs a User. If the contact's email/phone matches an active CUSTOMER account the booking
 * is attached to it (the customer sees it in "My bookings"); otherwise it is attached to a per-owner placeholder
 * customer `walkin+<ownerCode>@ipbs.local` (role CUSTOMER, isActive=false so it can never log in). The real
 * contact details always live on the booking itself (contactName/Phone/Email).
 */
@Injectable()
export class OfflineBookingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bookings: BookingsService,
    private readonly pricing: PricingService,
    private readonly engine: ConfigEngine,
    private readonly audit: AuditService,
    private readonly events: EventEmitter2,
  ) {}

  // ───────────────────────── Views ─────────────────────────

  async view(bookingId: string) {
    const b = await this.bookings.load(bookingId);
    return {
      ...(await this.bookings.toDto(b)),
      balanceDue: balanceDue(b),
      payments: b.payments.map(paymentDto),
      agentUserId: b.agentUserId,
    };
  }

  async listPayments(bookingId: string, actor: AuthUser) {
    const b = await this.bookings.load(bookingId);
    assertOwnerAccess(actor, b.ownerId);
    return {
      bookingId,
      totalAmount: b.totalAmount.toNumber(),
      amountPaid: b.amountPaid.toNumber(),
      balanceDue: balanceDue(b),
      payments: b.payments.map(paymentDto),
    };
  }

  // ───────────────────────── Helpers ─────────────────────────

  private async assertMethodEnabled(method: PaymentMethod, ctx: ConfigContext) {
    const enabled = await this.engine.get('payment.enabled_methods', ctx);
    if (!enabled.includes(method)) {
      throw new UnprocessableEntityException({ code: 'PAYMENT_METHOD_DISABLED', message: `${method} payments are not enabled.` });
    }
  }

  private async resolveCustomerId(owner: { code: string }, contact: { phone: string; email?: string }): Promise<string> {
    const customerRole = { name: 'CUSTOMER' };
    const email = contact.email?.toLowerCase();
    const byEmail = email ? await this.prisma.user.findFirst({ where: { email, isActive: true, role: customerRole }, select: { id: true } }) : null;
    if (byEmail) return byEmail.id;
    const byPhone = await this.prisma.user.findFirst({ where: { phone: contact.phone, isActive: true, role: customerRole }, select: { id: true } });
    if (byPhone) return byPhone.id;

    const walkInEmail = `walkin+${owner.code.toLowerCase().replace(/[^a-z0-9._-]/g, '-')}@ipbs.local`;
    const existing = await this.prisma.user.findUnique({ where: { email: walkInEmail }, select: { id: true } });
    if (existing) return existing.id;
    const role = await this.prisma.role.findUniqueOrThrow({ where: { name: 'CUSTOMER' } });
    try {
      const created = await this.prisma.user.create({
        data: {
          name: 'Walk-in customer',
          email: walkInEmail,
          // Not a bcrypt hash and the account is inactive: login is impossible.
          passwordHash: `!${randomBytes(24).toString('hex')}`,
          roleId: role.id,
          isActive: false,
        },
      });
      return created.id;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        return (await this.prisma.user.findUniqueOrThrow({ where: { email: walkInEmail }, select: { id: true } })).id;
      }
      throw e;
    }
  }

  /** The booking's agent: the acting staff member unless an AGENT booking names another active staff user of the same owner. */
  private async resolveAgent(actor: AuthUser, source: OfflineSource, requested: string | undefined, ownerId: string) {
    if (!requested || requested === actor.id) return actor.id;
    if (source !== 'AGENT') throw new BadRequestException({ code: 'AGENT_NOT_ALLOWED', message: 'agentUserId can only be set for AGENT bookings.' });
    const agent = await this.prisma.user.findUnique({
      where: { id: requested },
      select: { isActive: true, role: { select: { name: true, scope: true } }, ownerStaff: { select: { ownerId: true, isActive: true } } },
    });
    const ownerStaffOk = agent?.ownerStaff?.isActive && agent.ownerStaff.ownerId === ownerId;
    const platformStaffOk = !actor.ownerId && !agent?.ownerStaff && agent?.role.scope === 'PLATFORM' && agent.role.name !== 'CUSTOMER';
    if (!agent?.isActive || !(ownerStaffOk || platformStaffOk)) {
      throw new BadRequestException({ code: 'INVALID_AGENT', message: 'The agent must be an active staff user of this owner.' });
    }
    return requested;
  }

  // ───────────────────────── Create ─────────────────────────

  async create(actor: AuthUser, dto: CreateOfflineBookingDto) {
    const trip = await this.prisma.trip.findUnique({ where: { id: dto.tripId }, include: { owner: { select: { id: true, code: true, status: true } } } });
    if (!trip || !trip.isActive) throw new NotFoundException('Trip not found');
    assertOwnerAccess(actor, trip.ownerId);
    const ctx = ctxOf(trip);

    const seatIds = dto.seatIds;
    if (dto.passengers.length !== seatIds.length) throw new BadRequestException('Provide exactly one passenger per seat.');
    if (dto.passengers.some((p) => p.seatId)) {
      const given = dto.passengers.map((p) => p.seatId);
      if (given.some((s) => !s) || new Set(given).size !== seatIds.length || !seatIds.every((s) => given.includes(s))) {
        throw new BadRequestException('Passenger seats must match seatIds exactly.');
      }
    }
    const seatOf = (i: number) => dto.passengers[i].seatId ?? seatIds[i];

    await this.bookings.assertBookable(trip, ctx, dto.source, seatIds.length, dto.passengers.map((p) => p.age));
    await this.assertMethodEnabled(dto.payment.method, ctx);

    const [boarding, dropping] = await Promise.all([
      this.prisma.boardingPoint.findFirst({ where: { id: dto.boardingPointId, routeId: trip.routeId, isActive: true } }),
      this.prisma.droppingPoint.findFirst({ where: { id: dto.droppingPointId, routeId: trip.routeId, isActive: true } }),
    ]);
    if (!boarding || !dropping) throw new BadRequestException('Select valid boarding and dropping points for this trip.');
    const agentUserId = await this.resolveAgent(actor, dto.source, dto.agentUserId, trip.ownerId);

    // Server-side price; the client never supplies an amount for the fare.
    const quote = await this.pricing.price({ tripId: trip.id, seatIds, couponCode: dto.couponCode, boardingPointId: boarding.id, droppingPointId: dropping.id });
    const priceBySeat = new Map(quote.seats.map((s) => [s.seatId, s]));

    const totalPaise = toPaise(quote.fare.totalAmount);
    const paidPaise = toPaise(dto.payment.amount);
    const cfg = await this.engine.getMany(['booking.allow_partial_payment', 'booking.partial_payment_min_percent'] as const, ctx);
    if (paidPaise > totalPaise) {
      throw new UnprocessableEntityException({ code: 'OVERPAYMENT', message: 'The amount is more than the booking total.', details: { totalAmount: quote.fare.totalAmount } });
    }
    const kind: PaymentKind = paidPaise === totalPaise ? 'FULL' : 'PARTIAL';
    if (dto.payment.kind && dto.payment.kind !== kind) {
      throw new UnprocessableEntityException({ code: 'PAYMENT_KIND_MISMATCH', message: `The amount makes this a ${kind} payment.` });
    }
    if (kind === 'PARTIAL') {
      if (!cfg['booking.allow_partial_payment']) {
        throw new UnprocessableEntityException({ code: 'PARTIAL_PAYMENT_NOT_ALLOWED', message: 'Partial payments are not allowed; collect the full amount.', details: { totalAmount: quote.fare.totalAmount } });
      }
      const minPaise = Math.ceil((totalPaise * cfg['booking.partial_payment_min_percent']) / 100);
      if (paidPaise < minPaise) {
        throw new UnprocessableEntityException({
          code: 'PAYMENT_BELOW_MINIMUM',
          message: `At least ${cfg['booking.partial_payment_min_percent']}% of the total must be paid to confirm the booking.`,
          details: { minimumAmount: minPaise / 100, totalAmount: quote.fare.totalAmount },
        });
      }
    }

    const userId = await this.resolveCustomerId(trip.owner, dto.contact);
    const contactEmail = dto.contact.email?.toLowerCase() ?? '';

    let created: { bookingId: string; paymentId: string };
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        const found = await tx.tripSeat.count({ where: { id: { in: seatIds }, tripId: trip.id } });
        if (found !== seatIds.length) throw new BadRequestException('One or more seats do not belong to this trip.');

        // Conditional UPDATE: the only way to win a seat. Wins over AVAILABLE seats and lapsed holds; loses to BOOKED,
        // BLOCKED and any live hold (online or offline), so concurrent channels can never double-book.
        const won = await tx.tripSeat.updateMany({
          where: { id: { in: seatIds }, tripId: trip.id, OR: [{ status: 'AVAILABLE' }, { status: 'RESERVED' }, { status: 'LOCKED', lockExpiresAt: { lt: now } }] },
          data: { status: 'BOOKED', lockExpiresAt: null, lockedByUserId: null, bookingId: null, reservedFor: null, reservedUntil: null },
        });
        if (won.count !== seatIds.length) throw new SeatsTakenError();

        await this.pricing.lockAndCheckCoupon(tx, quote.coupon);
        if (quote.coupon) await tx.coupon.update({ where: { id: quote.coupon.id }, data: { usedCount: { increment: 1 } } });

        let pnr = generatePnr();
        while (await tx.booking.findUnique({ where: { pnr } })) pnr = generatePnr();

        const booking = await tx.booking.create({
          data: {
            pnr,
            ownerId: trip.ownerId,
            source: dto.source,
            agentUserId,
            currency: quote.fare.currency,
            userId,
            tripId: trip.id,
            boardingPointId: boarding.id,
            droppingPointId: dropping.id,
            status: 'CONFIRMED',
            confirmedAt: now,
            baseFare: quote.fare.baseFare,
            discount: quote.fare.discount,
            taxes: quote.fare.taxes,
            convenienceFee: quote.fare.convenienceFee,
            totalAmount: quote.fare.totalAmount,
            amountPaid: decimalOf(paidPaise),
            couponId: quote.coupon?.id,
            contactName: dto.contact.name.trim(),
            contactPhone: dto.contact.phone,
            contactEmail,
            lockExpiresAt: now,
            passengers: {
              create: dto.passengers.map((p, i) => ({
                tripSeatId: seatOf(i),
                seatNumber: priceBySeat.get(seatOf(i))!.seatNumber,
                name: p.name.trim(),
                age: p.age,
                gender: p.gender,
                mobile: p.mobile ?? dto.contact.phone,
                email: p.email?.toLowerCase() ?? contactEmail,
                fare: priceBySeat.get(seatOf(i))!.finalPrice,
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
        await tx.tripSeat.updateMany({ where: { id: { in: seatIds } }, data: { bookingId: booking.id } });

        const payment = await tx.payment.create({
          data: {
            bookingId: booking.id,
            provider: 'offline',
            providerOrderId: `offline_${randomUUID()}`,
            amount: decimalOf(paidPaise),
            currency: quote.fare.currency,
            status: 'SUCCESS',
            method: dto.payment.method,
            kind,
            paidAt: now,
            recordedByUserId: actor.id,
            rawPayload: { reference: dto.payment.reference ?? null, source: dto.source },
          },
        });
        await this.audit.log(
          {
            actor,
            action: 'BOOKING_CREATED_OFFLINE',
            entityType: 'Booking',
            entityId: booking.id,
            ownerId: trip.ownerId,
            after: { pnr, source: dto.source, agentUserId, seats: seatIds.length, totalAmount: quote.fare.totalAmount, amountPaid: paidPaise / 100, method: dto.payment.method },
          },
          tx,
        );
        return { bookingId: booking.id, paymentId: payment.id };
      }, { timeout: 15_000 });
    } catch (e) {
      if (e instanceof SeatsTakenError) await this.throwSeatUnavailable(trip.id, seatIds);
      throw e;
    }

    this.events.emit(PAYMENT_EVENTS.recorded, { paymentId: created.paymentId });
    this.events.emit(BOOKING_EVENTS.confirmed, { bookingId: created.bookingId, paymentId: created.paymentId });
    return this.view(created.bookingId);
  }

  private async throwSeatUnavailable(tripId: string, seatIds: string[]): Promise<never> {
    const now = new Date();
    const seats = await this.prisma.tripSeat.findMany({ where: { tripId, id: { in: seatIds } }, select: { seatNumber: true, status: true, lockExpiresAt: true } });
    const unavailable = seats.filter((s) => !(s.status === 'AVAILABLE' || (s.status === 'LOCKED' && s.lockExpiresAt && s.lockExpiresAt < now))).map((s) => s.seatNumber);
    throw new ConflictException({
      code: 'SEAT_UNAVAILABLE',
      message: `Seat ${unavailable.join(', ') || 'selection'} is no longer available.`,
      details: { unavailable },
    });
  }

  // ───────────────────────── Balance / extra payments ─────────────────────────

  async recordPayment(actor: AuthUser, bookingId: string, dto: RecordBalancePaymentDto) {
    const b = await this.bookings.load(bookingId);
    assertOwnerAccess(actor, b.ownerId);
    if (b.status !== 'CONFIRMED') {
      throw new ConflictException({ code: 'BOOKING_NOT_PAYABLE', message: 'Payments can only be recorded against confirmed bookings.' });
    }
    await this.assertMethodEnabled(dto.method, ctxOf({ ownerId: b.ownerId, busId: b.trip.busId, routeId: b.trip.routeId, id: b.tripId }));

    const amountPaise = toPaise(dto.amount);
    const dedupeId = dto.idempotencyKey ? `offline:${bookingId}:${dto.idempotencyKey}` : null;
    const replay = async () => {
      const existing = await this.prisma.payment.findUnique({ where: { providerPaymentId: dedupeId! } });
      if (!existing || existing.bookingId !== bookingId) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_CONFLICT', message: 'This idempotency key is already in use.' });
      if (toPaise(existing.amount) !== amountPaise || existing.method !== dto.method) {
        throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED', message: 'This idempotency key was used with a different payment.' });
      }
      return { ...(await this.view(bookingId)), payment: paymentDto(existing), replayed: true };
    };
    if (dedupeId && (await this.prisma.payment.findUnique({ where: { providerPaymentId: dedupeId }, select: { id: true } }))) return replay();

    const totalPaise = toPaise(b.totalAmount);
    let paymentId: string;
    try {
      paymentId = await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        // Unique providerPaymentId makes duplicate retries race-safe: the loser's insert fails and rolls back its increment.
        const payment = await tx.payment.create({
          data: {
            bookingId,
            provider: 'offline',
            providerOrderId: `offline_${randomUUID()}`,
            providerPaymentId: dedupeId,
            amount: decimalOf(amountPaise),
            currency: b.currency,
            status: 'SUCCESS',
            method: dto.method,
            kind: 'BALANCE',
            paidAt: now,
            recordedByUserId: actor.id,
            rawPayload: { reference: dto.reference ?? null, idempotencyKey: dto.idempotencyKey ?? null },
          },
        });
        // total is immutable, so "paid + amount <= total" is the single conditional check that prevents overpayment.
        const res = await tx.booking.updateMany({
          where: { id: bookingId, status: 'CONFIRMED', amountPaid: { lte: decimalOf(totalPaise - amountPaise) } },
          data: { amountPaid: { increment: decimalOf(amountPaise) } },
        });
        if (!res.count) {
          const fresh = await tx.booking.findUniqueOrThrow({ where: { id: bookingId } });
          if (fresh.status !== 'CONFIRMED') throw new ConflictException({ code: 'BOOKING_NOT_PAYABLE', message: 'Payments can only be recorded against confirmed bookings.' });
          throw new UnprocessableEntityException({
            code: balanceDue(fresh) <= 0 ? 'ALREADY_PAID' : 'OVERPAYMENT',
            message: balanceDue(fresh) <= 0 ? 'This booking is already fully paid.' : 'The amount is more than the balance due.',
            details: { balanceDue: balanceDue(fresh) },
          });
        }
        await this.audit.log(
          { actor, action: 'BOOKING_PAYMENT_RECORDED', entityType: 'Booking', entityId: bookingId, ownerId: b.ownerId, after: { paymentId: payment.id, amount: amountPaise / 100, method: dto.method, kind: 'BALANCE' } },
          tx,
        );
        return payment.id;
      });
    } catch (e) {
      if (dedupeId && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return replay();
      throw e;
    }
    this.events.emit(PAYMENT_EVENTS.recorded, { paymentId });
    const payment = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    return { ...(await this.view(bookingId)), payment: paymentDto(payment), replayed: false };
  }
}
