import { INestApplication } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { ConfigEngine } from '../src/platform/config/config.engine';
import { CommissionCalculator, CommissionInput, CommissionResult } from '../src/owners/commission.contract';
import {
  Api, createTrip, createUser, Fixture, futureDeparture, Harness, lockSeats, bookingBody, pay, SeatNo, TestUser,
} from './helpers/harness';
import { assertTestDatabase, TEST_DATABASE_URL } from './helpers/test-env';

/** Same as helpers/harness `boot`, optionally replacing the commission calculator (the real one lands with the Owners work). */
export async function bootFinance(calculator?: CommissionCalculator): Promise<Harness & { engine: ConfigEngine }> {
  assertTestDatabase(process.env.DATABASE_URL);
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (calculator) builder = builder.overrideProvider(CommissionCalculator).useValue(calculator);
  const moduleRef = await builder.compile();
  const app: INestApplication = moduleRef.createNestApplication({ rawBody: true });
  app.useLogger(['error']);
  configureApp(app);
  await app.init();
  app.get(SchedulerRegistry).getCronJobs().forEach((job) => void job.stop());
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address() as { port: number };
  const prisma = new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });
  await prisma.$connect();
  return {
    app,
    prisma,
    engine: app.get(ConfigEngine),
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: async () => {
      await app.close();
      await prisma.$disconnect();
    },
  };
}

/** Test double: 10% of the net fare as commission, 18% tax on it; refunds reverse proportionally to refund/total. */
export class StubCommission extends CommissionCalculator {
  async calculate(input: CommissionInput): Promise<CommissionResult> {
    const amount = Math.round((input.ticketFareTotal - input.discountTotal) * 10) / 100;
    const taxAmount = Math.round(amount * 18) / 100;
    return {
      agreementId: 'agr-stub',
      agreementVersionId: 'ver-stub',
      lines: [{ componentId: 'cmp-stub', label: '10% commission', type: 'PERCENTAGE_COMMISSION', basis: 'NET_OF_DISCOUNT', rateApplied: 10, amount, taxAmount, refundTreatment: 'REVERSE_PROPORTIONAL' }],
      total: amount,
      totalTax: taxAmount,
      snapshot: { stub: true, input },
    };
  }
  reversalFor(result: CommissionResult, refundAmount: number, bookingTotal: number): CommissionResult {
    const f = bookingTotal > 0 ? Math.min(1, refundAmount / bookingTotal) : 0;
    return { ...result, total: Math.round(result.total * f * 100) / 100, totalTax: Math.round(result.totalTax * f * 100) / 100 };
  }
}

export async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, what = 'condition', timeoutMs = 8000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export interface OwnerWorld {
  ownerId: string;
  busId: string;
  trip: { id: string; seats: Record<SeatNo, string> };
  user: TestUser;
}

let counter = 0;

/** A second bus owner with a verified bank account, a bus, a trip (same route/layout as the fixture) and an owner login. */
export async function createOwnerWorld(prisma: PrismaClient, fx: Fixture, opts: { name?: string; bank?: boolean; role?: string } = {}): Promise<OwnerWorld> {
  counter += 1;
  const name = opts.name ?? `Owner ${counter}`;
  const owner = await prisma.busOwner.create({
    data: { code: `OWN${Date.now().toString(36)}${counter}`.toUpperCase(), legalName: `${name} Pvt Ltd`, displayName: name, status: 'ACTIVE', verificationStatus: 'VERIFIED' },
  });
  if (opts.bank !== false) {
    await prisma.ownerBankAccount.create({
      data: { ownerId: owner.id, accountHolderName: name, bankName: 'Test Bank', accountNumberEnc: 'enc', accountLast4: '1234', ifscOrSwift: 'TEST0001234', isPrimary: true, verificationStatus: 'VERIFIED' },
    });
  }
  const bus = await prisma.bus.create({
    data: { approvalStatus: 'APPROVED', ownerId: owner.id, registrationNumber: `MP09OWN${counter}${Date.now() % 10000}`, name: `${name} Bus`, busType: 'SLEEPER', isAc: true, seatLayoutId: fx.layout.id },
  });
  const trip = await createTrip(prisma, { busId: bus.id, routeId: fx.route.id, departureTime: futureDeparture(3, 14) });
  const user = await createUser(prisma, { role: opts.role ?? 'BUS_OWNER', name: `${name} Staff` });
  const role = await prisma.role.findUniqueOrThrow({ where: { name: opts.role ?? 'BUS_OWNER' } });
  await prisma.ownerStaff.create({ data: { ownerId: owner.id, userId: user.id, roleId: role.id } });
  return { ownerId: owner.id, busId: bus.id, trip: { id: trip.id, seats: Object.fromEntries(trip.seats.map((s) => [s.seatNumber, s.id])) as Record<SeatNo, string> }, user };
}

/** hold → create → mock pay on an arbitrary trip (owner worlds); returns the booking id. */
export async function bookAndPayOn(
  api: Api, fx: Fixture, customer: TestUser, trip: { id: string; seats: Record<SeatNo, string> }, seatNos: SeatNo[], extra: Record<string, unknown> = {},
) {
  const seatIds = seatNos.map((n) => trip.seats[n]);
  await lockSeats(api, trip.id, customer, seatIds);
  const res = await api.post('/bookings', customer.token, { ...bookingBody(fx, seatIds, extra), tripId: trip.id });
  if (res.status !== 201) throw new Error(`booking failed ${res.status}: ${JSON.stringify(res.body)}`);
  const booking = res.body.data as { id: string; pnr: string };
  await pay(api, customer, booking.id);
  return booking;
}

/** Clears the 5s configuration cache after a direct DB change. */
export function resetConfigCache(engine: ConfigEngine) {
  (engine as unknown as { cache: Map<string, unknown> }).cache.clear();
}

export async function setGlobalConfig(prisma: PrismaClient, engine: ConfigEngine, key: string, value: unknown) {
  await prisma.platformConfiguration.updateMany({ where: { key, scopeType: 'GLOBAL' }, data: { value: value as never } });
  resetConfigCache(engine);
}

/** Posted collection transaction of a booking, waiting for the asynchronous event handler. */
export function collectionOf(prisma: PrismaClient, bookingId: string) {
  return waitFor(
    () => prisma.financialTransaction.findFirst({ where: { bookingId, kind: 'TICKET_COLLECTION' }, include: { lines: true, ledger: true } }),
    `collection posting of ${bookingId}`,
  );
}

export function refundTxnOf(prisma: PrismaClient, refundId: string) {
  return waitFor(() => prisma.financialTransaction.findFirst({ where: { refundId, kind: 'REFUND' }, include: { lines: true, ledger: true } }), `refund posting of ${refundId}`);
}

export const sumLines = (lines: Array<{ direction: string; amount: unknown }>, direction: 'DEBIT' | 'CREDIT') =>
  Math.round(lines.filter((l) => l.direction === direction).reduce((n, l) => n + Number(l.amount) * 100, 0));

export const lineOf = (lines: Array<{ account: string; direction: string; amount: unknown; memo: string | null }>, account: string, direction: string, tag?: string) =>
  lines.filter((l) => l.account === account && l.direction === direction && (!tag || (l.memo ?? '').startsWith(tag)));

export const amountOf = (lines: Array<{ amount: unknown }>) => Math.round(lines.reduce((n, l) => n + Number(l.amount) * 100, 0)) / 100;
