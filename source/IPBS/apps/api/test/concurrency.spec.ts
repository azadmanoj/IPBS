import { BookingsService } from '../src/bookings/bookings.service';
import { SeatsService } from '../src/seats/seats.service';
import {
  Api,
  boot,
  createOrder,
  createUser,
  Fixture,
  Harness,
  holdAndBook,
  mockComplete,
  pay,
  resetAndSeed,
  SeatNo,
  TestUser,
  bookingBody,
} from './helpers/harness';

describe('Concurrency', () => {
  let h: Harness;
  let api: Api;
  let fx: Fixture;

  beforeAll(async () => {
    h = await boot();
    api = new Api(h.baseUrl);
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
  });

  const makeUsers = (n: number) => Promise.all(Array.from({ length: n }, (_, i) => createUser(h.prisma, { name: `Racer ${i}` })));
  const lock = (user: TestUser, seatNos: SeatNo[]) =>
    api.post(`/trips/${fx.trip.id}/seats/lock`, user.token, { seatIds: seatNos.map((n) => fx.seats[n]) });
  const resetSeats = () =>
    h.prisma.tripSeat.updateMany({ data: { status: 'AVAILABLE', lockedByUserId: null, lockExpiresAt: null, bookingId: null } });

  describe('seat locking', () => {
    it('10 users racing for the SAME seat → exactly one 201, nine 409 SEAT_UNAVAILABLE', async () => {
      const users = await makeUsers(10);
      const results = await Promise.all(users.map((u) => lock(u, ['L1'])));

      const winners = results.map((r, i) => ({ r, u: users[i] })).filter((x) => x.r.status === 201);
      expect(winners).toHaveLength(1);
      const losers = results.filter((r) => r.status !== 201);
      expect(losers).toHaveLength(9);
      for (const r of losers) {
        expect(r.status).toBe(409);
        expect(r.body.error.code).toBe('SEAT_UNAVAILABLE');
      }
      const seat = await h.prisma.tripSeat.findUniqueOrThrow({ where: { id: fx.seats.L1 } });
      expect(seat).toMatchObject({ status: 'LOCKED', lockedByUserId: winners[0].u.id });
      expect(await h.prisma.tripSeat.count({ where: { status: 'LOCKED' } })).toBe(1);
    });

    it('repeated rounds of the same race never produce two holders', async () => {
      const users = await makeUsers(8);
      for (let round = 0; round < 5; round++) {
        await resetSeats();
        const results = await Promise.all(users.map((u) => lock(u, ['D1'])));
        expect(results.filter((r) => r.status === 201)).toHaveLength(1);
        expect(results.filter((r) => r.status === 409)).toHaveLength(7);
      }
    });

    it('overlapping multi-seat requests (A: L1+L2, B: L2+L3) never double-hold a seat', async () => {
      const [a, b] = await makeUsers(2);
      for (let round = 0; round < 8; round++) {
        await resetSeats();
        const [ra, rb] = await Promise.all([lock(a, ['L1', 'L2']), lock(b, ['L2', 'L3'])]);
        const statuses = [ra.status, rb.status];
        expect(statuses.filter((s) => s === 201).length).toBeLessThanOrEqual(1);
        for (const r of [ra, rb]) expect([201, 409]).toContain(r.status);

        const seats = await h.prisma.tripSeat.findMany({ where: { status: 'LOCKED' } });
        const owners = new Set(seats.map((s) => s.lockedByUserId));
        expect(owners.size).toBeLessThanOrEqual(1); // all-or-nothing: one winner holds its whole set
        if (ra.status === 201) expect(seats.map((s) => s.seatNumber).sort()).toEqual(['L1', 'L2']);
        else if (rb.status === 201) expect(seats.map((s) => s.seatNumber).sort()).toEqual(['L2', 'L3']);
        else expect(seats).toHaveLength(0);
      }
    });

    it('a ring of three overlapping requests yields at most one winner', async () => {
      const [a, b, c] = await makeUsers(3);
      for (let round = 0; round < 5; round++) {
        await resetSeats();
        const rs = await Promise.all([lock(a, ['L1', 'L2']), lock(b, ['L2', 'L3']), lock(c, ['L3', 'L1'])]);
        expect(rs.filter((r) => r.status === 201).length).toBeLessThanOrEqual(1);
        for (const r of rs) expect([201, 409]).toContain(r.status);
        const seats = await h.prisma.tripSeat.findMany({ where: { status: 'LOCKED' } });
        expect(new Set(seats.map((s) => s.lockedByUserId)).size).toBeLessThanOrEqual(1);
        expect(seats.length).toBeLessThanOrEqual(2);
      }
    });

    it('disjoint requests do not interfere with each other', async () => {
      const [a, b, c] = await makeUsers(3);
      const rs = await Promise.all([lock(a, ['L1']), lock(b, ['L2']), lock(c, ['L3', 'D1'])]);
      expect(rs.map((r) => r.status)).toEqual([201, 201, 201]);
      expect(await h.prisma.tripSeat.count({ where: { status: 'LOCKED' } })).toBe(4);
    });

    it('a lapsed hold is contested fairly: one of many racers takes it', async () => {
      const [owner, ...racers] = await makeUsers(6);
      await h.prisma.tripSeat.update({
        where: { id: fx.seats.L1 },
        data: { status: 'LOCKED', lockedByUserId: owner.id, lockExpiresAt: new Date(Date.now() - 1000) },
      });
      const rs = await Promise.all(racers.map((u) => lock(u, ['L1'])));
      expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409)).toHaveLength(4);
    });
  });

  describe('end-to-end race for one seat', () => {
    it('6 users run lock → book → pay for the same seat: exactly one confirmed booking owns it', async () => {
      const users = await makeUsers(6);
      const outcomes = await Promise.all(
        users.map(async (u) => {
          const l = await lock(u, ['L1']);
          if (l.status !== 201) return { user: u, stage: 'lock', status: l.status };
          const b = await api.post('/bookings', u.token, bookingBody(fx, [fx.seats.L1]));
          if (b.status !== 201) return { user: u, stage: 'book', status: b.status };
          const p = await pay(api, u, b.body.data.id);
          return { user: u, stage: 'paid', status: p.status, bookingId: b.body.data.id };
        }),
      );
      const paid = outcomes.filter((o) => o.stage === 'paid');
      expect(paid).toHaveLength(1);
      expect(paid[0].status).toBe('CONFIRMED');
      expect(outcomes.filter((o) => o.stage === 'lock' && o.status === 409)).toHaveLength(5);

      expect(await h.prisma.booking.count()).toBe(1);
      const seat = await h.prisma.tripSeat.findUniqueOrThrow({ where: { id: fx.seats.L1 } });
      expect(seat).toMatchObject({ status: 'BOOKED', bookingId: paid[0].bookingId });
    });
  });

  describe('payment confirmation', () => {
    it('5 concurrent successful mock payments for one booking confirm it exactly once', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1', 'D1'], { couponCode: 'TESTPCT' });
      const { orderId } = await createOrder(api, fx.customer, b.id);

      const results = await Promise.all(Array.from({ length: 5 }, () => mockComplete(api, fx.customer, orderId)));
      for (const r of results) {
        expect(r.status).toBe(200);
        expect(r.body.data).toMatchObject({ bookingId: b.id, status: 'CONFIRMED' });
      }
      expect(results.filter((r) => r.body.data.alreadyConfirmed === false)).toHaveLength(1);
      expect(results.filter((r) => r.body.data.alreadyConfirmed === true)).toHaveLength(4);

      const row = await h.prisma.booking.findUniqueOrThrow({ where: { id: b.id } });
      expect(row.status).toBe('CONFIRMED');
      expect((await h.prisma.coupon.findUniqueOrThrow({ where: { id: fx.coupon.id } })).usedCount).toBe(1);

      const seats = await h.prisma.tripSeat.findMany({ where: { tripId: fx.trip.id, status: 'BOOKED' } });
      expect(seats.map((s) => s.seatNumber).sort()).toEqual(['D1', 'L1']);
      // exactly one booking owns each seat
      const owners = await h.prisma.tripSeat.groupBy({ by: ['bookingId'], where: { bookingId: { not: null } }, _count: { _all: true } });
      expect(owners).toEqual([{ bookingId: b.id, _count: { _all: 2 } }]);
      expect(await h.prisma.passenger.count({ where: { bookingId: b.id } })).toBe(2);

      expect(await h.prisma.payment.count({ where: { bookingId: b.id, status: 'SUCCESS' } })).toBe(1);
      expect(await h.prisma.payment.count({ where: { bookingId: b.id } })).toBe(1);
      expect(await h.prisma.refund.count()).toBe(0);
      expect(await h.prisma.notification.count({ where: { userId: fx.customer.id, title: 'Booking confirmed' } })).toBe(1);
    });

    it('simultaneous payments by two users for a lapsed hold vs. its new holder: one confirmed, the other refunded', async () => {
      const original = await holdAndBook(api, fx, fx.customer, ['L1']);
      const originalOrder = await createOrder(api, fx.customer, original.id);
      const past = new Date(Date.now() - 60_000);
      await h.prisma.booking.update({ where: { id: original.id }, data: { lockExpiresAt: past } });
      await h.prisma.tripSeat.updateMany({ where: { bookingId: original.id }, data: { lockExpiresAt: past } });

      const rival = await createUser(h.prisma);
      const rivalBooking = await holdAndBook(api, fx, rival, ['L1']);
      const rivalOrder = await createOrder(api, rival, rivalBooking.id);

      const [late, current] = await Promise.all([
        mockComplete(api, fx.customer, originalOrder.orderId),
        mockComplete(api, rival, rivalOrder.orderId),
      ]);
      expect(late.body.data.status).toBe('REFUND_INITIATED');
      expect(current.body.data.status).toBe('CONFIRMED');

      expect((await h.prisma.booking.findUniqueOrThrow({ where: { id: original.id } })).status).toBe('EXPIRED');
      expect((await h.prisma.booking.findUniqueOrThrow({ where: { id: rivalBooking.id } })).status).toBe('CONFIRMED');
      const seat = await h.prisma.tripSeat.findUniqueOrThrow({ where: { id: fx.seats.L1 } });
      expect(seat).toMatchObject({ status: 'BOOKED', bookingId: rivalBooking.id });
      expect(await h.prisma.refund.count({ where: { bookingId: original.id, status: 'PROCESSED' } })).toBe(1);
      expect(await h.prisma.refund.count({ where: { bookingId: rivalBooking.id } })).toBe(0);
    });

    it('the sweeper running during a payment never double-books or loses the seat', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L2']);
      const { orderId } = await createOrder(api, fx.customer, b.id);
      const past = new Date(Date.now() - 60_000);
      await h.prisma.booking.update({ where: { id: b.id }, data: { lockExpiresAt: past } });
      await h.prisma.tripSeat.updateMany({ where: { bookingId: b.id }, data: { lockExpiresAt: past } });

      const bookings = h.app.get(BookingsService);
      const seats = h.app.get(SeatsService);
      const [pay1] = await Promise.all([
        mockComplete(api, fx.customer, orderId),
        bookings.expirePendingBookings(),
        seats.releaseExpiredLocks(),
      ]);
      expect(pay1.status).toBe(200);
      expect(['CONFIRMED', 'REFUND_INITIATED']).toContain(pay1.body.data.status);

      const row = await h.prisma.booking.findUniqueOrThrow({ where: { id: b.id } });
      const seat = await h.prisma.tripSeat.findUniqueOrThrow({ where: { id: fx.seats.L2 } });
      const refunds = await h.prisma.refund.count({ where: { bookingId: b.id } });
      // Whatever interleaving happened, state must be coherent: paid ⇒ seat booked, or refunded ⇒ not booked.
      if (row.status === 'CONFIRMED') {
        expect(seat).toMatchObject({ status: 'BOOKED', bookingId: b.id });
        expect(refunds).toBe(0);
      } else {
        expect(row.status).toBe('EXPIRED');
        expect(seat.status).not.toBe('BOOKED');
        expect(refunds).toBe(1);
      }
    });
  });
});
