import {
  Api,
  boot,
  bookingBody,
  createUser,
  Fixture,
  Harness,
  holdAndBook,
  lockSeats,
  passengerFor,
  resetAndSeed,
} from './helpers/harness';

describe('Booking creation & pricing', () => {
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

  const create = (token: string | undefined, body: object) => api.post('/bookings', token, body);

  describe('quote', () => {
    const quote = (body: object) => api.post('/bookings/quote', fx.customer.token, body);

    it('computes base, discount, tax, fee and total on the server', async () => {
      const plain = await quote({ tripId: fx.trip.id, seatIds: [fx.seats.L1] });
      expect(plain.status).toBe(201);
      expect(plain.body.data).toMatchObject({ baseFare: 800, discount: 0, taxes: 40, convenienceFee: 20, totalAmount: 860, seatCount: 1, couponCode: null });

      const coupon = await quote({ tripId: fx.trip.id, seatIds: [fx.seats.L1, fx.seats.D1], couponCode: 'testpct' });
      expect(coupon.body.data).toMatchObject({
        baseFare: 2300,
        discount: 230,
        taxes: 103.5,
        convenienceFee: 20,
        totalAmount: 2193.5,
        seatCount: 2,
        couponCode: 'TESTPCT',
      });
    });

    it('rejects unknown / inactive / expired / exhausted coupons and foreign seats', async () => {
      const bad = await quote({ tripId: fx.trip.id, seatIds: [fx.seats.L1], couponCode: 'NOPE' });
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('INVALID_COUPON');

      await h.prisma.coupon.update({ where: { id: fx.coupon.id }, data: { isActive: false } });
      expect((await quote({ tripId: fx.trip.id, seatIds: [fx.seats.L1], couponCode: 'TESTPCT' })).status).toBe(400);
      await h.prisma.coupon.update({ where: { id: fx.coupon.id }, data: { isActive: true, validTo: new Date(Date.now() - 1000) } });
      expect((await quote({ tripId: fx.trip.id, seatIds: [fx.seats.L1], couponCode: 'TESTPCT' })).status).toBe(400);
      await h.prisma.coupon.update({ where: { id: fx.coupon.id }, data: { validTo: null, usageLimit: 1 } });
      // One real confirmed booking uses up the single redemption.
      await holdAndBook(api, fx, fx.customer, ['L2'], { couponCode: 'TESTPCT' });
      expect((await quote({ tripId: fx.trip.id, seatIds: [fx.seats.L1], couponCode: 'TESTPCT' })).status).toBe(400);

      const otherTripSeat = '00000000-0000-4000-8000-000000000000';
      expect((await quote({ tripId: fx.trip.id, seatIds: [otherTripSeat] })).status).toBe(400);
      expect((await api.post('/bookings/quote', undefined, { tripId: fx.trip.id, seatIds: [fx.seats.L1] })).status).toBe(401);
    });
  });

  describe('create', () => {
    it('happy path: lock → quote → create with server-recomputed totals', async () => {
      const seatIds = [fx.seats.L1, fx.seats.D1];
      await lockSeats(api, fx.trip.id, fx.customer, seatIds);
      const quote = await api.post('/bookings/quote', fx.customer.token, { tripId: fx.trip.id, seatIds, couponCode: 'TESTPCT' });

      const res = await create(fx.customer.token, bookingBody(fx, seatIds, { couponCode: 'TESTPCT' }));
      expect(res.status).toBe(201);
      const b = res.body.data;
      expect(b.status).toBe('PENDING');
      expect(b.pnr).toMatch(/^IP[A-Z2-9]{8}$/);
      expect(b.fare).toEqual({ baseFare: 2300, discount: 230, taxes: 103.5, taxBreakdown: [{ code: 'GST', name: 'GST', percent: 5, amount: 103.5 }], convenienceFee: 20, totalAmount: 2193.5 });
      expect(b.fare.totalAmount).toBe(quote.body.data.totalAmount);
      expect(b.passengers.map((p: any) => [p.seatNumber, p.fare]).sort()).toEqual([['D1', 1500], ['L1', 800]]);
      expect(b.trip).toMatchObject({ source: 'Indore', destination: 'Pune', id: fx.trip.id });
      expect(b.qrCode).toBeNull(); // only issued once confirmed

      const row = await h.prisma.booking.findUniqueOrThrow({ where: { id: b.id } });
      expect(row).toMatchObject({ userId: fx.customer.id, status: 'PENDING', couponId: fx.coupon.id, contactEmail: 'contact@example.test' });
      expect(Number(row.totalAmount)).toBe(2193.5);
      expect(row.lockExpiresAt.getTime()).toBeGreaterThan(Date.now());

      const seats = await h.prisma.tripSeat.findMany({ where: { id: { in: seatIds } } });
      expect(seats.every((s) => s.status === 'LOCKED' && s.bookingId === b.id && s.lockedByUserId === fx.customer.id)).toBe(true);
      // The coupon is only consumed on successful payment.
      expect((await h.prisma.coupon.findUniqueOrThrow({ where: { id: fx.coupon.id } })).usedCount).toBe(0);

      const mine = await api.get('/bookings/my', fx.customer.token, { tab: 'upcoming' });
      expect(mine.body.data.map((x: any) => x.id)).toContain(b.id);
      expect((await api.get(`/bookings/${b.id}`, fx.customer.token)).body.data.pnr).toBe(b.pnr);
    });

    it('client-supplied amounts / status cannot influence the booking', async () => {
      const seatIds = [fx.seats.L1];
      await lockSeats(api, fx.trip.id, fx.customer, seatIds);
      for (const forged of [{ totalAmount: 1 }, { baseFare: 1 }, { discount: 9999 }, { status: 'CONFIRMED' }, { userId: fx.admin.id }]) {
        const res = await create(fx.customer.token, bookingBody(fx, seatIds, forged));
        expect(res.status).toBe(400);
      }
      // A passenger-level fare is also not accepted.
      const body = bookingBody(fx, seatIds);
      (body.passengers[0] as any).fare = 1;
      expect((await create(fx.customer.token, body)).status).toBe(400);
      expect(await h.prisma.booking.count()).toBe(0);

      const ok = await create(fx.customer.token, bookingBody(fx, seatIds));
      expect(ok.body.data.fare.totalAmount).toBe(860);
    });

    it('rejects invalid coupons at creation without creating a booking', async () => {
      const seatIds = [fx.seats.L1];
      await lockSeats(api, fx.trip.id, fx.customer, seatIds);
      const res = await create(fx.customer.token, bookingBody(fx, seatIds, { couponCode: 'BOGUS' }));
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_COUPON');
      expect(await h.prisma.booking.count()).toBe(0);
      // the hold survives, so the user can retry without the coupon
      expect((await create(fx.customer.token, bookingBody(fx, seatIds))).status).toBe(201);
    });

    it('requires authentication', async () => {
      expect((await create(undefined, bookingBody(fx, [fx.seats.L1]))).status).toBe(401);
    });

    it('without holding the seats → 409 SEAT_LOCK_EXPIRED and no booking row', async () => {
      const res = await create(fx.customer.token, bookingBody(fx, [fx.seats.L1]));
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SEAT_LOCK_EXPIRED');
      expect(await h.prisma.booking.count()).toBe(0);
    });

    it("another user's hold cannot be used (and the owner can still book)", async () => {
      const owner = await createUser(h.prisma);
      await lockSeats(api, fx.trip.id, owner, [fx.seats.L1]);

      const thief = await create(fx.customer.token, bookingBody(fx, [fx.seats.L1]));
      expect(thief.status).toBe(409);
      expect(thief.body.error.code).toBe('SEAT_LOCK_EXPIRED');
      expect(await h.prisma.booking.count()).toBe(0);
      const seat = await h.prisma.tripSeat.findUniqueOrThrow({ where: { id: fx.seats.L1 } });
      expect(seat).toMatchObject({ status: 'LOCKED', lockedByUserId: owner.id, bookingId: null });

      expect((await create(owner.token, bookingBody(fx, [fx.seats.L1]))).status).toBe(201);
    });

    it('rejects a hold that has expired, and a seat held but not part of the booking', async () => {
      await lockSeats(api, fx.trip.id, fx.customer, [fx.seats.L1]);
      await h.prisma.tripSeat.update({ where: { id: fx.seats.L1 }, data: { lockExpiresAt: new Date(Date.now() - 1000) } });
      expect((await create(fx.customer.token, bookingBody(fx, [fx.seats.L1]))).body.error.code).toBe('SEAT_LOCK_EXPIRED');

      await lockSeats(api, fx.trip.id, fx.customer, [fx.seats.L2]);
      const res = await create(fx.customer.token, bookingBody(fx, [fx.seats.L3]));
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SEAT_LOCK_EXPIRED');
    });

    it('is idempotent for the same idempotencyKey (also under concurrency)', async () => {
      const seatIds = [fx.seats.L1];
      await lockSeats(api, fx.trip.id, fx.customer, seatIds);
      const body = bookingBody(fx, seatIds, { idempotencyKey: 'key-123' });
      const first = await create(fx.customer.token, body);
      const second = await create(fx.customer.token, body);
      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(second.body.data.id).toBe(first.body.data.id);
      expect(await h.prisma.booking.count()).toBe(1);

      await h.prisma.booking.deleteMany();
      await h.prisma.tripSeat.updateMany({ data: { status: 'AVAILABLE', bookingId: null, lockedByUserId: null, lockExpiresAt: null } });
      await lockSeats(api, fx.trip.id, fx.customer, seatIds);
      const racing = await Promise.all(
        [1, 2, 3, 4].map(() => create(fx.customer.token, bookingBody(fx, seatIds, { idempotencyKey: 'key-race' }))),
      );
      expect(racing.map((r) => r.status)).toEqual([201, 201, 201, 201]);
      expect(new Set(racing.map((r) => r.body.data.id)).size).toBe(1);
      expect(await h.prisma.booking.count({ where: { idempotencyKey: 'key-race' } })).toBe(1);
    });

    describe('passenger / contact validation', () => {
      const seatIds = () => [fx.seats.L1];
      const withPassenger = (over: Record<string, unknown>) => {
        const body = bookingBody(fx, seatIds());
        body.passengers = [{ ...passengerFor(fx.seats.L1), ...over }];
        return body;
      };
      beforeEach(async () => {
        await lockSeats(api, fx.trip.id, fx.customer, seatIds());
      });

      it.each([
        ['mobile starting with 5', { mobile: '5123456789' }],
        ['mobile too short', { mobile: '98765' }],
        ['age 0', { age: 0 }],
        ['age 150', { age: 150 }],
        ['non-numeric age', { age: 'abc' }],
        ['invalid gender', { gender: 'ROBOT' }],
        ['invalid email', { email: 'not-an-email' }],
        ['name with digits', { name: 'R2D2' }],
        ['too-short name', { name: 'A' }],
        ['bad seat id', { seatId: 'not-a-uuid' }],
      ])('rejects %s with 400', async (_label, over) => {
        const res = await create(fx.customer.token, withPassenger(over));
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
      });

      it('rejects empty passengers, bad contact details and duplicate seats', async () => {
        expect((await create(fx.customer.token, { ...bookingBody(fx, seatIds()), passengers: [] })).status).toBe(400);
        expect((await create(fx.customer.token, bookingBody(fx, seatIds(), { contactPhone: '12345' }))).status).toBe(400);
        expect((await create(fx.customer.token, bookingBody(fx, seatIds(), { contactEmail: 'x' }))).status).toBe(400);
        const dup = bookingBody(fx, seatIds());
        dup.passengers = [passengerFor(fx.seats.L1, 0), passengerFor(fx.seats.L1, 1)];
        const res = await create(fx.customer.token, dup);
        expect(res.status).toBe(400);
        expect(await h.prisma.booking.count()).toBe(0);
      });
    });

    it('rejects more seats than MAX_SEATS_PER_BOOKING (3): 409 at lock, 400 at create', async () => {
      const all = [fx.seats.L1, fx.seats.L2, fx.seats.L3, fx.seats.D1];
      const lock = await api.post(`/trips/${fx.trip.id}/seats/lock`, fx.customer.token, { seatIds: all });
      expect(lock.status).toBe(409);
      expect(lock.body.error.code).toBe('TOO_MANY_SEATS');
      const res = await create(fx.customer.token, bookingBody(fx, all));
      expect(res.status).toBe(400);
      expect(await h.prisma.booking.count()).toBe(0);
    });

    it('rejects boarding / dropping points from another route', async () => {
      const seatIds = [fx.seats.L1];
      await lockSeats(api, fx.trip.id, fx.customer, seatIds);
      const badBoarding = await create(fx.customer.token, bookingBody(fx, seatIds, { boardingPointId: fx.reverseBoarding.id }));
      expect(badBoarding.status).toBe(400);
      const badDropping = await create(fx.customer.token, bookingBody(fx, seatIds, { droppingPointId: fx.reverseDropping.id }));
      expect(badDropping.status).toBe(400);
      expect(await h.prisma.booking.count()).toBe(0);
      expect((await create(fx.customer.token, bookingBody(fx, seatIds, { boardingPointId: fx.boarding[1].id, droppingPointId: fx.dropping[1].id }))).status).toBe(201);
    });

    it('rejects an inactive boarding point, unknown trip and a departed trip', async () => {
      const seatIds = [fx.seats.L1];
      await lockSeats(api, fx.trip.id, fx.customer, seatIds);
      await h.prisma.boardingPoint.update({ where: { id: fx.boarding[0].id }, data: { isActive: false } });
      expect((await create(fx.customer.token, bookingBody(fx, seatIds))).status).toBe(400);
      expect((await create(fx.customer.token, bookingBody(fx, seatIds, { tripId: '00000000-0000-4000-8000-000000000000' }))).status).toBe(404);

      await h.prisma.boardingPoint.update({ where: { id: fx.boarding[0].id }, data: { isActive: true } });
      await h.prisma.trip.update({ where: { id: fx.trip.id }, data: { departureTime: new Date(Date.now() - 60_000) } });
      const gone = await create(fx.customer.token, bookingBody(fx, seatIds));
      expect(gone.status).toBe(410);
      expect(gone.body.error.code).toBe('TRIP_DEPARTED');
    });

    it("a user cannot read another user's booking", async () => {
      const b = await holdAndBook(api, fx, fx.customer, ['L1']);
      const other = await createUser(h.prisma);
      expect((await api.get(`/bookings/${b.id}`, other.token)).status).toBe(404);
      expect((await api.get(`/bookings/${b.id}`, fx.admin.token)).status).toBe(200);
      expect((await api.get(`/bookings/${b.id}`)).status).toBe(401);
      const theirs = await api.get('/bookings/my', other.token);
      expect(theirs.body.data).toEqual([]);
    });

    it('a second booking attempt by the same user supersedes their earlier pending booking', async () => {
      const first = await holdAndBook(api, fx, fx.customer, ['L1']);
      await lockSeats(api, fx.trip.id, fx.customer, [fx.seats.L2]);
      const second = await create(fx.customer.token, bookingBody(fx, [fx.seats.L2]));
      expect(second.status).toBe(201);
      const old = await h.prisma.booking.findUniqueOrThrow({ where: { id: first.id } });
      expect(old.status).toBe('CANCELLED');
      expect(await h.prisma.tripSeat.count({ where: { bookingId: first.id } })).toBe(0);
    });
  });
});
