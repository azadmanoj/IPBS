import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { ConfigEngine } from '../src/platform/config/config.engine';
import {
  Api,
  boot,
  createTrip,
  createUser,
  Fixture,
  futureDeparture,
  Harness,
  holdAndBook,
  lockSeats,
  mintToken,
  pay,
  resetAndSeed,
  SeatNo,
  TestUser,
} from './helpers/harness';

const patchCall = (api: Api, path: string, token: string, body: object) => api.call('patch', path, { token, body });

describe('Offline / walk-in / agent bookings – creation, payments, races', () => {
  let h: Harness;
  let api: Api;
  let fx: Fixture;
  let engine: ConfigEngine;
  const emitted: Array<{ name: string; payload: any }> = [];

  beforeAll(async () => {
    h = await boot();
    api = new Api(h.baseUrl);
    engine = h.app.get(ConfigEngine);
    const events = h.app.get(EventEmitter2);
    events.on('payment.recorded', (payload) => emitted.push({ name: 'payment.recorded', payload }));
    events.on('booking.confirmed', (payload) => emitted.push({ name: 'booking.confirmed', payload }));
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    emitted.length = 0;
    fx = await resetAndSeed(h.prisma);
    (engine as any).cache.clear();
  });

  /** Direct DB change of a GLOBAL configuration value; the engine cache is dropped so it applies immediately. */
  const setGlobal = async (key: string, value: unknown) => {
    const res = await h.prisma.platformConfiguration.updateMany({ where: { key, scopeType: 'GLOBAL' }, data: { value: value as never } });
    expect(res.count).toBe(1);
    (engine as any).cache.clear();
  };

  const platformOwnerId = async () => (await h.prisma.bus.findUniqueOrThrow({ where: { id: fx.bus.id } })).ownerId;

  const createStaff = async (prisma: PrismaClient, ownerId: string | null, roleName: string, email: string): Promise<TestUser> => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    const user = await prisma.user.create({
      data: { name: email.split('@')[0], email, passwordHash: await bcrypt.hash('Passw0rd1', 4), roleId: role.id, ...(ownerId ? { ownerStaff: { create: { ownerId, roleId: role.id } } } : {}) },
    });
    return { id: user.id, name: user.name, email, password: 'Passw0rd1', token: mintToken(user, roleName) };
  };

  const createOwner = async (code: string) => {
    const owner = await h.prisma.busOwner.create({ data: { code, type: 'BUSINESS', legalName: `${code} Travels`, displayName: `${code} Travels`, status: 'ACTIVE', verificationStatus: 'VERIFIED' } });
    const bus = await h.prisma.bus.create({
      data: { approvalStatus: 'APPROVED', ownerId: owner.id, registrationNumber: `MP09${code}01`, name: `${code} Coach`, busType: 'SLEEPER', isAc: true, seatLayoutId: fx.layout.id },
    });
    const trip = await createTrip(h.prisma, { busId: bus.id, routeId: fx.route.id, departureTime: futureDeparture(4, 9) });
    const staff = await createStaff(h.prisma, owner.id, 'BUS_OWNER', `owner-${code.toLowerCase()}@test.dev`);
    const seats = Object.fromEntries(trip.seats.map((s) => [s.seatNumber, s.id])) as Record<SeatNo, string>;
    return { owner, bus, trip, staff, seats };
  };

  const body = (seatNos: SeatNo[], extra: Record<string, unknown> = {}, seats: Record<SeatNo, string> = fx.seats, tripId = fx.trip.id) => ({
    tripId,
    seatIds: seatNos.map((n) => seats[n]),
    boardingPointId: fx.boarding[0].id,
    droppingPointId: fx.dropping[0].id,
    passengers: seatNos.map((_, i) => ({ name: `Passenger ${String.fromCharCode(65 + i)}`, age: 30 + i, gender: i % 2 ? 'FEMALE' : 'MALE' })),
    contact: { name: 'Walk In Person', phone: '9876511111' },
    source: 'WALK_IN',
    payment: { method: 'CASH', amount: 860 },
    ...extra,
  });
  const book = (token: string, b: object) => api.post('/admin/bookings', token, b);
  const seatRow = (n: SeatNo) => h.prisma.tripSeat.findUniqueOrThrow({ where: { id: fx.seats[n] } });

  describe('happy paths', () => {
    it('WALK_IN cash sale: server-side total, CONFIRMED, seat booked, payment row, events, walk-in customer', async () => {
      const res = await book(fx.admin.token, body(['L1']));
      expect(res.status).toBe(201);
      const b = res.body.data;
      expect(b).toMatchObject({ status: 'CONFIRMED', source: 'WALK_IN', amountPaid: 860, balanceDue: 0 });
      expect(b.fare).toMatchObject({ baseFare: 800, taxes: 40, convenienceFee: 20, totalAmount: 860 });
      expect(b.payments).toHaveLength(1);
      expect(b.payments[0]).toMatchObject({ method: 'CASH', kind: 'FULL', status: 'SUCCESS', amount: 860, provider: 'offline', recordedByUserId: fx.admin.id });
      expect(b.passengers[0]).toMatchObject({ seatNumber: 'L1', fare: 800 });

      expect(await seatRow('L1')).toMatchObject({ status: 'BOOKED', bookingId: b.id });
      const row = await h.prisma.booking.findUniqueOrThrow({ where: { id: b.id }, include: { user: true, priceSnapshot: true, payments: true, owner: true } });
      expect(row.confirmedAt).not.toBeNull();
      expect(row.agentUserId).toBe(fx.admin.id);
      expect(row.priceSnapshot?.totalAmount.toNumber()).toBe(860);
      expect(row.user.email).toBe(`walkin+${row.owner.code.toLowerCase()}@ipbs.local`);
      expect(row.user.isActive).toBe(false);
      expect(row.payments[0].providerOrderId).toMatch(/^offline_/);

      expect(emitted).toEqual(
        expect.arrayContaining([
          { name: 'payment.recorded', payload: { paymentId: row.payments[0].id } },
          { name: 'booking.confirmed', payload: { bookingId: b.id, paymentId: row.payments[0].id } },
        ]),
      );

      // A second walk-in reuses the same placeholder customer.
      const again = await book(fx.admin.token, body(['L2'], { contact: { name: 'Other Person', phone: '9876522222' } }));
      expect(again.status).toBe(201);
      expect((await h.prisma.booking.findUniqueOrThrow({ where: { id: again.body.data.id } })).userId).toBe(row.userId);
    });

    it('ignores any client price: extra amount fields are rejected and coupon discounts are computed server-side', async () => {
      const tampered = await book(fx.admin.token, { ...body(['L1']), totalAmount: 1 });
      expect(tampered.status).toBe(400);
      const res = await book(fx.admin.token, body(['L1', 'D1'], { source: 'ADMIN', couponCode: 'testpct', payment: { method: 'UPI', amount: 2193.5, reference: 'UTR123' } }));
      expect(res.status).toBe(201);
      expect(res.body.data.fare).toMatchObject({ baseFare: 2300, discount: 230, taxes: 103.5, convenienceFee: 20, totalAmount: 2193.5 });
      expect(res.body.data.source).toBe('ADMIN');
      expect(res.body.data.payments[0]).toMatchObject({ method: 'UPI', reference: 'UTR123' });
      expect((await h.prisma.coupon.findUniqueOrThrow({ where: { id: fx.coupon.id } })).usedCount).toBe(1);
    });

    it('AGENT booking records the agent; customers, other owners’ staff and non-AGENT sources are refused', async () => {
      const agent = await createStaff(h.prisma, await platformOwnerId(), 'OPERATIONS_MANAGER', 'agent@test.dev');
      const own = await book(agent.token, body(['L1'], { source: 'AGENT', agentUserId: agent.id }));
      expect(own.status).toBe(201);
      expect(own.body.data.agentUserId).toBe(agent.id);

      const byAdmin = await book(fx.admin.token, body(['L2'], { source: 'AGENT', agentUserId: agent.id }));
      expect(byAdmin.status).toBe(201);
      expect(byAdmin.body.data.agentUserId).toBe(agent.id);

      const notAgent = await book(fx.admin.token, body(['L3'], { source: 'AGENT', agentUserId: fx.customer.id }));
      expect(notAgent.status).toBe(400);
      expect(notAgent.body.error.code).toBe('INVALID_AGENT');
      const wrongSource = await book(fx.admin.token, body(['L3'], { source: 'OFFLINE', agentUserId: agent.id }));
      expect(wrongSource.body.error.code).toBe('AGENT_NOT_ALLOWED');
    });

    it('attaches the sale to an existing customer matched by phone, who then sees it under "my bookings"', async () => {
      const res = await book(fx.admin.token, body(['L3'], { contact: { name: 'Test Customer', phone: '9876543210' } }));
      expect(res.status).toBe(201);
      expect((await h.prisma.booking.findUniqueOrThrow({ where: { id: res.body.data.id } })).userId).toBe(fx.customer.id);
      const mine = await api.get('/bookings/my', fx.customer.token);
      expect(mine.body.data.map((x: { id: string }) => x.id)).toContain(res.body.data.id);
    });

    it('validates input: source, seat/passenger mapping, boarding points and passenger age', async () => {
      expect((await book(fx.admin.token, body(['L1'], { source: 'ONLINE' }))).status).toBe(400);
      expect((await book(fx.admin.token, { ...body(['L1']), passengers: [] })).status).toBe(400);
      const mismatch = body(['L1']);
      mismatch.passengers = [{ ...mismatch.passengers[0], seatId: fx.seats.L2 } as never];
      expect((await book(fx.admin.token, mismatch)).status).toBe(400);
      expect((await book(fx.admin.token, body(['L1'], { boardingPointId: fx.reverseBoarding.id }))).status).toBe(400);
      expect((await book(fx.admin.token, body(['L1'], { passengers: [{ name: 'Old Person', age: 200, gender: 'MALE' }] }))).status).toBe(400);
      const underAge = await book(fx.admin.token, body(['L1'], { passengers: [{ name: 'Tiny Person', age: 0, gender: 'MALE' }] }));
      expect(underAge.body.error.code).toBe('INVALID_AGE');
      expect(await h.prisma.booking.count()).toBe(0);
    });

    it('requires bookings.create', async () => {
      const conductor = await createStaff(h.prisma, await platformOwnerId(), 'CONDUCTOR', 'cond0@test.dev');
      expect((await book(conductor.token, body(['L1']))).status).toBe(403);
      expect((await book(fx.customer.token, body(['L1']))).status).toBe(403);
      expect((await api.post('/admin/bookings', undefined, body(['L1']))).status).toBe(401);
    });
  });

  describe('payment rules (configuration driven)', () => {
    it('rejects overpayment and partial payments while partial payment is disabled; nothing is persisted', async () => {
      const over = await book(fx.admin.token, body(['L1'], { payment: { method: 'CASH', amount: 861 } }));
      expect(over.status).toBe(422);
      expect(over.body.error.code).toBe('OVERPAYMENT');
      const partial = await book(fx.admin.token, body(['L1'], { payment: { method: 'CASH', amount: 500 } }));
      expect(partial.status).toBe(422);
      expect(partial.body.error.code).toBe('PARTIAL_PAYMENT_NOT_ALLOWED');
      expect((await seatRow('L1')).status).toBe('AVAILABLE');
      expect(await h.prisma.booking.count()).toBe(0);
      expect(await h.prisma.payment.count()).toBe(0);
    });

    it('accepts a partial payment at/above the configured minimum and exposes the balance due', async () => {
      await setGlobal('booking.allow_partial_payment', true);
      await setGlobal('booking.partial_payment_min_percent', 50);
      const low = await book(fx.admin.token, body(['L1'], { payment: { method: 'CASH', amount: 429 } }));
      expect(low.status).toBe(422);
      expect(low.body.error.code).toBe('PAYMENT_BELOW_MINIMUM');
      expect(low.body.error.details.minimumAmount).toBe(430);

      const ok = await book(fx.admin.token, body(['L1'], { payment: { method: 'CASH', amount: 430 } }));
      expect(ok.status).toBe(201);
      expect(ok.body.data).toMatchObject({ status: 'CONFIRMED', amountPaid: 430, balanceDue: 430 });
      expect(ok.body.data.payments[0].kind).toBe('PARTIAL');
      expect((await seatRow('L1')).status).toBe('BOOKED');

      const mismatch = await book(fx.admin.token, body(['L2'], { payment: { method: 'CASH', amount: 860, kind: 'PARTIAL' } }));
      expect(mismatch.body.error.code).toBe('PAYMENT_KIND_MISMATCH');
    });

    it('rejects disabled sources and payment methods', async () => {
      await setGlobal('booking.allowed_sources', ['ONLINE', 'ADMIN']);
      const off = await book(fx.admin.token, body(['L1'], { source: 'OFFLINE' }));
      expect(off.status).toBe(403);
      expect(off.body.error.code).toBe('SOURCE_DISABLED');
      expect((await book(fx.admin.token, body(['L1'], { source: 'ADMIN' }))).status).toBe(201);

      await setGlobal('payment.enabled_methods', ['ONLINE', 'CASH']);
      const upi = await book(fx.admin.token, body(['L2'], { source: 'ADMIN', payment: { method: 'UPI', amount: 860 } }));
      expect(upi.status).toBe(422);
      expect(upi.body.error.code).toBe('PAYMENT_METHOD_DISABLED');
      expect((await seatRow('L2')).status).toBe('AVAILABLE');
    });

    it('refuses to sell seats of a trip that has departed', async () => {
      await h.prisma.trip.update({ where: { id: fx.trip.id }, data: { departureTime: new Date(Date.now() - 3_600_000) } });
      const res = await book(fx.admin.token, body(['L1']));
      expect(res.status).toBe(410);
      expect(res.body.error.code).toBe('TRIP_DEPARTED');
    });
  });

  describe('seat safety across channels', () => {
    it('SEAT_UNAVAILABLE lists booked, blocked and live-held seats; lapsed holds can be taken over', async () => {
      expect((await book(fx.admin.token, body(['L1']))).status).toBe(201);
      await h.prisma.tripSeat.update({ where: { id: fx.seats.L2 }, data: { status: 'BLOCKED', blockReason: 'x' } });
      await lockSeats(api, fx.trip.id, fx.customer, [fx.seats.L3]);

      const res = await book(fx.admin.token, body(['L1', 'L2', 'L3'], { payment: { method: 'CASH', amount: 2540 } }));
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SEAT_UNAVAILABLE');
      expect(res.body.error.details.unavailable.sort()).toEqual(['L1', 'L2', 'L3']);

      await h.prisma.tripSeat.update({ where: { id: fx.seats.L3 }, data: { lockExpiresAt: new Date(Date.now() - 1000) } });
      const take = await book(fx.admin.token, body(['L3']));
      expect(take.status).toBe(201);
      expect(await seatRow('L3')).toMatchObject({ status: 'BOOKED', lockedByUserId: null });
    });

    it('a live online hold wins over an offline sale; the offline sale wins once the hold lapses', async () => {
      const pending = await holdAndBook(api, fx, fx.customer, ['L1']);
      const blocked = await book(fx.admin.token, body(['L1']));
      expect(blocked.status).toBe(409);
      await h.prisma.tripSeat.update({ where: { id: fx.seats.L1 }, data: { lockExpiresAt: new Date(Date.now() - 1000) } });
      const won = await book(fx.admin.token, body(['L1']));
      expect(won.status).toBe(201);
      expect((await seatRow('L1')).bookingId).toBe(won.body.data.id);
      expect(pending.id).not.toBe(won.body.data.id);
    });

    it.each([['L1'], ['L2'], ['L3'], ['D1']] as const)(
      'race on %s: offline vs online lock vs second offline ⇒ exactly one winner',
      async (seatNo) => {
        const racer = await createUser(h.prisma, { name: 'Online Racer' });
        const amount = seatNo === 'D1' ? 1595 : 860;
        const results = await Promise.all([
          book(fx.admin.token, body([seatNo], { payment: { method: 'CASH', amount } })),
          book(fx.admin.token, body([seatNo], { source: 'OFFLINE', contact: { name: 'Second Buyer', phone: '9876533333' }, payment: { method: 'CASH', amount } })),
          api.post(`/trips/${fx.trip.id}/seats/lock`, racer.token, { seatIds: [fx.seats[seatNo]] }),
        ]);
        expect(results.filter((r) => r.status === 201)).toHaveLength(1);
        for (const r of results.filter((x) => x.status !== 201)) {
          expect(r.status).toBe(409);
          expect(r.body.error.code).toBe('SEAT_UNAVAILABLE');
        }
        const seat = await seatRow(seatNo);
        const offlineWinners = results.slice(0, 2).filter((r) => r.status === 201);
        if (offlineWinners.length) {
          expect(seat).toMatchObject({ status: 'BOOKED', bookingId: offlineWinners[0].body.data.id });
        } else {
          expect(seat).toMatchObject({ status: 'LOCKED', lockedByUserId: racer.id });
        }
        expect(await h.prisma.booking.count({ where: { status: 'CONFIRMED' } })).toBe(offlineWinners.length);
      },
    );

    it('overlapping multi-seat sales never share a seat (all-or-nothing)', async () => {
      const results = await Promise.all([
        book(fx.admin.token, body(['L1', 'L2'], { payment: { method: 'CASH', amount: 1700 } })),
        book(fx.admin.token, body(['L2', 'L3'], { payment: { method: 'CASH', amount: 1700 } })),
        book(fx.admin.token, body(['L2'], { payment: { method: 'CASH', amount: 860 } })),
      ]);
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      const booked = await h.prisma.tripSeat.findMany({ where: { status: 'BOOKED' } });
      const confirmed = await h.prisma.booking.findMany({ where: { status: 'CONFIRMED' }, include: { passengers: true } });
      expect(confirmed).toHaveLength(1);
      expect(booked.map((s) => s.id).sort()).toEqual(confirmed[0].passengers.map((p) => p.tripSeatId).sort());
    });

    it('concurrent offline sales of different seats all succeed', async () => {
      const results = await Promise.all((['L1', 'L2', 'L3'] as SeatNo[]).map((n) => book(fx.admin.token, body([n], { contact: { name: 'Buyer', phone: '9876544444' } }))));
      expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
      expect(new Set(results.map((r) => r.body.data.pnr)).size).toBe(3);
    });
  });

  describe('balance payments', () => {
    const partialBooking = async () => {
      await setGlobal('booking.allow_partial_payment', true);
      const res = await book(fx.admin.token, body(['L1'], { payment: { method: 'CASH', amount: 430 } }));
      expect(res.status).toBe(201);
      return res.body.data as { id: string };
    };
    const payBalance = (id: string, b: object, token = fx.admin.token) => api.post(`/admin/bookings/${id}/payments`, token, b);

    it('records BALANCE payments until fully paid, then rejects further payments', async () => {
      const bk = await partialBooking();
      const first = await payBalance(bk.id, { method: 'UPI', amount: 200, reference: 'TXN1' });
      expect(first.status).toBe(201);
      expect(first.body.data).toMatchObject({ amountPaid: 630, balanceDue: 230, replayed: false });
      expect(first.body.data.payment).toMatchObject({ kind: 'BALANCE', method: 'UPI', reference: 'TXN1' });

      const over = await payBalance(bk.id, { method: 'CASH', amount: 230.01 });
      expect(over.status).toBe(422);
      expect(over.body.error.code).toBe('OVERPAYMENT');
      expect(over.body.error.details.balanceDue).toBe(230);

      const last = await payBalance(bk.id, { method: 'CASH', amount: 230 });
      expect(last.body.data).toMatchObject({ amountPaid: 860, balanceDue: 0 });
      const done = await payBalance(bk.id, { method: 'CASH', amount: 1 });
      expect(done.status).toBe(422);
      expect(done.body.error.code).toBe('ALREADY_PAID');

      const list = await api.get(`/admin/bookings/${bk.id}/payments`, fx.admin.token);
      expect(list.body.data).toMatchObject({ totalAmount: 860, amountPaid: 860, balanceDue: 0 });
      expect(list.body.data.payments.map((p: { kind: string }) => p.kind).sort()).toEqual(['BALANCE', 'BALANCE', 'PARTIAL']);
      expect(emitted.filter((e) => e.name === 'payment.recorded')).toHaveLength(3);
      expect(emitted.filter((e) => e.name === 'booking.confirmed')).toHaveLength(1);
    });

    it('idempotency key: retries replay the original payment; reuse with different data conflicts', async () => {
      const bk = await partialBooking();
      const key = 'idem-key-0001';
      const a = await payBalance(bk.id, { method: 'CASH', amount: 100, idempotencyKey: key });
      const b = await payBalance(bk.id, { method: 'CASH', amount: 100, idempotencyKey: key });
      expect([a.status, b.status]).toEqual([201, 201]);
      expect(b.body.data.replayed).toBe(true);
      expect(b.body.data.payment.id).toBe(a.body.data.payment.id);
      expect(b.body.data.amountPaid).toBe(530);
      const reused = await payBalance(bk.id, { method: 'CASH', amount: 150, idempotencyKey: key });
      expect(reused.status).toBe(409);
      expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await h.prisma.payment.count({ where: { bookingId: bk.id } })).toBe(2);
    });

    it('concurrent duplicate requests with one idempotency key record exactly one payment', async () => {
      const bk = await partialBooking();
      const results = await Promise.all(Array.from({ length: 8 }, () => payBalance(bk.id, { method: 'CASH', amount: 100, idempotencyKey: 'dup-key-12345' })));
      expect(results.every((r) => r.status === 201)).toBe(true);
      expect(results.filter((r) => r.body.data.replayed === false)).toHaveLength(1);
      const row = await h.prisma.booking.findUniqueOrThrow({ where: { id: bk.id } });
      expect(row.amountPaid.toNumber()).toBe(530);
      expect(await h.prisma.payment.count({ where: { bookingId: bk.id, kind: 'BALANCE' } })).toBe(1);
      expect(emitted.filter((e) => e.name === 'payment.recorded')).toHaveLength(2);
    });

    it('concurrent distinct payments can never overpay the booking', async () => {
      const bk = await partialBooking(); // balance 430
      const results = await Promise.all(Array.from({ length: 6 }, () => payBalance(bk.id, { method: 'CASH', amount: 100 })));
      expect(results.filter((r) => r.status === 201)).toHaveLength(4);
      expect(results.filter((r) => r.status === 422)).toHaveLength(2);
      const row = await h.prisma.booking.findUniqueOrThrow({ where: { id: bk.id } });
      expect(row.amountPaid.toNumber()).toBe(830);
      const sum = await h.prisma.payment.aggregate({ where: { bookingId: bk.id, status: 'SUCCESS' }, _sum: { amount: true } });
      expect(sum._sum.amount?.toNumber()).toBe(830);
    });

    it('rejects disabled methods, non-confirmed bookings, customers and missing permission', async () => {
      const bk = await partialBooking();
      await setGlobal('payment.enabled_methods', ['ONLINE', 'CASH']);
      const upi = await payBalance(bk.id, { method: 'UPI', amount: 10 });
      expect(upi.body.error.code).toBe('PAYMENT_METHOD_DISABLED');
      expect((await payBalance(bk.id, { method: 'CASH', amount: 10 }, fx.customer.token)).status).toBe(403);
      const conductor = await createStaff(h.prisma, await platformOwnerId(), 'CONDUCTOR', 'cond@test.dev');
      expect((await payBalance(bk.id, { method: 'CASH', amount: 10 }, conductor.token)).status).toBe(403);

      await h.prisma.booking.update({ where: { id: bk.id }, data: { status: 'CANCELLED' } });
      const cancelled = await payBalance(bk.id, { method: 'CASH', amount: 10 });
      expect(cancelled.status).toBe(409);
      expect(cancelled.body.error.code).toBe('BOOKING_NOT_PAYABLE');
    });

    it('an online booking is already fully paid and takes no offline payments', async () => {
      const online = await holdAndBook(api, fx, fx.customer, ['L2']);
      await pay(api, fx.customer, online.id);
      const res = await payBalance(online.id, { method: 'CASH', amount: 10 });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('ALREADY_PAID');
    });
  });

  describe('owner isolation', () => {
    it('owner staff sell only their own trips; another owner’s staff are refused everywhere', async () => {
      const a = await createOwner('OWNA');
      const b = await createOwner('OWNB');

      const sale = await book(a.staff.token, body(['L1'], {}, a.seats, a.trip.id));
      expect(sale.status).toBe(201);
      const bookingId = sale.body.data.id;
      const row = await h.prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { user: true, passengers: true } });
      expect(row.ownerId).toBe(a.owner.id);
      expect(row.user.email).toBe('walkin+owna@ipbs.local');

      const attempt = await book(b.staff.token, body(['L2'], {}, a.seats, a.trip.id));
      expect(attempt.status).toBe(403);
      expect(attempt.body.error.code).toBe('OWNER_ISOLATION');
      expect((await h.prisma.tripSeat.findUniqueOrThrow({ where: { id: a.seats.L2 } })).status).toBe('AVAILABLE');

      expect((await api.post(`/admin/bookings/${bookingId}/payments`, b.staff.token, { method: 'CASH', amount: 1 })).status).toBe(403);
      expect((await api.get(`/admin/bookings/${bookingId}/payments`, b.staff.token)).status).toBe(403);
      expect((await patchCall(api, `/admin/bookings/${bookingId}/contact`, b.staff.token, { name: 'Hacker' })).status).toBe(403);
      expect((await patchCall(api, `/admin/bookings/${bookingId}/passengers`, b.staff.token, { passengers: [{ passengerId: row.passengers[0].id, name: 'Hacker' }] })).status).toBe(403);
      expect((await api.get(`/admin/trips/${a.trip.id}/manifest`, b.staff.token)).status).toBe(403);

      const agentOfB = await book(a.staff.token, body(['L3'], { source: 'AGENT', agentUserId: b.staff.id }, a.seats, a.trip.id));
      expect(agentOfB.body.error.code).toBe('INVALID_AGENT');

      // owner A cannot sell owner B's trip either, and the platform admin can sell both
      expect((await book(a.staff.token, body(['L1'], {}, b.seats, b.trip.id))).status).toBe(403);
      expect((await book(fx.admin.token, body(['L1'], {}, b.seats, b.trip.id))).status).toBe(201);
    });
  });
});
