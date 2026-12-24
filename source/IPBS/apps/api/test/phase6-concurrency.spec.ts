import { Fixture, Harness, TestUser, boot, futureDeparture, resetAndSeed } from './helpers/harness';
import { makeFinanceKit } from './commission.helpers';

/** Phase 6 – concurrent trip scheduling: a bus or a crew member can never be double-booked, however the requests interleave. */
describe('Phase 6 concurrency: trip scheduling', () => {
  let h: Harness;
  let fx: Fixture;
  let f: ReturnType<typeof makeFinanceKit>;
  let admin: TestUser;
  let A: Awaited<ReturnType<ReturnType<typeof makeFinanceKit>['ownerWithTrip']>>;
  const api = () => f.k.api;

  beforeAll(async () => {
    h = await boot();
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    f = makeFinanceKit(h, fx);
    f.k.engine().invalidateAll();
    ({ admin } = await f.k.baseUsers(fx));
    A = await f.ownerWithTrip('P6CON');
    await f.seedAgreement(A.owner.id, [{ rate: 10 }]);
  });

  const trip = (busId: string, depDays: number, hour: number, extra: Record<string, unknown> = {}) => {
    const dep = futureDeparture(depDays, hour);
    return { busId, routeId: fx.route.id, departureTime: dep.toISOString(), arrivalTime: new Date(dep.getTime() + 600 * 60_000).toISOString(), seaterFare: 0, sleeperSingleFare: 800, sleeperDoubleFare: 1500, ...extra };
  };
  const noOverlap = async (busId: string, after: number) => {
    const trips = await h.prisma.trip.findMany({ where: { busId, isActive: true, departureTime: { gt: new Date(Date.now() + after * 86_400_000) } }, orderBy: { departureTime: 'asc' } });
    for (let i = 1; i < trips.length; i++) expect(trips[i].departureTime.getTime()).toBeGreaterThanOrEqual(trips[i - 1].arrivalTime.getTime());
    return trips.length;
  };

  it('simultaneous identical trips for one bus create exactly one', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => api().post('/admin/trips', admin.token, trip(A.bus.id, 12, 20))));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status !== 201).every((r) => r.status === 409 && r.body.error.code === 'BUS_CONFLICT')).toBe(true);
    expect(await noOverlap(A.bus.id, 10)).toBe(1);
  });

  it('overlapping (not identical) simultaneous trips for one bus: only one survives', async () => {
    const bodies = [trip(A.bus.id, 13, 18), trip(A.bus.id, 13, 21), trip(A.bus.id, 13, 23)]; // 10-hour trips: all overlap
    const results = await Promise.all(bodies.map((b) => api().post('/admin/trips', admin.token, b)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await noOverlap(A.bus.id, 10)).toBe(1);
  });

  it('non-overlapping simultaneous trips for one bus all succeed (the lock does not serialise unrelated work)', async () => {
    const results = await Promise.all([14, 15, 16, 17].map((d) => api().post('/admin/trips', admin.token, trip(A.bus.id, d, 20))));
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(await noOverlap(A.bus.id, 10)).toBe(4);
  });

  it('one driver cannot be put on two buses at the same time', async () => {
    const driver = await h.prisma.driver.create({ data: { ownerId: A.owner.id, name: 'Race Driver', phone: '9000000001', licenseNumber: 'MP-DL-RACE-1' } as never });
    const bus2 = await h.prisma.bus.create({ data: { ownerId: A.owner.id, approvalStatus: 'APPROVED', registrationNumber: 'MP09RACE02', name: 'Second bus', busType: 'SLEEPER', isAc: true, seatLayoutId: A.bus.seatLayoutId } });
    const results = await Promise.all([
      api().post('/admin/trips', admin.token, trip(A.bus.id, 18, 20, { driverId: driver.id })),
      api().post('/admin/trips', admin.token, trip(bus2.id, 18, 22, { driverId: driver.id })),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe('CREW_CONFLICT');
  });

  it('concurrent schedule generation for one bus never overlaps trips', async () => {
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const mk = (name: string) => api().post('/admin/trip-schedules', admin.token, {
      name, busId: A.bus.id, routeId: fx.route.id, kind: 'DAILY', startDate: day(20), endDate: day(24), departureTime: '21:00', seaterFare: 0, sleeperSingleFare: 800, sleeperDoubleFare: 1500,
    });
    const res = await Promise.all([mk('Schedule one'), mk('Schedule two'), mk('Schedule three')]);
    expect(res.every((r) => r.status === 201)).toBe(true);
    expect(await noOverlap(A.bus.id, 15)).toBe(5); // one trip per day, whichever schedule won each day
  });

  it('a re-time that would collide with a concurrent new trip never produces an overlap', async () => {
    const t1 = await api().post('/admin/trips', admin.token, trip(A.bus.id, 25, 20));
    expect(t1.status).toBe(201);
    const target = trip(A.bus.id, 26, 20);
    const other = trip(A.bus.id, 26, 22); // overlaps `target`
    const results = await Promise.all([
      api().post('/admin/trips', admin.token, other),
      api().call('patch', `/admin/trips/${t1.body.data.id}`, { token: admin.token, body: { departureTime: target.departureTime, arrivalTime: target.arrivalTime } }),
    ]);
    expect(results.filter((r) => r.status === 409)).toHaveLength(1);
    // either the re-time won (one trip) or the new trip won (the original stays where it was, so two) – never an overlap
    expect([1, 2]).toContain(await noOverlap(A.bus.id, 20));
  });
});
