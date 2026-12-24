import { Api, boot, createTrip, Fixture, futureDeparture, Harness, resetAndSeed } from './helpers/harness';

describe('Bus search', () => {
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

  const search = (query: Record<string, string | number | boolean>) =>
    api.get('/trips/search', undefined, { from: 'Indore', to: 'Pune', date: fx.trip.date, ...query });

  /** Adds a second, cheaper non-AC seater trip departing at 14:00 IST the same day. */
  const addAfternoonTrip = () =>
    createTrip(h.prisma, {
      busId: fx.nonAcBus.id,
      routeId: fx.route.id,
      departureTime: futureDeparture(3, 14),
      fares: { seater: 0, sleeperSingle: 500, sleeperDouble: 900 },
    });

  it('returns the fixture trip for the right route and date', async () => {
    const res = await search({});
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    const t = res.body.data[0];
    expect(t).toMatchObject({
      id: fx.trip.id,
      isActive: true,
      journeyDate: fx.trip.date,
      route: { source: 'Indore', destination: 'Pune' },
      bus: { registrationNumber: 'MP09TEST0001', busType: 'SLEEPER', isAc: true },
      fromPrice: 800,
      totalSeats: 4,
      availableSeats: 4,
      fares: { sleeperSingle: 800, sleeperDouble: 1500 },
    });
    expect(t.boardingPoints.map((p: any) => p.name)).toEqual(['Vijay Nagar', 'Bhawarkuan']);
    expect(t.droppingPoints).toHaveLength(2);
  });

  it('is case-insensitive on city names and returns nothing for other dates / the reverse direction', async () => {
    expect((await search({ from: 'indore', to: 'PUNE' })).body.data).toHaveLength(1);
    const other = new Date(fx.trip.departureTime.getTime() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect((await search({ date: other })).body.data).toEqual([]);
    expect((await search({ from: 'Pune', to: 'Indore' })).body.data).toEqual([]);
  });

  it('availableSeats excludes held and booked seats but counts expired holds', async () => {
    const other = fx.customer.id;
    await h.prisma.tripSeat.update({
      where: { id: fx.seats.L1 },
      data: { status: 'LOCKED', lockedByUserId: other, lockExpiresAt: new Date(Date.now() + 60_000) },
    });
    await h.prisma.tripSeat.update({ where: { id: fx.seats.L2 }, data: { status: 'BOOKED' } });
    await h.prisma.tripSeat.update({
      where: { id: fx.seats.L3 },
      data: { status: 'LOCKED', lockedByUserId: other, lockExpiresAt: new Date(Date.now() - 60_000) },
    });
    const res = await search({});
    expect(res.body.data[0].availableSeats).toBe(2); // L3 (expired hold) + D1
  });

  it('filters by isAc', async () => {
    await addAfternoonTrip();
    const ac = await search({ isAc: true });
    expect(ac.body.data.map((t: any) => t.id)).toEqual([fx.trip.id]);
    const nonAc = await search({ isAc: false });
    expect(nonAc.body.data).toHaveLength(1);
    expect(nonAc.body.data[0].bus.isAc).toBe(false);
    expect((await search({})).body.data).toHaveLength(2);
  });

  it('filters by busType', async () => {
    await addAfternoonTrip();
    const sleeper = await search({ busType: 'SLEEPER' });
    expect(sleeper.body.data.map((t: any) => t.bus.busType)).toEqual(['SLEEPER']);
    const seater = await search({ busType: 'SEATER' });
    expect(seater.body.data.map((t: any) => t.bus.busType)).toEqual(['SEATER']);
    expect((await search({ busType: 'BOGUS' })).status).toBe(400);
  });

  it('filters by price range and departure slot', async () => {
    const cheap = await addAfternoonTrip();
    const maxed = await search({ maxPrice: 600 });
    expect(maxed.body.data.map((t: any) => t.id)).toEqual([cheap.id]);
    const minned = await search({ minPrice: 600 });
    expect(minned.body.data.map((t: any) => t.id)).toEqual([fx.trip.id]);
    expect((await search({ minPrice: 1000 })).body.data).toEqual([]);

    expect((await search({ slots: 'MORNING' })).body.data.map((t: any) => t.id)).toEqual([fx.trip.id]);
    expect((await search({ slots: 'AFTERNOON' })).body.data.map((t: any) => t.id)).toEqual([cheap.id]);
    expect((await search({ slots: 'MORNING,AFTERNOON' })).body.data).toHaveLength(2);
    expect((await search({ slots: 'LUNCH' })).status).toBe(400);
  });

  it('sorts by price (asc) and by departure (default)', async () => {
    const cheap = await addAfternoonTrip();
    const byPrice = await search({ sort: 'price' });
    expect(byPrice.body.data.map((t: any) => t.id)).toEqual([cheap.id, fx.trip.id]);
    const byDeparture = await search({});
    expect(byDeparture.body.data.map((t: any) => t.id)).toEqual([fx.trip.id, cheap.id]);
    expect((await search({ sort: 'nonsense' })).status).toBe(400);
  });

  it('excludes inactive trips, trips on inactive buses/routes and already-departed trips', async () => {
    await h.prisma.trip.update({ where: { id: fx.trip.id }, data: { isActive: false } });
    expect((await search({})).body.data).toEqual([]);
    await h.prisma.trip.update({ where: { id: fx.trip.id }, data: { isActive: true } });
    expect((await search({})).body.data).toHaveLength(1);

    await h.prisma.bus.update({ where: { id: fx.bus.id }, data: { isActive: false } });
    expect((await search({})).body.data).toEqual([]);
    await h.prisma.bus.update({ where: { id: fx.bus.id }, data: { isActive: true } });

    await h.prisma.route.update({ where: { id: fx.route.id }, data: { isActive: false } });
    expect((await search({})).body.data).toEqual([]);
    await h.prisma.route.update({ where: { id: fx.route.id }, data: { isActive: true } });

    // A trip that left an hour ago (journeyDate = its IST date) must not be offered.
    const departed = await createTrip(h.prisma, {
      busId: fx.nonAcBus.id,
      routeId: fx.route.id,
      departureTime: new Date(Date.now() - 3_600_000),
      durationHours: 10,
    });
    const departedDate = new Date(departed.departureTime.getTime() + 330 * 60_000).toISOString().slice(0, 10);
    const res = await api.get('/trips/search', undefined, { from: 'Indore', to: 'Pune', date: departedDate });
    expect(res.status).toBe(200);
    expect(res.body.data.map((t: any) => t.id)).not.toContain(departed.id);
  });

  describe('validation', () => {
    it('rejects identical source and destination', async () => {
      const res = await search({ from: 'Indore', to: 'indore' });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toMatch(/different/i);
    });

    it('rejects unknown cities', async () => {
      expect((await search({ from: 'Atlantis' })).status).toBe(400);
      expect((await search({ to: 'Gotham' })).status).toBe(400);
    });

    it.each(['22-12-2026', '2026/12/22', 'tomorrow', ''])('rejects malformed date %p', async (date) => {
      const res = await search({ date });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('rejects a missing date / cities and negative prices', async () => {
      expect((await api.get('/trips/search', undefined, { from: 'Indore', to: 'Pune' })).status).toBe(400);
      expect((await api.get('/trips/search', undefined, { date: fx.trip.date })).status).toBe(400);
      expect((await search({ minPrice: -5 })).status).toBe(400);
    });
  });

  it('GET /trips/:id returns public trip detail; inactive or unknown trips are 404', async () => {
    expect((await api.get(`/trips/${fx.trip.id}`)).body.data.id).toBe(fx.trip.id);
    expect((await api.get('/trips/not-a-uuid')).status).toBe(400);
    expect((await api.get('/trips/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    await h.prisma.trip.update({ where: { id: fx.trip.id }, data: { isActive: false } });
    expect((await api.get(`/trips/${fx.trip.id}`)).status).toBe(404);
  });
});
