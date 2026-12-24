import { createHmac } from 'node:crypto';
import { SeatsService } from '../src/seats/seats.service';
import { BookingsService } from '../src/bookings/bookings.service';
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
} from './helpers/harness';
import { JWT_REFRESH_SECRET } from './helpers/test-env';

describe('Payments, verification & tickets', () => {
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

  const booking = (id: string) => h.prisma.booking.findUniqueOrThrow({ where: { id } });
  const seatsOf = (id: string) => h.prisma.tripSeat.findMany({ where: { bookingId: id }, orderBy: { seatNumber: 'asc' } });

  describe('orders', () => {
    it('creates an order whose amount is booking.totalAmount × 100 from the server', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1', 'D1'], { couponCode: 'TESTPCT' });
      const res = await api.post('/payments/orders', fx.customer.token, { bookingId: b.id });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ mode: 'mock', bookingId: b.id, amount: 219350, currency: 'INR', pnr: b.pnr });
      expect(res.body.data.orderId).toMatch(/^order_mock_/);

      const row = await booking(b.id);
      expect(res.body.data.amount).toBe(Math.round(Number(row.totalAmount) * 100));
      const payment = await h.prisma.payment.findUniqueOrThrow({ where: { providerOrderId: res.body.data.orderId } });
      expect(Number(payment.amount)).toBe(2193.5);
      expect(payment.status).toBe('CREATED');
    });

    it('ignores any client-supplied amount and re-uses the open order on repeat calls', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      expect((await api.post('/payments/orders', fx.customer.token, { bookingId: b.id, amount: 1 })).status).toBe(400);
      const a = await createOrder(api, fx.customer, b.id);
      const again = await createOrder(api, fx.customer, b.id);
      expect(again.orderId).toBe(a.orderId);
      expect(await h.prisma.payment.count({ where: { bookingId: b.id } })).toBe(1);
    });

    it("another user cannot create an order for someone else's booking (404)", async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      const other = await createUser(h.prisma);
      expect((await api.post('/payments/orders', other.token, { bookingId: b.id })).status).toBe(404);
      expect((await api.post('/payments/orders', undefined, { bookingId: b.id })).status).toBe(401);
      expect((await api.post('/payments/orders', fx.customer.token, { bookingId: 'nope' })).status).toBe(400);
      expect(await h.prisma.payment.count()).toBe(0);
    });

    it('refuses an order once the booking has expired (410) or is already confirmed (400)', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      await h.prisma.booking.update({ where: { id: b.id }, data: { lockExpiresAt: new Date(Date.now() - 1000) } });
      const expired = await api.post('/payments/orders', fx.customer.token, { bookingId: b.id });
      expect(expired.status).toBe(410);
      expect(expired.body.error.code).toBe('BOOKING_EXPIRED');

      const c = await holdAndBook(api, fx, fx.customer, ['L2']);
      await pay(api, fx.customer, c.id);
      const paid = await api.post('/payments/orders', fx.customer.token, { bookingId: c.id });
      expect(paid.status).toBe(400);
      expect(paid.body.error.code).toBe('ALREADY_PAID');
    });

    it('GET /payments/config is public and reports mock mode without leaking secrets', async () => {
      const res = await api.get('/payments/config');
      expect(res.body.data).toEqual({ mode: 'mock', keyId: null });
    });
  });

  describe('signature verification', () => {
    it('rejects forged signatures with 400 INVALID_SIGNATURE and leaves the booking PENDING', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      const { orderId } = await createOrder(api, fx.customer, b.id);
      const paymentId = 'pay_forged_1';
      const guesses = [
        'deadbeef',
        createHmac('sha256', 'secret').update(`${orderId}|${paymentId}`).digest('hex'),
        // an attacker who guessed the signing key shape but not the server-private secret
        createHmac('sha256', JWT_REFRESH_SECRET).update(`${orderId}|${paymentId}`).digest('hex'),
        createHmac('sha256', 'ipbs-mock-payments').update(`${orderId}|${paymentId}`).digest('hex'),
      ];
      for (const razorpaySignature of guesses) {
        const res = await api.post('/payments/verify', fx.customer.token, { razorpayOrderId: orderId, razorpayPaymentId: paymentId, razorpaySignature });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('INVALID_SIGNATURE');
      }
      expect((await booking(b.id)).status).toBe('PENDING');
      expect((await seatsOf(b.id)).every((s) => s.status === 'LOCKED')).toBe(true);
      const payment = await h.prisma.payment.findUniqueOrThrow({ where: { providerOrderId: orderId } });
      expect(payment).toMatchObject({ status: 'CREATED', providerPaymentId: null });
    });

    it('validates the payload and unknown orders', async () => {
      expect((await api.post('/payments/verify', fx.customer.token, { razorpayOrderId: 'x' })).status).toBe(400);
      const res = await api.post('/payments/verify', fx.customer.token, { razorpayOrderId: 'order_nope', razorpayPaymentId: 'p', razorpaySignature: 's' });
      expect(res.status).toBe(404);
      expect((await api.post('/payments/verify', undefined, { razorpayOrderId: 'x', razorpayPaymentId: 'p', razorpaySignature: 's' })).status).toBe(401);
    });

    it("another user cannot verify, complete or fail someone else's order (403)", async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      const { orderId } = await createOrder(api, fx.customer, b.id);
      const other = await createUser(h.prisma);

      const verify = await api.post('/payments/verify', other.token, { razorpayOrderId: orderId, razorpayPaymentId: 'p', razorpaySignature: 's' });
      expect(verify.status).toBe(403);
      expect((await mockComplete(api, other, orderId)).status).toBe(403);
      expect((await mockComplete(api, other, orderId, 'failure')).status).toBe(403);
      expect((await api.post('/payments/failure', other.token, { razorpayOrderId: orderId, reason: 'x' })).status).toBe(403);

      expect((await booking(b.id)).status).toBe('PENDING');
      expect((await h.prisma.payment.findUniqueOrThrow({ where: { providerOrderId: orderId } })).status).toBe('CREATED');
    });
  });

  describe('payment outcomes', () => {
    it('mock failure leaves the booking PENDING and the payment FAILED; a retry order succeeds', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1', 'L2'], { couponCode: 'TESTPCT' });
      const first = await createOrder(api, fx.customer, b.id);
      const failed = await mockComplete(api, fx.customer, first.orderId, 'failure');
      expect(failed.status).toBe(200);
      expect(failed.body.data).toMatchObject({ status: 'FAILED', bookingId: b.id });

      expect((await booking(b.id)).status).toBe('PENDING');
      expect((await h.prisma.payment.findUniqueOrThrow({ where: { providerOrderId: first.orderId } })).status).toBe('FAILED');
      expect((await seatsOf(b.id)).every((s) => s.status === 'LOCKED')).toBe(true);
      expect((await h.prisma.coupon.findUniqueOrThrow({ where: { id: fx.coupon.id } })).usedCount).toBe(0);

      const retry = await createOrder(api, fx.customer, b.id);
      expect(retry.orderId).not.toBe(first.orderId);
      const ok = await mockComplete(api, fx.customer, retry.orderId);
      expect(ok.status).toBe(200);
      expect(ok.body.data).toMatchObject({ bookingId: b.id, status: 'CONFIRMED', alreadyConfirmed: false });

      const payments = await h.prisma.payment.findMany({ where: { bookingId: b.id }, orderBy: { createdAt: 'asc' } });
      expect(payments.map((p) => p.status)).toEqual(['FAILED', 'SUCCESS']);
    });

    it('a failure can never downgrade a successful payment', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      const { orderId } = await createOrder(api, fx.customer, b.id);
      await mockComplete(api, fx.customer, orderId);
      await mockComplete(api, fx.customer, orderId, 'failure');
      expect((await h.prisma.payment.findUniqueOrThrow({ where: { providerOrderId: orderId } })).status).toBe('SUCCESS');
      expect((await booking(b.id)).status).toBe('CONFIRMED');
    });

    it('success confirms the booking, books the seats and consumes the coupon', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1', 'D1'], { couponCode: 'TESTPCT' });
      const { orderId } = await createOrder(api, fx.customer, b.id);
      const res = await mockComplete(api, fx.customer, orderId);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ bookingId: b.id, status: 'CONFIRMED', alreadyConfirmed: false });

      const row = await booking(b.id);
      expect(row.status).toBe('CONFIRMED');
      expect(row.confirmedAt).not.toBeNull();
      const seats = await seatsOf(b.id);
      expect(seats.map((s) => s.seatNumber)).toEqual(['D1', 'L1']);
      for (const s of seats) expect(s).toMatchObject({ status: 'BOOKED', lockedByUserId: null, lockExpiresAt: null });

      const payment = await h.prisma.payment.findUniqueOrThrow({ where: { providerOrderId: orderId } });
      expect(payment.status).toBe('SUCCESS');
      expect(payment.providerPaymentId).toMatch(/^pay_mock_/);
      expect(payment.paidAt).not.toBeNull();
      expect((await h.prisma.coupon.findUniqueOrThrow({ where: { id: fx.coupon.id } })).usedCount).toBe(1);

      const detail = await api.get(`/bookings/${b.id}`, fx.customer.token);
      expect(detail.body.data).toMatchObject({ status: 'CONFIRMED', payment: { status: 'SUCCESS', amount: 2193.5 }, canRequestCancellation: true, refundEstimatePercent: 90 });
      expect(detail.body.data.qrCode).toMatch(/^data:image\/png;base64,/);

      const seatMap = await api.get(`/trips/${fx.trip.id}/seats`, fx.customer.token);
      expect(seatMap.body.data.summary).toMatchObject({ booked: 2, available: 2 });
      // Booked seats can no longer be locked by anyone.
      const other = await createUser(h.prisma);
      expect((await api.post(`/trips/${fx.trip.id}/seats/lock`, other.token, { seatIds: [fx.seats.L1] })).status).toBe(409);
    });

    it('a valid (server-signed) payment via /payments/verify confirms as well', async () => {
      // mock/complete signs on the server; replaying its result through verify must be idempotent
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      const { orderId } = await createOrder(api, fx.customer, b.id);
      await mockComplete(api, fx.customer, orderId);
      const payment = await h.prisma.payment.findUniqueOrThrow({ where: { providerOrderId: orderId } });
      const replay = await api.post('/payments/verify', fx.customer.token, {
        razorpayOrderId: orderId,
        razorpayPaymentId: payment.providerPaymentId!,
        razorpaySignature: payment.signature!,
      });
      expect(replay.status).toBe(200);
      expect(replay.body.data).toMatchObject({ status: 'CONFIRMED', alreadyConfirmed: true });
    });

    it('is idempotent: repeating a successful payment changes nothing', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1'], { couponCode: 'TESTPCT' });
      const { orderId } = await createOrder(api, fx.customer, b.id);
      await mockComplete(api, fx.customer, orderId);
      const before = await h.prisma.payment.findUniqueOrThrow({ where: { providerOrderId: orderId } });

      const again = await mockComplete(api, fx.customer, orderId);
      expect(again.status).toBe(200);
      expect(again.body.data).toEqual({ bookingId: b.id, status: 'CONFIRMED', alreadyConfirmed: true });

      const after = await h.prisma.payment.findUniqueOrThrow({ where: { providerOrderId: orderId } });
      expect(after.providerPaymentId).toBe(before.providerPaymentId);
      expect(await h.prisma.payment.count({ where: { bookingId: b.id } })).toBe(1);
      expect(await h.prisma.refund.count()).toBe(0);
      expect((await h.prisma.coupon.findUniqueOrThrow({ where: { id: fx.coupon.id } })).usedCount).toBe(1);
      expect(await h.prisma.notification.count({ where: { userId: fx.customer.id, title: 'Booking confirmed' } })).toBe(1);
    });
  });

  describe('payment after the hold expired', () => {
    /** Customer pays for a booking whose hold lapsed (simulated by rewinding lockExpiresAt in the DB). */
    const expiredBookingWithOrder = async (seatNos: ('L1' | 'L2' | 'L3' | 'D1')[]) => {
      const b = await holdAndBook(api, fx, fx.customer, seatNos);
      const order = await createOrder(api, fx.customer, b.id);
      const past = new Date(Date.now() - 60_000);
      await h.prisma.booking.update({ where: { id: b.id }, data: { lockExpiresAt: past } });
      await h.prisma.tripSeat.updateMany({ where: { bookingId: b.id }, data: { lockExpiresAt: past } });
      return { b, order };
    };

    it('seats re-taken by another user → REFUND_INITIATED, booking EXPIRED, full refund, other booking untouched', async () => {
      const { b, order } = await expiredBookingWithOrder(['L1', 'D1']);

      const rival = await createUser(h.prisma);
      const rivalBooking = await holdAndBook(api, fx, rival, ['L1']);

      const res = await mockComplete(api, fx.customer, order.orderId);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ bookingId: b.id, status: 'REFUND_INITIATED', alreadyConfirmed: false });

      expect((await booking(b.id)).status).toBe('EXPIRED');
      const payment = await h.prisma.payment.findUniqueOrThrow({ where: { providerOrderId: order.orderId } });
      expect(payment.status).toBe('REFUNDED');
      const refunds = await h.prisma.refund.findMany({ where: { bookingId: b.id } });
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({ status: 'PROCESSED', paymentId: payment.id });
      expect(Number(refunds[0].amount)).toBe(Number(payment.amount));
      expect(await h.prisma.notification.count({ where: { userId: fx.customer.id, title: 'Payment refunded' } })).toBe(1);

      // The rival's booking and hold are untouched; the customer holds no seat.
      expect((await booking(rivalBooking.id)).status).toBe('PENDING');
      const rivalSeats = await seatsOf(rivalBooking.id);
      expect(rivalSeats.map((s) => [s.seatNumber, s.status, s.lockedByUserId])).toEqual([['L1', 'LOCKED', rival.id]]);
      // The customer's remaining seat (D1) is only a lapsed hold: not booked, and the sweeper frees it.
      for (const s of await seatsOf(b.id)) expect(s.status === 'LOCKED' && s.lockExpiresAt! < new Date()).toBe(true);
      expect(await h.app.get(SeatsService).releaseExpiredLocks()).toBe(1);
      expect(await seatsOf(b.id)).toHaveLength(0);
      expect(await h.prisma.tripSeat.count({ where: { status: 'BOOKED' } })).toBe(0);
      // The rival can still pay and get the seat.
      expect((await pay(api, rival, rivalBooking.id)).status).toBe('CONFIRMED');
      expect((await h.prisma.tripSeat.findUniqueOrThrow({ where: { id: fx.seats.L1 } })).bookingId).toBe(rivalBooking.id);

      // Replaying the payment on the expired booking does not create a second refund or confirm it.
      const replay = await mockComplete(api, fx.customer, order.orderId);
      expect(replay.body.data.status).toBe('REFUND_INITIATED');
      expect(await h.prisma.refund.count({ where: { bookingId: b.id } })).toBe(1);
      expect((await booking(b.id)).status).toBe('EXPIRED');
    });

    it('seats still free after the hold lapsed → payment still confirms the booking (money-safe)', async () => {
      const { b, order } = await expiredBookingWithOrder(['L2']);
      const res = await mockComplete(api, fx.customer, order.orderId);
      expect(res.body.data).toMatchObject({ bookingId: b.id, status: 'CONFIRMED' });
      expect((await seatsOf(b.id)).map((s) => s.status)).toEqual(['BOOKED']);
      expect(await h.prisma.refund.count()).toBe(0);
    });

    it('booking already swept to EXPIRED but seats free → payment still confirms it', async () => {
      const { b, order } = await expiredBookingWithOrder(['L2']);
      expect(await h.app.get(BookingsService).expirePendingBookings()).toBe(1);
      expect((await booking(b.id)).status).toBe('EXPIRED');
      expect((await h.prisma.tripSeat.findUniqueOrThrow({ where: { id: fx.seats.L2 } })).status).toBe('AVAILABLE');

      const res = await mockComplete(api, fx.customer, order.orderId);
      expect(res.body.data).toMatchObject({ bookingId: b.id, status: 'CONFIRMED' });
      expect((await booking(b.id)).status).toBe('CONFIRMED');
      expect((await h.prisma.tripSeat.findUniqueOrThrow({ where: { id: fx.seats.L2 } })).status).toBe('BOOKED');
    });

    it('swept booking whose seats were re-booked by another confirmed customer → refund, rival unaffected', async () => {
      const { b, order } = await expiredBookingWithOrder(['L3']);
      await h.app.get(BookingsService).expirePendingBookings();
      const rival = await createUser(h.prisma);
      const rivalBooking = await holdAndBook(api, fx, rival, ['L3']);
      await pay(api, rival, rivalBooking.id);

      const res = await mockComplete(api, fx.customer, order.orderId);
      expect(res.body.data.status).toBe('REFUND_INITIATED');
      expect((await booking(rivalBooking.id)).status).toBe('CONFIRMED');
      const seat = await h.prisma.tripSeat.findUniqueOrThrow({ where: { id: fx.seats.L3 } });
      expect(seat).toMatchObject({ status: 'BOOKED', bookingId: rivalBooking.id });
      expect((await booking(b.id)).status).toBe('EXPIRED');
      expect(await h.prisma.refund.count({ where: { bookingId: b.id, status: 'PROCESSED' } })).toBe(1);
    });
  });

  describe('ticket PDF', () => {
    it('serves a PDF for a CONFIRMED booking to its owner only', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1', 'L2']);
      await pay(api, fx.customer, b.id);

      const ok = await api.binary(`/bookings/${b.id}/ticket`, fx.customer.token);
      expect(ok.status).toBe(200);
      expect(ok.headers['content-type']).toMatch(/application\/pdf/);
      expect(ok.headers['content-disposition']).toContain(`IPBS-${b.pnr}.pdf`);
      expect(ok.body.subarray(0, 4).toString('latin1')).toBe('%PDF');
      expect(ok.body.length).toBeGreaterThan(1000);

      const other = await createUser(h.prisma);
      expect((await api.binary(`/bookings/${b.id}/ticket`, other.token)).status).toBe(404);
      expect((await api.binary(`/bookings/${b.id}/ticket`)).status).toBe(401);
      expect((await api.binary(`/bookings/${b.id}/ticket`, fx.admin.token)).status).toBe(200);
    });

    it('is refused (400) for a PENDING booking', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      const res = await api.binary(`/bookings/${b.id}/ticket`, fx.customer.token);
      expect(res.status).toBe(400);
      expect(res.body.toString('latin1').startsWith('%PDF')).toBe(false);
    });

    it('error responses from the ticket endpoint are labelled as JSON, not application/pdf', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      const res = await api.binary(`/bookings/${b.id}/ticket`, fx.customer.token);
      expect(res.status).toBe(400);
      expect(res.headers['content-type']).toMatch(/json/);
    });

    it('the public QR verification endpoint accepts only correctly signed links', async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      await pay(api, fx.customer, b.id);
      const detail = (await api.get(`/bookings/${b.id}`, fx.customer.token)).body.data;
      const url = new URL(detail.verifyUrl);
      const ok = await api.get('/bookings/verify', undefined, { pnr: b.pnr, sig: url.searchParams.get('sig')! });
      expect(ok.body.data).toMatchObject({ valid: true, pnr: b.pnr, status: 'CONFIRMED' });
      const forged = await api.get('/bookings/verify', undefined, { pnr: b.pnr, sig: '0000000000000000' });
      expect(forged.body.data).toEqual({ valid: false });
    });
  });
});
