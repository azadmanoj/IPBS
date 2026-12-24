import { PlatformBootstrap, PLATFORM_OWNER_CODE } from '../../src/platform/bootstrap/platform.bootstrap';
import { IntegrationsBootstrap } from '../../src/integrations/integrations.bootstrap';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Test } from '@nestjs/testing';
import { BusType, PrismaClient, SeatType } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { ConfigEngine } from '../../src/platform/config/config.engine';
import { configureApp } from '../../src/app.setup';
import { assertTestDatabase, JWT_ACCESS_SECRET, TEST_DATABASE_URL } from './test-env';

export const API = '/api/v1';
export const ADMIN_PASSWORD = 'Admin@12345';
export const CUSTOMER_PASSWORD = 'Customer@12345';

export interface TestUser {
  id: string;
  name: string;
  email: string;
  password: string;
  token: string;
}

export interface Harness {
  app: INestApplication;
  prisma: PrismaClient;
  baseUrl: string;
  close(): Promise<void>;
}

export async function boot(): Promise<Harness> {
  assertTestDatabase(process.env.DATABASE_URL);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ rawBody: true });
  app.useLogger(['error']);
  configureApp(app);
  await app.init();
  // Deterministic tests: the minute-by-minute sweeper must not race with the test's own assertions.
  const registry = app.get(SchedulerRegistry);
  registry.getCronJobs().forEach((job) => void job.stop());
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address() as { port: number };

  const prisma = new PrismaClient({ datasourceUrl: TEST_DATABASE_URL });
  await prisma.$connect();
  return {
    app,
    prisma,
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: async () => {
      await app.close();
      await prisma.$disconnect();
    },
  };
}

type Method = 'get' | 'post' | 'patch' | 'delete';
interface CallOptions {
  token?: string;
  body?: object;
  query?: Record<string, string | number | boolean>;
}

/** Thin supertest wrapper that prefixes the API base path and attaches a bearer token. */
export class Api {
  constructor(private readonly baseUrl: string) {}

  call(method: Method, path: string, opts: CallOptions = {}) {
    let req = request(this.baseUrl)[method](`${API}${path}`);
    if (opts.token) req = req.set('Authorization', `Bearer ${opts.token}`);
    if (opts.query) req = req.query(opts.query);
    if (opts.body && method !== 'get') req = req.send(opts.body);
    return req;
  }
  get = (path: string, token?: string, query?: CallOptions['query']) => this.call('get', path, { token, query });
  post = (path: string, token?: string, body: object = {}) => this.call('post', path, { token, body });

  /** Downloads a binary endpoint, returning the raw bytes regardless of the declared content type. */
  async binary(path: string, token?: string) {
    let req = request(this.baseUrl).get(`${API}${path}`);
    if (token) req = req.set('Authorization', `Bearer ${token}`);
    return req
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .then((res) => ({ status: res.status, headers: res.headers, body: res.body as Buffer }));
  }
}

export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertTestDatabase(`postgresql://x/${db}`);
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const list = tables.map((t) => `"public"."${t.tablename}"`).join(', ');
  // Event listeners (finance posting, notifications) keep working after the HTTP response returns; let them finish
  // before truncating, and retry if Postgres still picks us as a deadlock victim.
  for (let attempt = 0; ; attempt++) {
    for (let i = 0; i < 40; i++) {
      const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND state <> 'idle' AND backend_type = 'client backend'`;
      if (n === 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    try {
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
      return;
    } catch (e) {
      if (attempt >= 4 || !/40P01|deadlock/.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

const jwt = new JwtService();
export function mintToken(user: { id: string; email: string }, role: string): string {
  return jwt.sign({ sub: user.id, email: user.email, role }, { secret: JWT_ACCESS_SECRET, expiresIn: '1h' });
}

let userCounter = 0;
export async function createUser(
  prisma: PrismaClient,
  opts: { name?: string; email?: string; password?: string; role?: string; phone?: string } = {},
): Promise<TestUser> {
  const role = opts.role ?? 'CUSTOMER';
  userCounter += 1;
  const name = opts.name ?? `Test User ${userCounter}`;
  const email = opts.email ?? `user${userCounter}.${Date.now()}@example.test`;
  const password = opts.password ?? CUSTOMER_PASSWORD;
  const roleRow = await prisma.role.findUniqueOrThrow({ where: { name: role } });
  const user = await prisma.user.create({
    data: { name, email, phone: opts.phone, passwordHash: await bcrypt.hash(password, 4), roleId: roleRow.id },
  });
  return { id: user.id, name, email, password, token: mintToken(user, role) };
}

export const SEAT_NUMBERS = ['L1', 'L2', 'L3', 'D1'] as const;
export type SeatNo = (typeof SEAT_NUMBERS)[number];
export const SINGLE_FARE = 800;
export const DOUBLE_FARE = 1500;

export interface TripFares {
  seater: number;
  sleeperSingle: number;
  sleeperDouble: number;
}

export interface Fixture {
  admin: TestUser;
  customer: TestUser;
  indore: { id: string };
  pune: { id: string };
  route: { id: string };
  reverseRoute: { id: string };
  boarding: { id: string }[];
  dropping: { id: string }[];
  reverseBoarding: { id: string };
  reverseDropping: { id: string };
  layout: { id: string };
  bus: { id: string; ownerId: string };
  nonAcBus: { id: string };
  trip: { id: string; departureTime: Date; arrivalTime: Date; date: string };
  /** TripSeat ids keyed by seat number. */
  seats: Record<SeatNo, string>;
  coupon: { id: string; code: string };
}

/** IST calendar date (YYYY-MM-DD) for an instant. */
export function istDate(d: Date): string {
  return new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** A departure `daysAhead` days from now at the given IST wall-clock hour. */
export function futureDeparture(daysAhead: number, istHour: number): Date {
  const day = istDate(new Date(Date.now() + daysAhead * 86_400_000));
  return new Date(`${day}T${String(istHour).padStart(2, '0')}:00:00+05:30`);
}

export async function createTrip(
  prisma: PrismaClient,
  opts: {
    busId: string;
    routeId: string;
    departureTime: Date;
    durationHours?: number;
    fares?: TripFares;
    isActive?: boolean;
  },
) {
  const fares = opts.fares ?? { seater: 0, sleeperSingle: SINGLE_FARE, sleeperDouble: DOUBLE_FARE };
  const arrivalTime = new Date(opts.departureTime.getTime() + (opts.durationHours ?? 10) * 3_600_000);
  const bus = await prisma.bus.findUniqueOrThrow({
    where: { id: opts.busId },
    include: { seatLayout: { include: { seats: true } } },
  });
  const price = (t: SeatType) =>
    t === 'SEATER' ? fares.seater : t === 'SLEEPER_SINGLE' ? fares.sleeperSingle : fares.sleeperDouble;
  const trip = await prisma.trip.create({
    data: {
      ownerId: bus.ownerId,
      busId: opts.busId,
      routeId: opts.routeId,
      journeyDate: new Date(`${istDate(opts.departureTime)}T00:00:00.000Z`),
      departureTime: opts.departureTime,
      arrivalTime,
      seaterFare: fares.seater,
      sleeperSingleFare: fares.sleeperSingle,
      sleeperDoubleFare: fares.sleeperDouble,
      isActive: opts.isActive ?? true,
      seats: {
        create: bus.seatLayout.seats.map((s) => ({
          busSeatId: s.id,
          seatNumber: s.seatNumber,
          price: price(s.seatType),
        })),
      },
    },
    include: { seats: true },
  });
  return trip;
}

/** Wipes the test DB and creates the minimal world every spec builds on. */
export async function resetAndSeed(prisma: PrismaClient): Promise<Fixture> {
  await resetDatabase(prisma);
  // Same idempotent initialisation the API runs at start-up: permissions, system roles, global configuration, platform owner.
  const legacy: Record<string, number | undefined> = {
    SEAT_LOCK_MINUTES: process.env.SEAT_LOCK_MINUTES ? Number(process.env.SEAT_LOCK_MINUTES) : undefined,
    MAX_SEATS_PER_BOOKING: process.env.MAX_SEATS_PER_BOOKING ? Number(process.env.MAX_SEATS_PER_BOOKING) : undefined,
    TAX_PERCENT: process.env.TAX_PERCENT ? Number(process.env.TAX_PERCENT) : undefined,
    CONVENIENCE_FEE: process.env.CONVENIENCE_FEE ? Number(process.env.CONVENIENCE_FEE) : undefined,
  };
  await new PlatformBootstrap(prisma as never, { get: (k: string) => legacy[k] } as never).run();
  await new IntegrationsBootstrap(prisma as never).run();
  const platformOwner = await prisma.busOwner.findUniqueOrThrow({ where: { code: PLATFORM_OWNER_CODE } });
  const admin = await createUser(prisma, { name: 'Test Admin', email: 'admin@test.ipbs.dev', password: ADMIN_PASSWORD, role: 'SUPER_ADMIN' });
  const customer = await createUser(prisma, { name: 'Test Customer', email: 'customer@test.ipbs.dev', phone: '9876543210' });

  const indore = await prisma.city.create({ data: { name: 'Indore', state: 'Madhya Pradesh' } });
  const pune = await prisma.city.create({ data: { name: 'Pune', state: 'Maharashtra' } });
  const route = await prisma.route.create({
    data: {
      sourceCityId: indore.id,
      destinationCityId: pune.id,
      distanceKm: 600,
      durationMinutes: 600,
      boardingPoints: {
        create: [
          { name: 'Vijay Nagar', address: 'Vijay Nagar Square, Indore', offsetMinutes: 0 },
          { name: 'Bhawarkuan', address: 'Bhawarkuan Square, Indore', offsetMinutes: 30 },
        ],
      },
      droppingPoints: {
        create: [
          { name: 'Swargate', address: 'Swargate, Pune', offsetMinutes: 0 },
          { name: 'Hinjewadi', address: 'Hinjewadi Phase 1, Pune', offsetMinutes: 45 },
        ],
      },
    },
    include: { boardingPoints: true, droppingPoints: true },
  });
  const reverseRoute = await prisma.route.create({
    data: {
      sourceCityId: pune.id,
      destinationCityId: indore.id,
      distanceKm: 600,
      durationMinutes: 600,
      boardingPoints: { create: [{ name: 'Shivajinagar', address: 'Shivajinagar, Pune', offsetMinutes: 0 }] },
      droppingPoints: { create: [{ name: 'Sarwate', address: 'Sarwate, Indore', offsetMinutes: 0 }] },
    },
    include: { boardingPoints: true, droppingPoints: true },
  });

  const layout = await prisma.seatLayout.create({
    data: {
      name: 'TEST-4',
      totalSeats: 4,
      totalBerths: 5,
      rows: 2,
      columns: 3,
      seats: {
        create: [
          { seatNumber: 'L1', deck: 'LOWER', seatType: 'SLEEPER_SINGLE', rowIndex: 0, colIndex: 0 },
          { seatNumber: 'L2', deck: 'LOWER', seatType: 'SLEEPER_SINGLE', rowIndex: 0, colIndex: 1 },
          { seatNumber: 'L3', deck: 'LOWER', seatType: 'SLEEPER_SINGLE', rowIndex: 0, colIndex: 2 },
          { seatNumber: 'D1', deck: 'LOWER', seatType: 'SLEEPER_DOUBLE', rowIndex: 1, colIndex: 0, colSpan: 2 },
        ],
      },
    },
  });
  const bus = await prisma.bus.create({
    data: { approvalStatus: 'APPROVED', ownerId: platformOwner.id, registrationNumber: 'MP09TEST0001', name: 'Test Sleeper AC', busType: BusType.SLEEPER, isAc: true, seatLayoutId: layout.id },
  });
  const nonAcBus = await prisma.bus.create({
    data: { approvalStatus: 'APPROVED', ownerId: platformOwner.id, registrationNumber: 'MP09TEST0002', name: 'Test Seater Non-AC', busType: BusType.SEATER, isAc: false, seatLayoutId: layout.id },
  });

  const departureTime = futureDeparture(3, 10);
  const trip = await createTrip(prisma, { busId: bus.id, routeId: route.id, departureTime });
  const seats = Object.fromEntries(trip.seats.map((s) => [s.seatNumber, s.id])) as Record<SeatNo, string>;

  const coupon = await prisma.coupon.create({
    data: { code: 'TESTPCT', description: '10% off', discountType: 'PERCENT', value: 10 },
  });

  return {
    admin,
    customer,
    indore,
    pune,
    route,
    reverseRoute,
    boarding: route.boardingPoints,
    dropping: route.droppingPoints,
    reverseBoarding: reverseRoute.boardingPoints[0],
    reverseDropping: reverseRoute.droppingPoints[0],
    layout,
    bus,
    nonAcBus,
    trip: { id: trip.id, departureTime: trip.departureTime, arrivalTime: trip.arrivalTime, date: istDate(trip.departureTime) },
    seats,
    coupon,
  };
}

/**
 * `security.allow_self_approval` is seeded OFF (independent approver required). Suites that exercise unrelated behaviour
 * with a single admin opt in explicitly here; suites that test approval workflows leave the secure default in place.
 * Writes the active row directly (test setup only) and drops the engine's read cache.
 */
export async function allowSelfApproval(h: Harness, on = true): Promise<void> {
  const res = await h.prisma.platformConfiguration.updateMany({ where: { key: 'security.allow_self_approval', scopeType: 'GLOBAL' }, data: { value: on } });
  if (res.count !== 1) throw new Error('security.allow_self_approval is not seeded');
  h.app.get(ConfigEngine).invalidateAll();
}

// ───────────────────────── Booking flow helpers ─────────────────────────

export function passengerFor(seatId: string, i = 0) {
  return {
    seatId,
    name: `Passenger ${String.fromCharCode(65 + i)}`,
    age: 30 + i,
    gender: i % 2 === 0 ? 'MALE' : 'FEMALE',
    mobile: '9876500000',
    email: `passenger${i}@example.test`,
  };
}

export function bookingBody(fx: Fixture, seatIds: string[], extra: Record<string, unknown> = {}) {
  return {
    tripId: fx.trip.id,
    boardingPointId: fx.boarding[0].id,
    droppingPointId: fx.dropping[0].id,
    passengers: seatIds.map((id, i) => passengerFor(id, i)),
    contactName: 'Contact Person',
    contactPhone: '9876500001',
    contactEmail: 'contact@example.test',
    ...extra,
  };
}

export async function lockSeats(api: Api, tripId: string, user: TestUser, seatIds: string[]) {
  const res = await api.post(`/trips/${tripId}/seats/lock`, user.token, { seatIds });
  if (res.status !== 201) throw new Error(`lock failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data;
}

/** lock → create booking; returns the booking DTO (PENDING). */
export async function holdAndBook(
  api: Api,
  fx: Fixture,
  user: TestUser,
  seatNos: SeatNo[],
  extra: Record<string, unknown> = {},
) {
  const seatIds = seatNos.map((n) => fx.seats[n]);
  await lockSeats(api, fx.trip.id, user, seatIds);
  const res = await api.post('/bookings', user.token, bookingBody(fx, seatIds, extra));
  if (res.status !== 201) throw new Error(`booking failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data as { id: string; pnr: string; status: string; fare: Record<string, number>; payment: unknown };
}

export async function createOrder(api: Api, user: TestUser, bookingId: string) {
  const res = await api.post('/payments/orders', user.token, { bookingId });
  if (res.status !== 201) throw new Error(`order failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data as { orderId: string; amount: number; bookingId: string; currency: string };
}

export function mockComplete(api: Api, user: TestUser, orderId: string, outcome: 'success' | 'failure' = 'success') {
  return api.post('/payments/mock/complete', user.token, { orderId, outcome });
}

/** Full happy-path payment: order → mock success. Returns the confirm result body. */
export async function pay(api: Api, user: TestUser, bookingId: string) {
  const order = await createOrder(api, user, bookingId);
  const res = await mockComplete(api, user, order.orderId);
  if (res.status !== 200) throw new Error(`pay failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data as { bookingId: string; status: string; alreadyConfirmed: boolean };
}

export function flattenSeatMap(map: { decks: { seats: any[] }[] }) {
  const out = new Map<string, any>();
  for (const deck of map.decks) for (const s of deck.seats) out.set(s.seatNumber, s);
  return out;
}
