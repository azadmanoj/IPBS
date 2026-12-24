import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { PrismaService } from '../prisma/prisma.service';
import { AccountingProvider, GpsProvider, InvoiceProvider, LedgerExportRow } from './adapters/interfaces';
import { BookingContextService } from './booking-context.service';
import { IntegrationRegistry } from './integration.registry';
import { AccountingExportDto } from './integrations.dto';

const INVOICEABLE = ['CONFIRMED', 'COMPLETED', 'CANCELLATION_REQUESTED'];
const MAX_EXPORT_TRANSACTIONS = 5000;

@Injectable()
export class IntegrationEndpointsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: IntegrationRegistry,
    private readonly bookingContext: BookingContextService,
  ) {}

  async vehicleLocation(busId: string, user: AuthUser) {
    const bus = await this.prisma.bus.findUnique({ where: { id: busId }, select: { id: true, ownerId: true, registrationNumber: true, name: true } });
    try {
      if (bus) assertOwnerAccess(user, bus.ownerId);
    } catch {
      throw new NotFoundException('Bus not found');
    }
    if (!bus) throw new NotFoundException('Bus not found');
    const { adapter, provider } = await this.registry.require<GpsProvider>('GPS', bus.ownerId);
    const location = await adapter.getVehicleLocation(bus.id);
    if (!location) throw new NotFoundException('No location is available for this bus.');
    return { ...location, registrationNumber: bus.registrationNumber, busName: bus.name, provider: provider?.providerKey ?? null };
  }

  private parseDate(value: string | undefined, label: string, endOfDay = false): Date | undefined {
    if (!value) return undefined;
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z` : value);
    if (Number.isNaN(d.getTime())) throw new BadRequestException({ code: 'VALIDATION_ERROR', message: `${label} is not a valid date.` });
    return d;
  }

  async exportLedger(dto: AccountingExportDto, user: AuthUser) {
    const ownerId = ownerFilter(user, dto.ownerId);
    const from = this.parseDate(dto.from, 'from');
    const to = this.parseDate(dto.to, 'to', true);
    const { adapter } = await this.registry.require<AccountingProvider>('ACCOUNTING', ownerId ?? null);
    const where: Prisma.FinancialTransactionWhereInput = {
      ...(ownerId ? { ownerId } : {}),
      ...(from || to ? { occurredAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
    };
    // Read-only: ledger rows are append-only and are only ever selected here.
    const txns = await this.prisma.financialTransaction.findMany({
      where,
      orderBy: { occurredAt: 'asc' },
      take: MAX_EXPORT_TRANSACTIONS,
      include: { lines: true },
    });
    const rows: LedgerExportRow[] = txns.flatMap((t) =>
      t.lines.map((l) => ({
        transactionId: t.id,
        occurredAt: t.occurredAt,
        kind: t.kind,
        description: t.description,
        ownerId: t.ownerId,
        bookingId: t.bookingId,
        account: l.account,
        direction: l.direction,
        amount: Number(l.amount),
        currency: t.currency,
      })),
    );
    return adapter.exportTransactions(rows);
  }

  async invoiceFor(bookingId: string, user: AuthUser) {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId }, include: this.bookingContext.include });
    if (!booking) throw new NotFoundException('Booking not found');
    if (booking.userId !== user.id) {
      if (!user.permissions.includes('bookings.view')) throw new NotFoundException('Booking not found');
      try {
        assertOwnerAccess(user, booking.ownerId);
      } catch {
        throw new NotFoundException('Booking not found');
      }
    }
    if (!INVOICEABLE.includes(booking.status)) {
      throw new BadRequestException('An invoice is available only for confirmed bookings.');
    }
    const { adapter } = await this.registry.require<InvoiceProvider>('INVOICE', booking.ownerId);
    const ctx = await this.bookingContext.build(booking);
    const paid = booking.payments.find((p) => p.status === 'SUCCESS' || p.status === 'REFUNDED');
    return adapter.generate({
      invoiceNumber: `INV-${booking.pnr}`,
      issuedAt: booking.confirmedAt ?? booking.createdAt,
      businessName: ctx.brand,
      ownerName: booking.owner.displayName,
      pnr: booking.pnr,
      status: booking.status,
      customerName: booking.contactName,
      customerEmail: booking.contactEmail,
      route: ctx.vars.route,
      departure: ctx.vars.departure,
      boarding: booking.boardingPoint.name,
      dropping: booking.droppingPoint.name,
      busName: `${booking.trip.bus.name} (${booking.trip.bus.registrationNumber})`,
      passengers: booking.passengers.map((p) => ({ name: p.name, seat: p.seatNumber, fare: Number(p.fare) })),
      currency: booking.currency,
      baseFare: Number(booking.baseFare),
      taxes: Number(booking.taxes),
      convenienceFee: Number(booking.convenienceFee),
      discount: Number(booking.discount),
      total: Number(booking.totalAmount),
      amountPaid: Number(booking.amountPaid),
      paymentReference: paid?.providerPaymentId ?? null,
    });
  }
}
