import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';

const include = {
  user: { select: { id: true, name: true, email: true, phone: true } },
  owner: { select: { id: true, displayName: true } },
  passengers: { orderBy: { seatNumber: 'asc' } },
  payments: { orderBy: { createdAt: 'desc' } },
  boardingPoint: true,
  droppingPoint: true,
  trip: { include: { route: { include: { sourceCity: true, destinationCity: true } }, bus: true } },
} satisfies Prisma.BookingInclude;

export type BookingWithContext = Prisma.BookingGetPayload<{ include: typeof include }>;

export interface BookingContext {
  booking: BookingWithContext;
  ownerId: string;
  timezone: string;
  locale: string;
  brand: string;
  /** Placeholder values shared by all booking-related templates. */
  vars: Record<string, string>;
}

/** Loads a booking with everything messages and invoices need, formatted per the owner's configuration. */
@Injectable()
export class BookingContextService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ConfigEngine,
  ) {}

  include = include;

  async load(bookingId: string): Promise<BookingContext | null> {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId }, include });
    if (!booking) return null;
    return this.build(booking);
  }

  async build(booking: BookingWithContext): Promise<BookingContext> {
    const ctx = { ownerId: booking.ownerId, busId: booking.trip.busId, routeId: booking.trip.routeId, tripId: booking.tripId };
    const [timezone, locale, brand, supportEmail] = await Promise.all([
      this.engine.get('platform.timezone', ctx),
      this.engine.get('platform.locale', ctx),
      this.engine.get('business.display_name', ctx),
      this.engine.get('business.support_email', ctx),
    ]);
    const source = booking.trip.route.sourceCity.name;
    const destination = booking.trip.route.destinationCity.name;
    return {
      booking,
      ownerId: booking.ownerId,
      timezone,
      locale,
      brand,
      vars: {
        brand,
        pnr: booking.pnr,
        customerName: booking.contactName,
        source,
        destination,
        route: `${source} → ${destination}`,
        departure: this.formatDateTime(booking.trip.departureTime, locale, timezone),
        boardingPoint: booking.boardingPoint.name,
        seats: booking.passengers.map((p) => p.seatNumber).join(', '),
        totalAmount: Number(booking.totalAmount).toFixed(2),
        currency: booking.currency,
        supportEmail,
      },
    };
  }

  formatDateTime(d: Date, locale: string, timezone: string): string {
    return d.toLocaleString(locale, { timeZone: timezone, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
  }
}
