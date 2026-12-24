import {
  Api,
  boot,
  createTrip,
  createUser,
  Fixture,
  flattenSeatMap,
  futureDeparture,
  Harness,
  lockSeats,
  resetAndSeed,
} from './helpers/harness';

describe('Seat availability & admin seat management', () => {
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

  const seatMap = async (token?: string) => {
    const res = await api.get(`/trips/${fx.trip.id}/seats`, token);
    expect(res.status).toBe(200);
    return res.body.data as { decks: { seats: any[] }[]; summary: Record<string, number> };
  };
  const dbSeat = (n: keyof Fixture['seats']) => h.prisma.tripSeat.findUniqueOrThrow({ where: { id: fx.seats[n] } });

  it('shows a fresh trip as fully AVAILABLE to anonymous visitors', async () => {
    const map = await seatMap();
    const seats = flattenSeatMap(map);
    expect([...seats.keys()].sort()).toEqual(['D1', 'L1', 'L2', 'L3']);
    for (const s of seats.values()) {
      expect(s.status).toBe('AVAILABLE');
      expect(s.heldByMe).toBe(false);
    }
    expect(seats.get('L1')).toMatchObject({ seatType: 'SLEEPER_SINGLE', deck: 'LOWER', price: 800 });
    expect(seats.get('D1')).toMatchObject({ seatType: 'SLEEPER_DOUBLE', price: 1500, colSpan: 2 });
    expect(map.summary).toEqual({ total: 4, available: 4, locked: 0, booked: 0, blocked: 0, reserved: 0 });
  });

  it('reflects AVAILABLE / LOCKED / BOOKED / BLOCKED and scopes heldByMe to the owner', async () => {
    const other = await createUser(h.prisma);
    const lockExpiresAt = new Date(Date.now() + 5 * 60_000);
    await h.prisma.tripSeat.update({ where: { id: fx.seats.L1 }, data: { status: 'LOCKED', lockedByUserId: other.id, lockExpiresAt } });
    await h.prisma.tripSeat.update({ where: { id: fx.seats.L2 }, data: { status: 'BOOKED' } });
    await h.prisma.tripSeat.update({ where: { id: fx.seats.L3 }, data: { status: 'BLOCKED', blockReason: 'Reserved' } });

    const asCustomer = flattenSeatMap(await seatMap(fx.customer.token));
    expect(asCustomer.get('L1')).toMatchObject({ status: 'LOCKED', heldByMe: false });
    expect(asCustomer.get('L1')).not.toHaveProperty('lockExpiresAt');
    expect(asCustomer.get('L2')).toMatchObject({ status: 'BOOKED', heldByMe: false });
    expect(asCustomer.get('L3')).toMatchObject({ status: 'BLOCKED', heldByMe: false });
    expect(asCustomer.get('D1')).toMatchObject({ status: 'AVAILABLE', heldByMe: false });
    // Block reason / passenger info never leak on the public map.
    expect(asCustomer.get('L3')).not.toHaveProperty('blockReason');

    const asOwner = flattenSeatMap(await seatMap(other.token));
    expect(asOwner.get('L1')).toMatchObject({ status: 'LOCKED', heldByMe: true });
    expect(new Date(asOwner.get('L1').lockExpiresAt).getTime()).toBe(lockExpiresAt.getTime());
    expect(asOwner.get('L2').heldByMe).toBe(false);

    const asAnon = flattenSeatMap(await seatMap());
    expect(asAnon.get('L1')).toMatchObject({ status: 'LOCKED', heldByMe: false });

    const map = await seatMap();
    expect(map.summary).toEqual({ total: 4, available: 1, locked: 1, booked: 1, blocked: 1, reserved: 0 });
  });

  it('shows an expired hold as AVAILABLE and lets another user take it', async () => {
    const other = await createUser(h.prisma);
    await h.prisma.tripSeat.update({
      where: { id: fx.seats.L1 },
      data: { status: 'LOCKED', lockedByUserId: other.id, lockExpiresAt: new Date(Date.now() - 1000) },
    });
    const seats = flattenSeatMap(await seatMap(other.token));
    expect(seats.get('L1')).toMatchObject({ status: 'AVAILABLE', heldByMe: false });

    const res = await api.post(`/trips/${fx.trip.id}/seats/lock`, fx.customer.token, { seatIds: [fx.seats.L1] });
    expect(res.status).toBe(201);
    expect((await dbSeat('L1')).lockedByUserId).toBe(fx.customer.id);
  });

  it('an API lock appears as heldByMe for the owner and LOCKED for everyone else', async () => {
    const other = await createUser(h.prisma);
    const lock = await api.post(`/trips/${fx.trip.id}/seats/lock`, fx.customer.token, { seatIds: [fx.seats.L1, fx.seats.D1] });
    expect(lock.status).toBe(201);
    expect(lock.body.data.lockMinutes).toBe(10);
    const ttl = new Date(lock.body.data.lockExpiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(9 * 60_000);
    expect(ttl).toBeLessThanOrEqual(10 * 60_000);

    const mine = flattenSeatMap(await seatMap(fx.customer.token));
    expect(mine.get('L1').heldByMe).toBe(true);
    expect(mine.get('D1').heldByMe).toBe(true);
    expect(mine.get('L2').heldByMe).toBe(false);
    const theirs = flattenSeatMap(await seatMap(other.token));
    expect(theirs.get('L1')).toMatchObject({ status: 'LOCKED', heldByMe: false });
  });

  describe('lock / unlock', () => {
    it('requires authentication and validates the payload', async () => {
      expect((await api.post(`/trips/${fx.trip.id}/seats/lock`, undefined, { seatIds: [fx.seats.L1] })).status).toBe(401);
      expect((await api.post(`/trips/${fx.trip.id}/seats/lock`, fx.customer.token, { seatIds: [] })).status).toBe(400);
      expect((await api.post(`/trips/${fx.trip.id}/seats/lock`, fx.customer.token, { seatIds: ['nope'] })).status).toBe(400);
      expect((await api.post(`/trips/${fx.trip.id}/seats/lock`, fx.customer.token, {})).status).toBe(400);
    });

    it('rejects seats that belong to another trip (404) and trips that already departed (410)', async () => {
      const otherTrip = await createTrip(h.prisma, { busId: fx.nonAcBus.id, routeId: fx.route.id, departureTime: futureDeparture(5, 9) });
      const foreign = otherTrip.seats[0].id;
      expect((await api.post(`/trips/${fx.trip.id}/seats/lock`, fx.customer.token, { seatIds: [foreign] })).status).toBe(404);

      const past = await createTrip(h.prisma, { busId: fx.nonAcBus.id, routeId: fx.route.id, departureTime: new Date(Date.now() - 3_600_000) });
      const res = await api.post(`/trips/${past.id}/seats/lock`, fx.customer.token, { seatIds: [past.seats[0].id] });
      expect(res.status).toBe(410);
      expect(res.body.error.code).toBe('TRIP_DEPARTED');
    });

    it('enforces MAX_SEATS_PER_BOOKING (3 in the test env)', async () => {
      const res = await api.post(`/trips/${fx.trip.id}/seats/lock`, fx.customer.token, {
        seatIds: [fx.seats.L1, fx.seats.L2, fx.seats.L3, fx.seats.D1],
      });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('TOO_MANY_SEATS');
      expect(await h.prisma.tripSeat.count({ where: { status: 'LOCKED' } })).toBe(0);
    });

    it('a new lock replaces the user\'s previous holds on the trip', async () => {
      await lockSeats(api, fx.trip.id, fx.customer, [fx.seats.L1]);
      await lockSeats(api, fx.trip.id, fx.customer, [fx.seats.L2]);
      expect((await dbSeat('L1')).status).toBe('AVAILABLE');
      expect((await dbSeat('L2')).status).toBe('LOCKED');
    });

    it('is all-or-nothing: a partly unavailable selection locks nothing', async () => {
      const other = await createUser(h.prisma);
      await lockSeats(api, fx.trip.id, other, [fx.seats.L2]);
      const res = await api.post(`/trips/${fx.trip.id}/seats/lock`, fx.customer.token, { seatIds: [fx.seats.L1, fx.seats.L2] });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SEAT_UNAVAILABLE');
      expect(res.body.error.details.unavailable).toEqual(['L2']);
      expect((await dbSeat('L1')).status).toBe('AVAILABLE');
      expect((await dbSeat('L2')).lockedByUserId).toBe(other.id);
    });

    it('unlock releases only the caller\'s own holds', async () => {
      const other = await createUser(h.prisma);
      await lockSeats(api, fx.trip.id, fx.customer, [fx.seats.L1]);
      await lockSeats(api, fx.trip.id, other, [fx.seats.L2]);

      const res = await api.post(`/trips/${fx.trip.id}/seats/unlock`, fx.customer.token, { seatIds: [fx.seats.L1, fx.seats.L2] });
      expect(res.status).toBe(201);
      expect(res.body.data.released).toBe(1);
      expect((await dbSeat('L1')).status).toBe('AVAILABLE');
      const l2 = await dbSeat('L2');
      expect(l2.status).toBe('LOCKED');
      expect(l2.lockedByUserId).toBe(other.id);
    });
  });

  describe('admin block / release', () => {
    const block = (token: string, seatIds: string[], reason?: string) =>
      api.post(`/admin/trips/${fx.trip.id}/seats/block`, token, { seatIds, ...(reason ? { reason } : {}) });
    const release = (token: string, seatIds: string[]) => api.post(`/admin/trips/${fx.trip.id}/seats/release`, token, { seatIds });

    it('blocks seats so they show BLOCKED and cannot be locked, then releases them', async () => {
      const res = await block(fx.admin.token, [fx.seats.L1, fx.seats.L2], 'Staff seats');
      expect(res.status).toBe(201);
      expect(res.body.data.blocked).toBe(2);
      expect(await dbSeat('L1')).toMatchObject({ status: 'BLOCKED', blockReason: 'Staff seats' });

      const seats = flattenSeatMap(await seatMap(fx.customer.token));
      expect(seats.get('L1').status).toBe('BLOCKED');
      expect((await seatMap()).summary.blocked).toBe(2);

      const lock = await api.post(`/trips/${fx.trip.id}/seats/lock`, fx.customer.token, { seatIds: [fx.seats.L1] });
      expect(lock.status).toBe(409);
      expect(lock.body.error.code).toBe('SEAT_UNAVAILABLE');

      const admin = await api.get(`/admin/trips/${fx.trip.id}/seats`, fx.admin.token);
      expect(admin.status).toBe(200);
      expect(flattenSeatMap(admin.body.data).get('L1').blockReason).toBe('Staff seats');

      const rel = await release(fx.admin.token, [fx.seats.L1]);
      expect(rel.status).toBe(201);
      expect(rel.body.data.released).toBe(1);
      expect(await dbSeat('L1')).toMatchObject({ status: 'AVAILABLE', blockReason: null });
      expect((await api.post(`/trips/${fx.trip.id}/seats/lock`, fx.customer.token, { seatIds: [fx.seats.L1] })).status).toBe(201);
      expect((await dbSeat('L2')).status).toBe('BLOCKED');
    });

    it('cannot block seats that are booked or actively held, and is all-or-nothing', async () => {
      await h.prisma.tripSeat.update({ where: { id: fx.seats.L2 }, data: { status: 'BOOKED' } });
      await lockSeats(api, fx.trip.id, fx.customer, [fx.seats.L3]);

      const booked = await block(fx.admin.token, [fx.seats.L1, fx.seats.L2]);
      expect(booked.status).toBe(409);
      expect((await dbSeat('L1')).status).toBe('AVAILABLE');
      expect((await block(fx.admin.token, [fx.seats.L3])).status).toBe(409);
      expect((await dbSeat('L3')).lockedByUserId).toBe(fx.customer.id);
    });

    it('can block a seat whose hold expired', async () => {
      await h.prisma.tripSeat.update({
        where: { id: fx.seats.L1 },
        data: { status: 'LOCKED', lockedByUserId: fx.customer.id, lockExpiresAt: new Date(Date.now() - 1000) },
      });
      expect((await block(fx.admin.token, [fx.seats.L1])).status).toBe(201);
      expect(await dbSeat('L1')).toMatchObject({ status: 'BLOCKED', lockedByUserId: null });
    });

    it('is restricted to admins', async () => {
      expect((await block(fx.customer.token, [fx.seats.L1])).status).toBe(403);
      expect((await release(fx.customer.token, [fx.seats.L1])).status).toBe(403);
      expect((await api.post(`/admin/trips/${fx.trip.id}/seats/block`, undefined, { seatIds: [fx.seats.L1] })).status).toBe(401);
      expect((await dbSeat('L1')).status).toBe('AVAILABLE');
    });

    it('release only affects BLOCKED seats (never booked ones)', async () => {
      await h.prisma.tripSeat.update({ where: { id: fx.seats.L2 }, data: { status: 'BOOKED' } });
      const res = await release(fx.admin.token, [fx.seats.L2]);
      expect(res.body.data.released).toBe(0);
      expect((await dbSeat('L2')).status).toBe('BOOKED');
    });
  });
});
