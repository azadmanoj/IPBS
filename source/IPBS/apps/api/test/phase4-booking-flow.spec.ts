import { SeatsService } from '../src/seats/seats.service';
import { Fixture, Harness, TestUser, boot, createOrder, istDate, lockSeats, mockComplete, passengerFor, resetAndSeed } from './helpers/harness';
import { makeFinanceKit } from './commission.helpers';

/** Phase 4 – reserved seats, expiry, concurrency and the complete customer booking flow with its financial snapshots. */
describe('Seat inventory & booking flow (Phase 4)', () => {
  let h: Harness;
  let fx: Fixture;
  let f: ReturnType<typeof makeFinanceKit>;
  let admin: TestUser;
  let A: Awaited<ReturnType<ReturnType<typeof makeFinanceKit>['ownerWithTrip']>>;
  let ownerA: TestUser;
  let agreementId: string;

  beforeAll(async () => {
    h = await boot();
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    f = makeFinanceKit(h, fx);
    f.k.engine().invalidateAll();
    ({ admin } = await f.k.baseUsers(fx));
    A = await f.ownerWithTrip('P4FLOW');
    agreementId = (await f.seedAgreement(A.owner.id, [{ rate: 10 }])).id;
    ownerA = await f.k.staff('BUS_OWNER', 'owner-flow@test.ipbs.dev', A.owner.id);
  });

  const api = () => f.k.api;
  const seatOf = (n: string) => A.fx2.seats[n as 'L1'];
  const adminMap = async (token = ownerA.token) => (await api().get(`/admin/trips/${A.trip.id}/seats`, token)).body.data;
  const statusOf = (map: { decks: Array<{ seats: Array<{ seatNumber: string; status: string; reservedFor?: string }> }> }, n: string) => map.decks.flatMap((d) => d.seats).find((s) => s.seatNumber === n)!;
  const reserve = (token: string, seats: string[], extra: Record<string, unknown> = {}) =>
    api().post(`/admin/trips/${A.trip.id}/seats/reserve`, token, { seatIds: seats.map(seatOf), reservedFor: 'Agent Mehta', ...extra });
  const walkIn = (token: string, seat: string) =>
    api().post('/admin/bookings', token, {
      tripId: A.trip.id, seatIds: [seatOf(seat)], boardingPointId: fx.boarding[0].id, droppingPointId: fx.dropping[0].id,
      passengers: [{ name: 'Counter Customer', age: 33, gender: 'MALE' }], contact: { name: 'Counter Customer', phone: '9876500222' }, source: 'AGENT', payment: { method: 'CASH', amount: 860 },
    });

  describe('reserved seats', () => {
    it('are shown as RESERVED to staff but only as unavailable to customers, cannot be locked online and cannot be reserved twice over a sale', async () => {
      expect((await reserve(ownerA.token, ['L1', 'L2'], { reservedFor: 'Mehta Travel Agency' })).body.data).toEqual({ reserved: 2 });
      const map = await adminMap();
      expect(statusOf(map, 'L1')).toMatchObject({ status: 'RESERVED', reservedFor: 'Mehta Travel Agency' });
      expect(map.summary).toMatchObject({ reserved: 2, available: 2 });

      const publicMap = (await api().get(`/trips/${A.trip.id}/seats`, fx.customer.token)).body.data;
      expect(statusOf(publicMap, 'L1').status).toBe('BLOCKED');
      expect(JSON.stringify(publicMap)).not.toContain('Mehta');

      const lock = await api().post(`/trips/${A.trip.id}/seats/lock`, fx.customer.token, { seatIds: [seatOf('L1')] });
      expect(lock.status).toBe(409);
      expect(lock.body.error.code).toBe('SEAT_UNAVAILABLE');
      // Unreserving makes it sellable again.
      expect((await api().post(`/admin/trips/${A.trip.id}/seats/unreserve`, ownerA.token, { seatIds: [seatOf('L1')] })).body.data).toEqual({ released: 1 });
      expect((await api().post(`/trips/${A.trip.id}/seats/lock`, fx.customer.token, { seatIds: [seatOf('L1')] })).status).toBe(201);
      // A seat held by a customer cannot be reserved from under them.
      expect((await reserve(ownerA.token, ['L1'])).status).toBe(409);
      expect(await h.prisma.auditLog.count({ where: { action: { in: ['SEATS_RESERVED', 'SEATS_UNRESERVED'] }, entityId: A.trip.id } })).toBe(2);
    });

    it('can be sold by authorised counter / agent bookings, which clears the reservation', async () => {
      await reserve(ownerA.token, ['L3']);
      const sale = await walkIn(ownerA.token, 'L3');
      expect(sale.status).toBe(201);
      const seat = await h.prisma.tripSeat.findUniqueOrThrow({ where: { id: seatOf('L3') } });
      expect(seat).toMatchObject({ status: 'BOOKED', reservedFor: null, reservedUntil: null });
      expect((await reserve(ownerA.token, ['L3'])).status).toBe(409); // a booked seat cannot be reserved
    });

    it('lapse by themselves: an expired reservation can be locked online, and the sweeper frees it', async () => {
      await reserve(ownerA.token, ['L1', 'L2']);
      await h.prisma.tripSeat.updateMany({ where: { id: { in: [seatOf('L1'), seatOf('L2')] } }, data: { reservedUntil: new Date(Date.now() - 1000) } });
      expect(statusOf(await adminMap(), 'L1').status).toBe('AVAILABLE'); // already treated as free in the map
      expect((await api().post(`/trips/${A.trip.id}/seats/lock`, fx.customer.token, { seatIds: [seatOf('L1')] })).status).toBe(201);
      const swept = await h.app.get(SeatsService).releaseExpiredLocks();
      expect(swept).toBeGreaterThanOrEqual(1);
      expect(await h.prisma.tripSeat.findUniqueOrThrow({ where: { id: seatOf('L2') } })).toMatchObject({ status: 'AVAILABLE', reservedFor: null });
      expect((await reserve(ownerA.token, ['L2'], { until: new Date(Date.now() - 5000).toISOString() })).status).toBe(409); // must end in the future
    });

    it('needs seats.manage and stays inside the owner: other owners, agents and customers are refused', async () => {
      const B = await f.ownerWithTrip('P4FLOWB');
      const ownerB = await f.k.staff('BUS_OWNER', 'owner-flowb@test.ipbs.dev', B.owner.id);
      const agent = await f.k.staff('BOOKING_AGENT', 'agent-flow@test.ipbs.dev', A.owner.id);
      expect([403, 404]).toContain((await reserve(ownerB.token, ['L1'])).status);
      expect((await reserve(agent.token, ['L1'])).status).toBe(403);
      expect((await reserve(fx.customer.token, ['L1'])).status).toBe(403);
      expect(await h.prisma.tripSeat.count({ where: { tripId: A.trip.id, status: 'RESERVED' } })).toBe(0);
    });
  });

  describe('concurrent selection and expired holds', () => {
    it('many customers racing for one seat: exactly one wins, the rest get SEAT_UNAVAILABLE', async () => {
      const users = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => f.k.staff('CUSTOMER', `racer${i}@test.ipbs.dev`)));
      const results = await Promise.all(users.map((u) => api().post(`/trips/${A.trip.id}/seats/lock`, u.token, { seatIds: [seatOf('L1')] })));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'SEAT_UNAVAILABLE')).toBe(true);
    });

    it('an expired hold is free for others, and the late customer cannot book it any more', async () => {
      await lockSeats(api(), A.trip.id, fx.customer, [seatOf('L2')]);
      await h.prisma.tripSeat.update({ where: { id: seatOf('L2') }, data: { lockExpiresAt: new Date(Date.now() - 1000) } });
      const second = await f.k.staff('CUSTOMER', 'second-cust@test.ipbs.dev');
      expect((await api().post(`/trips/${A.trip.id}/seats/lock`, second.token, { seatIds: [seatOf('L2')] })).status).toBe(201);
      const late = await api().post('/bookings', fx.customer.token, {
        tripId: A.trip.id, boardingPointId: fx.boarding[0].id, droppingPointId: fx.dropping[0].id, passengers: [passengerFor(seatOf('L2'))],
        contactName: 'Late', contactPhone: '9876500003', contactEmail: 'late@example.test',
      });
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('SEAT_LOCK_EXPIRED');
    });

    it('an online hold racing an agent sale of the same seat never double-books it', async () => {
      await lockSeats(api(), A.trip.id, fx.customer, [seatOf('L3')]);
      const [sale] = await Promise.all([walkIn(ownerA.token, 'L3'), api().get(`/trips/${A.trip.id}/seats`, fx.customer.token)]);
      expect([409, 422, 400]).toContain(sale.status); // a live customer hold blocks the counter sale
      expect(await h.prisma.booking.count({ where: { tripId: A.trip.id } })).toBe(0);
    });
  });

  describe('complete customer journey with financial snapshots', () => {
    it('search → seats → points → coupon → quote → book → pay (replayed callbacks) → ticket → ledger once → cancel and refund', async () => {
      const coupon = await api().post('/admin/coupons', admin.token, { code: 'FLOW10', discountType: 'PERCENT', value: 10, ownerId: A.owner.id, reason: 'journey test' });
      expect(coupon.status).toBe(201);
      const cust = fx.customer;

      // 1-2. Search the route and date, then pick the bus.
      const date = istDate(A.trip.departureTime);
      const search = await api().get('/trips/search', undefined, { from: 'Indore', to: 'Pune', date });
      expect(search.status).toBe(200);
      const hit = search.body.data.find((t: { id: string }) => t.id === A.trip.id);
      expect(hit).toMatchObject({ bus: { name: 'P4FLOW' } });
      expect(hit.boardingPoints.length).toBeGreaterThan(0);
      expect(hit.droppingPoints.length).toBeGreaterThan(0);

      // 3-4. Boarding / dropping, seat selection with hold, passenger details.
      const seats = [seatOf('L1'), seatOf('L2')];
      await lockSeats(api(), A.trip.id, cust, seats);
      // 5-6. Coupon and fare review.
      const quote = (await api().post('/bookings/quote', cust.token, { tripId: A.trip.id, seatIds: seats, couponCode: 'FLOW10', boardingPointId: fx.boarding[0].id, droppingPointId: fx.dropping[0].id })).body.data;
      expect(quote).toMatchObject({ baseFare: 1600, discount: 160, couponCode: 'FLOW10' });
      const created = await api().post('/bookings', cust.token, {
        tripId: A.trip.id, boardingPointId: fx.boarding[0].id, droppingPointId: fx.dropping[0].id, passengers: seats.map((s, i) => passengerFor(s, i)),
        contactName: 'Journey Customer', contactPhone: '9876500004', contactEmail: 'journey@example.test', couponCode: 'FLOW10', expectedTotal: quote.totalAmount,
      });
      expect(created.status).toBe(201);
      const booking = created.body.data;
      expect(booking.fare.totalAmount).toBe(quote.totalAmount);
      expect(booking.status).toBe('PENDING');

      // 7. Mock payment; the gateway calls back twice and the browser confirms again.
      const order = await createOrder(api(), cust, booking.id);
      const first = await mockComplete(api(), cust, order.orderId);
      expect(first.status).toBe(200);
      expect(first.body.data).toMatchObject({ status: 'CONFIRMED', alreadyConfirmed: false });
      const replays = await Promise.all([mockComplete(api(), cust, order.orderId), mockComplete(api(), cust, order.orderId)]);
      expect(replays.every((r) => r.status === 200 && r.body.data.alreadyConfirmed === true)).toBe(true);
      const posting = await f.waitCollection(booking.id);
      expect(posting.status).toBe('POSTED');

      // 8. Ticket.
      const ticket = await api().binary(`/bookings/${booking.id}/ticket`, cust.token);
      expect(ticket.status).toBe(200);
      expect(ticket.body.subarray(0, 4).toString()).toBe('%PDF');

      // Fare and agreement snapshots are stored, and the ledger holds exactly one balanced collection (no duplicate postings).
      const snap = await h.prisma.bookingPriceSnapshot.findUniqueOrThrow({ where: { bookingId: booking.id } });
      expect(Number(snap.totalAmount)).toBe(quote.totalAmount);
      expect((snap.discount as { couponCode: string }).couponCode).toBe('FLOW10');
      const txns = await f.txns({ bookingId: booking.id });
      expect(txns.filter((t) => t.kind === 'TICKET_COLLECTION')).toHaveLength(1);
      expect(txns.every((t) => f.balanced(t))).toBe(true);
      const collection = txns.find((t) => t.kind === 'TICKET_COLLECTION')!;
      expect((collection.snapshot as { agreement: { agreementId: string; versionId: string } }).agreement).toMatchObject({ agreementId });
      expect(await h.prisma.financialPosting.count({ where: { bookingId: booking.id, kind: 'COLLECTION' } })).toBe(1);
      expect((await h.prisma.coupon.findUniqueOrThrow({ where: { code: 'FLOW10' } })).usedCount).toBe(1);

      // Another owner sees none of it.
      const B = await f.ownerWithTrip('P4FLOWC');
      const ownerB = await f.k.staff('BUS_OWNER', 'owner-flowc@test.ipbs.dev', B.owner.id);
      expect([403, 404]).toContain((await api().get(`/admin/bookings/${booking.id}`, ownerB.token)).status);

      // Cancellation request → staff cancel with the policy refund → refund posted once.
      expect((await api().post(`/bookings/${booking.id}/cancel`, cust.token, { reason: 'plans changed' })).status).toBe(201);
      const cancelled = await api().post(`/admin/bookings/${booking.id}/cancel`, ownerA.token, { reason: 'approved' });
      expect(cancelled.status).toBe(201);
      const refund = await h.prisma.refund.findFirstOrThrow({ where: { bookingId: booking.id } });
      const refundPosting = await f.waitRefund(refund.id);
      expect(refundPosting.status).toBe('POSTED');
      const after = await f.txns({ bookingId: booking.id });
      expect(after.filter((t) => t.kind === 'REFUND')).toHaveLength(1);
      expect(after.every((t) => f.balanced(t))).toBe(true);
      expect(await h.prisma.tripSeat.count({ where: { tripId: A.trip.id, status: 'BOOKED' } })).toBe(0); // seats released
    });
  });
});
