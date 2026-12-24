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
  lockSeats,
  pay,
  resetAndSeed,
  SeatNo,
} from './helpers/harness';

describe('Cancellation, refunds & expiry sweeps', () => {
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

  const customerCancel = (id: string, token = fx.customer.token, body: object = {}) => api.post(`/bookings/${id}/cancel`, token, body);
  const adminCancel = (id: string, body: object = {}, token = fx.admin.token) => api.post(`/admin/bookings/${id}/cancel`, token, body);
  const booking = (id: string) => h.prisma.booking.findUniqueOrThrow({ where: { id } });
  const seatRows = (...nos: SeatNo[]) => h.prisma.tripSeat.findMany({ where: { id: { in: nos.map((n) => fx.seats[n]) } } });
  const confirmed = async (nos: SeatNo[], extra: Record<string, unknown> = {}) => {
    const b = await holdAndBook(api, fx, fx.customer, nos, extra);
    await pay(api, fx.customer, b.id);
    return b;
  };
  const setDeparture = (hoursFromNow: number) =>
    h.prisma.trip.update({
      where: { id: fx.trip.id },
      data: {
        departureTime: new Date(Date.now() + hoursFromNow * 3_600_000),
        arrivalTime: new Date(Date.now() + (hoursFromNow + 10) * 3_600_000),
      },
    });

  describe('customer cancellation', () => {
    it('cancelling a PENDING booking frees the seats immediately; cancelling again → 400', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1', 'L2']);
      const res = await customerCancel(b.id);
      expect(res.status).toBe(201);
      expect(res.body.data.status).toBe('CANCELLED');

      expect((await booking(b.id)).status).toBe('CANCELLED');
      for (const s of await seatRows('L1', 'L2')) {
        expect(s).toMatchObject({ status: 'AVAILABLE', bookingId: null, lockedByUserId: null, lockExpiresAt: null });
      }
      expect(await h.prisma.refund.count()).toBe(0);

      const again = await customerCancel(b.id);
      expect(again.status).toBe(400);
      expect(again.body.error.code).toBe('NOT_CANCELLABLE');

      // The freed seat is immediately bookable by someone else.
      const other = await createUser(h.prisma);
      await lockSeats(api, fx.trip.id, other, [fx.seats.L1]);
      const tab = await api.get('/bookings/my', fx.customer.token, { tab: 'cancelled' });
      expect(tab.body.data.map((x: any) => x.id)).toEqual([b.id]);
      expect((await api.get('/bookings/my', fx.customer.token, { tab: 'upcoming' })).body.data).toEqual([]);
    });

    it("cannot cancel someone else's booking, and needs auth", async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      const other = await createUser(h.prisma);
      expect((await customerCancel(b.id, other.token)).status).toBe(404);
      expect((await api.post(`/bookings/${b.id}/cancel`, undefined, {})).status).toBe(401);
      expect((await booking(b.id)).status).toBe('PENDING');
    });

    it('requesting cancellation of a CONFIRMED booking → CANCELLATION_REQUESTED, seats stay BOOKED', async () => {
      const b = await confirmed(['L1', 'D1']);
      const res = await customerCancel(b.id, fx.customer.token, { reason: 'Change of plans' });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ status: 'CANCELLATION_REQUESTED', cancellationReason: 'Change of plans' });

      const row = await booking(b.id);
      expect(row.status).toBe('CANCELLATION_REQUESTED');
      for (const s of await seatRows('L1', 'D1')) expect(s).toMatchObject({ status: 'BOOKED', bookingId: b.id });
      expect(await h.prisma.refund.count()).toBe(0);
      expect(await h.prisma.notification.count({ where: { userId: null, title: 'Cancellation request' } })).toBe(1);

      // Repeating the request is idempotent (no duplicate admin notification, no state change).
      const again = await customerCancel(b.id);
      expect(again.status).toBe(201);
      expect(again.body.data.status).toBe('CANCELLATION_REQUESTED');
      expect(await h.prisma.notification.count({ where: { userId: null, title: 'Cancellation request' } })).toBe(1);

      expect((await api.get('/bookings/my', fx.customer.token, { tab: 'upcoming' })).body.data[0].status).toBe('CANCELLATION_REQUESTED');
      expect((await api.get('/admin/dashboard', fx.admin.token)).body.data.pendingCancellations).toBe(1);
    });

    it('cannot cancel a confirmed booking after the bus has departed', async () => {
      const b = await confirmed(['L1']);
      await setDeparture(-1);
      const res = await customerCancel(b.id);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('TRIP_DEPARTED');
      expect((await booking(b.id)).status).toBe('CONFIRMED');
    });

    it('cannot cancel EXPIRED / CANCELLED bookings', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      await h.prisma.booking.update({ where: { id: b.id }, data: { status: 'EXPIRED' } });
      expect((await customerCancel(b.id)).status).toBe(400);
    });
  });

  describe('admin cancellation & refunds', () => {
    it('approving a request → CANCELLED, seats released, Refund = 90% of the paid amount (departure > 24h)', async () => {
      const b = await confirmed(['L1']);
      await customerCancel(b.id);
      const res = await adminCancel(b.id, { reason: 'Approved' });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ status: 'CANCELLED', refund: { amount: 774, status: 'PROCESSED' } });

      expect((await booking(b.id)).status).toBe('CANCELLED');
      const [seat] = await seatRows('L1');
      expect(seat).toMatchObject({ status: 'AVAILABLE', bookingId: null, lockedByUserId: null });

      const payment = await h.prisma.payment.findFirstOrThrow({ where: { bookingId: b.id } });
      const refunds = await h.prisma.refund.findMany({ where: { bookingId: b.id } });
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({ paymentId: payment.id, status: 'PROCESSED', reason: 'Approved' });
      expect(Number(refunds[0].amount)).toBe(774); // 860 × 90%
      expect(refunds[0].providerRefundId).toMatch(/^rfnd_mock_/);
      expect(payment.status).toBe('SUCCESS'); // partial refund keeps the payment SUCCESS
      expect(await h.prisma.notification.count({ where: { userId: fx.customer.id, title: 'Booking cancelled' } })).toBe(1);

      // seat can be sold again
      const other = await createUser(h.prisma);
      expect((await h.prisma.tripSeat.findUniqueOrThrow({ where: { id: fx.seats.L1 } })).status).toBe('AVAILABLE');
      await lockSeats(api, fx.trip.id, other, [fx.seats.L1]);
    });

    it('refundPercent override (100) refunds everything and marks the payment REFUNDED', async () => {
      const b = await confirmed(['L1', 'D1'], { couponCode: 'TESTPCT' });
      const res = await adminCancel(b.id, { refundPercent: 100 });
      expect(res.status).toBe(201);
      expect(res.body.data.refund.amount).toBe(2193.5);
      const payment = await h.prisma.payment.findFirstOrThrow({ where: { bookingId: b.id } });
      expect(payment.status).toBe('REFUNDED');
      expect(Number((await h.prisma.refund.findFirstOrThrow({ where: { bookingId: b.id } })).amount)).toBe(2193.5);
    });

    it('can cancel a CONFIRMED booking directly (without a customer request)', async () => {
      const b = await confirmed(['L2']);
      expect((await adminCancel(b.id)).body.data.status).toBe('CANCELLED');
      expect(await h.prisma.refund.count({ where: { bookingId: b.id } })).toBe(1);
    });

    it('follows the policy tiers: 50% within 12–24h, nothing within 12h, 0% override creates no refund', async () => {
      const mid = await confirmed(['L1']);
      await setDeparture(18);
      const res = await adminCancel(mid.id);
      expect(res.body.data.refund.amount).toBe(430); // 860 × 50%

      const late = await confirmed(['L2']);
      await setDeparture(6);
      const none = await adminCancel(late.id);
      expect(none.status).toBe(201);
      expect(none.body.data.status).toBe('CANCELLED');
      expect(none.body.data.refund).toBeNull();
      expect(await h.prisma.refund.count({ where: { bookingId: late.id } })).toBe(0);
      expect((await seatRows('L2'))[0].status).toBe('AVAILABLE');

      await setDeparture(72);
      const zero = await confirmed(['L3']);
      expect((await adminCancel(zero.id, { refundPercent: 0 })).body.data.refund).toBeNull();
    });

    it('cancelling twice or cancelling an already CANCELLED booking → 400, and no second refund', async () => {
      const b = await confirmed(['L1']);
      expect((await adminCancel(b.id)).status).toBe(201);
      const again = await adminCancel(b.id);
      expect(again.status).toBe(400);
      expect(again.body.error.code).toBe('NOT_CANCELLABLE');
      expect(await h.prisma.refund.count({ where: { bookingId: b.id } })).toBe(1);
      expect((await customerCancel(b.id)).status).toBe(400);
    });

    it('an unpaid PENDING booking can be cancelled by admin without any refund', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      await createOrder(api, fx.customer, b.id);
      const res = await adminCancel(b.id);
      expect(res.body.data.status).toBe('CANCELLED');
      expect(await h.prisma.refund.count()).toBe(0);
      expect((await seatRows('L1'))[0].status).toBe('AVAILABLE');
    });

    it('is admin-only and validates input', async () => {
      const b = await confirmed(['L1']);
      expect((await adminCancel(b.id, {}, fx.customer.token)).status).toBe(403);
      expect((await adminCancel(b.id, {}, '')).status).toBe(401);
      expect((await adminCancel(b.id, { refundPercent: 101 })).status).toBe(400);
      expect((await adminCancel(b.id, { refundPercent: -1 })).status).toBe(400);
      expect((await adminCancel('00000000-0000-4000-8000-000000000000')).status).toBe(404);
      expect((await booking(b.id)).status).toBe('CONFIRMED');
      expect(await h.prisma.refund.count()).toBe(0);
    });
  });

  describe('expiry sweeps', () => {
    it('expirePendingBookings() expires lapsed PENDING bookings, frees their seats, leaves live ones alone', async () => {
      const stale = await holdAndBook(api, fx, fx.customer, ['L1', 'L2']);
      const other = await createUser(h.prisma);
      const live = await holdAndBook(api, fx, other, ['L3']);
      const buyer = await createUser(h.prisma);
      const paid = await holdAndBook(api, fx, buyer, ['D1']);
      await pay(api, buyer, paid.id);

      await h.prisma.booking.update({ where: { id: stale.id }, data: { lockExpiresAt: new Date(Date.now() - 1000) } });

      const swept = await h.app.get(BookingsService).expirePendingBookings();
      expect(swept).toBe(1);
      expect((await booking(stale.id)).status).toBe('EXPIRED');
      for (const s of await seatRows('L1', 'L2')) {
        expect(s).toMatchObject({ status: 'AVAILABLE', bookingId: null, lockedByUserId: null, lockExpiresAt: null });
      }
      expect((await booking(paid.id)).status).toBe('CONFIRMED');
      expect((await booking(live.id)).status).toBe('PENDING');
      expect((await seatRows('L3'))[0]).toMatchObject({ status: 'LOCKED', bookingId: live.id });

      // idempotent
      expect(await h.app.get(BookingsService).expirePendingBookings()).toBe(0);

      // An expired booking can no longer be paid via a fresh order.
      const res = await api.post('/payments/orders', fx.customer.token, { bookingId: stale.id });
      expect(res.status).toBe(410);
      const tab = await api.get('/bookings/my', fx.customer.token, { tab: 'cancelled' });
      expect(tab.body.data.map((x: any) => x.status)).toEqual(['EXPIRED']);
    });

    it('releaseExpiredLocks() frees lapsed bare holds only', async () => {
      const other = await createUser(h.prisma);
      await lockSeats(api, fx.trip.id, fx.customer, [fx.seats.L1]);
      await lockSeats(api, fx.trip.id, other, [fx.seats.L2]);
      await h.prisma.tripSeat.update({ where: { id: fx.seats.L1 }, data: { lockExpiresAt: new Date(Date.now() - 1000) } });
      await h.prisma.tripSeat.update({ where: { id: fx.seats.L3 }, data: { status: 'BLOCKED' } });

      expect(await h.app.get(SeatsService).releaseExpiredLocks()).toBe(1);
      expect((await seatRows('L1'))[0]).toMatchObject({ status: 'AVAILABLE', lockedByUserId: null, lockExpiresAt: null });
      expect((await seatRows('L2'))[0]).toMatchObject({ status: 'LOCKED', lockedByUserId: other.id });
      expect((await seatRows('L3'))[0].status).toBe('BLOCKED');
      expect(await h.app.get(SeatsService).releaseExpiredLocks()).toBe(0);
    });

    it('confirmed bookings are never swept, even if their original hold timestamp lapsed', async () => {
      const b = await confirmed(['L1']);
      await h.prisma.booking.update({ where: { id: b.id }, data: { lockExpiresAt: new Date(Date.now() - 3_600_000) } });
      expect(await h.app.get(BookingsService).expirePendingBookings()).toBe(0);
      expect(await h.app.get(SeatsService).releaseExpiredLocks()).toBe(0);
      expect((await booking(b.id)).status).toBe('CONFIRMED');
      expect((await seatRows('L1'))[0]).toMatchObject({ status: 'BOOKED', bookingId: b.id });
    });
  });
});
