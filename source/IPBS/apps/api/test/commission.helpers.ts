import { AgreementScope, AgreementStatus, PrismaClient } from '@prisma/client';
import { CommissionCalculator, CommissionInput } from '../src/owners/commission.contract';
import { Fixture, Harness, SeatNo, createTrip, futureDeparture, holdAndBook, pay, TestUser } from './helpers/harness';
import { makeKit } from './owners.helpers';

export const dayOffset = (n: number) => new Date(Date.now() + n * 86_400_000);

export interface Comp {
  label?: string;
  type?: string;
  basis?: string;
  rate?: number | null;
  amount?: number | null;
  minAmount?: number | null;
  maxAmount?: number | null;
  taxCodes?: string[];
  frequency?: string;
  refundTreatment?: string;
  description?: string;
}

export interface SeedAgreementOptions {
  scope?: AgreementScope;
  routeId?: string;
  busId?: string;
  tripId?: string;
  from?: Date;
  to?: Date | null;
  currency?: string;
  status?: AgreementStatus;
  title?: string;
}

const TERMINAL = ['POSTED', 'FAILED', 'NOT_APPLICABLE', 'LEGACY'];

/** Fixtures for the commission / ledger suites. Agreements are written straight to the DB (already approved). */
export function makeFinanceKit(h: Harness, fx: Fixture) {
  const k = makeKit(h);
  let busSeq = 0;
  const prisma = h.prisma as PrismaClient;

  const seedAgreement = (ownerId: string, comps: Comp[], o: SeedAgreementOptions = {}) =>
    prisma.ownerAgreement.create({
      data: {
        ownerId, title: o.title ?? `Agreement ${Math.random().toString(36).slice(2, 7)}`, status: o.status ?? 'ACTIVE', currentVersion: 1, scopeType: o.scope ?? 'OWNER',
        routeId: o.routeId, busId: o.busId, tripId: o.tripId,
        versions: {
          create: {
            version: 1, status: o.status ?? 'ACTIVE', effectiveFrom: o.from ?? dayOffset(-60), effectiveTo: o.to === undefined ? null : o.to, currency: o.currency ?? 'INR',
            settlementTerms: { frequency: 'WEEKLY', holdDays: 2, minimumPayout: 0, paymentTermsDays: 7, deductExpenses: false }, changeReason: 'test',
            components: {
              create: comps.map((c, i) => ({
                label: c.label ?? `Component ${i + 1}`, type: (c.type ?? 'PERCENTAGE_COMMISSION') as never, basis: (c.basis ?? 'TICKET_FARE') as never,
                rate: c.rate === undefined ? 10 : c.rate, amount: c.amount ?? null, minAmount: c.minAmount ?? null, maxAmount: c.maxAmount ?? null, taxCodes: c.taxCodes ?? [],
                frequency: (c.frequency ?? 'PER_BOOKING') as never, refundTreatment: (c.refundTreatment ?? 'REVERSE_PROPORTIONAL') as never, description: c.description, sortOrder: i,
              })),
            },
          },
        },
      },
      include: { versions: { include: { components: true } } },
    });

  /** An ACTIVE owner with one bus and one trip on the shared route. */
  const ownerWithTrip = async (code: string) => {
    const owner = await k.dbOwner(code);
    const bus = await prisma.bus.create({ data: { approvalStatus: 'APPROVED', ownerId: owner.id, registrationNumber: `MP09${String(++busSeq).padStart(4, '0')}`, name: code, busType: 'SLEEPER', isAc: true, seatLayoutId: fx.layout.id } });
    const trip = await createTrip(prisma, { busId: bus.id, routeId: fx.route.id, departureTime: futureDeparture(4, 9) });
    const fx2: Fixture = {
      ...fx,
      trip: { id: trip.id, departureTime: trip.departureTime, arrivalTime: trip.arrivalTime, date: fx.trip.date },
      seats: Object.fromEntries(trip.seats.map((s) => [s.seatNumber, s.id])) as Fixture['seats'],
    };
    return { owner, bus, trip, fx2 };
  };

  const input = (ownerId: string, tripId: string, o: Partial<CommissionInput> = {}): CommissionInput => ({
    bookingId: 'booking-test', ownerId, tripId, at: new Date(), currency: 'INR', ticketCount: 1, ticketFareTotal: 1000, discountTotal: 0, bookingTotal: 1050, convenienceFee: 0, ...o,
  });

  const calculate = (i: CommissionInput) => h.app.get(CommissionCalculator).calculate(i);

  /** Polls until the posting of a booking's collection reaches a terminal state (the handler runs asynchronously). */
  const waitCollection = async (bookingId: string) => {
    for (let i = 0; i < 100; i++) {
      const row = await prisma.financialPosting.findFirst({ where: { bookingId, kind: 'COLLECTION' } });
      if (row && TERMINAL.includes(row.status)) return row;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`collection posting for ${bookingId} did not finish`);
  };

  const waitRefund = async (refundId: string) => {
    for (let i = 0; i < 100; i++) {
      const row = await prisma.financialPosting.findFirst({ where: { refundId, kind: 'REFUND' } });
      if (row && TERMINAL.includes(row.status)) return row;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`refund posting for ${refundId} did not finish`);
  };

  /** Books seats on the owner's trip, pays with the mock gateway and waits for the finalisation outcome. */
  const bookAndPay = async (fx2: Fixture, user: TestUser, seats: SeatNo[] = ['L1']) => {
    const booking = await holdAndBook(k.api, fx2, user, seats);
    await pay(k.api, user, booking.id);
    const posting = await waitCollection(booking.id);
    return { booking, posting };
  };

  const txns = (where: Record<string, unknown>) => prisma.financialTransaction.findMany({ where, include: { lines: true, ledger: true }, orderBy: { createdAt: 'asc' } });
  const sum = (lines: Array<{ direction: string; amount: unknown }>, dir: string) => Math.round(lines.filter((l) => l.direction === dir).reduce((n, l) => n + Number(l.amount) * 100, 0));
  const balanced = (t: { lines: Array<{ direction: string; amount: unknown }> }) => sum(t.lines, 'DEBIT') === sum(t.lines, 'CREDIT');

  return { k, prisma, seedAgreement, ownerWithTrip, input, calculate, waitCollection, waitRefund, bookAndPay, txns, sum, balanced };
}
