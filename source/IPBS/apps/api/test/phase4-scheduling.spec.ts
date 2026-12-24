import { SchedulesService } from '../src/trips/schedules.service';
import { BusinessClock } from '../src/common/business-clock';
import { Fixture, Harness, TestUser, boot, futureDeparture, istDate, resetAndSeed } from './helpers/harness';
import { makeFinanceKit } from './commission.helpers';

const ymd = (offsetDays: number) => istDate(new Date(Date.now() + offsetDays * 86_400_000));

describe('recurrence dates (pure)', () => {
  const base = { startDate: null, endDate: null, daysOfWeek: [] as number[], customDates: [] as string[] };
  it('daily covers every day of the window, bounded by start and end', () => {
    expect(SchedulesService.datesFor({ ...base, kind: 'DAILY', startDate: '2030-01-02', endDate: '2030-01-04' }, '2030-01-01', '2030-01-10')).toEqual(['2030-01-02', '2030-01-03', '2030-01-04']);
  });
  it('weekly keeps only the chosen weekdays (0 = Sunday)', () => {
    // 2030-01-07 is a Monday.
    expect(SchedulesService.datesFor({ ...base, kind: 'WEEKLY', startDate: '2030-01-01', daysOfWeek: [1, 5] }, '2030-01-01', '2030-01-14')).toEqual(['2030-01-04', '2030-01-07', '2030-01-11', '2030-01-14']);
  });
  it('custom / once use only the listed dates inside the window', () => {
    expect(SchedulesService.datesFor({ ...base, kind: 'CUSTOM', customDates: ['2030-02-01', '2030-01-05', '2030-03-01'] }, '2030-01-01', '2030-02-28')).toEqual(['2030-01-05', '2030-02-01']);
  });
  it('wall-clock times stay local across zones and daylight saving', () => {
    const tz = 'America/New_York';
    const winter = BusinessClock.zonedInstant('2030-01-15', '21:00', tz);
    const summer = BusinessClock.zonedInstant('2030-07-15', '21:00', tz);
    expect(winter.toISOString()).toBe('2030-01-16T02:00:00.000Z'); // UTC-5
    expect(summer.toISOString()).toBe('2030-07-16T01:00:00.000Z'); // UTC-4
    expect(BusinessClock.hhmm(summer, tz)).toBe('21:00');
    expect(BusinessClock.zonedInstant('2030-03-10', '02:30', tz).getTime()).toBeGreaterThan(0); // non-existent local time still resolves
  });
});

describe('Trip scheduling API (Phase 4)', () => {
  let h: Harness;
  let fx: Fixture;
  let f: ReturnType<typeof makeFinanceKit>;
  let admin: TestUser;
  let approver: TestUser;
  let A: Awaited<ReturnType<ReturnType<typeof makeFinanceKit>['ownerWithTrip']>>;
  let ownerA: TestUser;

  beforeAll(async () => {
    h = await boot();
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    f = makeFinanceKit(h, fx);
    f.k.engine().invalidateAll();
    ({ admin, approver } = await f.k.baseUsers(fx));
    A = await f.ownerWithTrip('P4SCH');
    await f.seedAgreement(A.owner.id, [{ rate: 10 }]);
    ownerA = await f.k.staff('BUS_OWNER', 'owner-sch@test.ipbs.dev', A.owner.id);
  });

  const api = () => f.k.api;
  const body = (o: Record<string, unknown> = {}) => ({
    name: 'Night service', busId: A.bus.id, routeId: fx.route.id, kind: 'DAILY', startDate: ymd(1), endDate: ymd(5), departureTime: '21:00',
    seaterFare: 0, sleeperSingleFare: 800, sleeperDoubleFare: 1500, ...o,
  });
  const create = (token: string, o: Record<string, unknown> = {}) => api().post('/admin/trip-schedules', token, body(o));
  const tripsOf = (scheduleId: string) => h.prisma.trip.findMany({ where: { scheduleId }, orderBy: { departureTime: 'asc' } });

  describe('generation', () => {
    it('daily: creates one ordinary trip per day with full seat inventory; overnight trips end the next calendar day', async () => {
      const res = await create(ownerA.token);
      expect(res.status).toBe(201);
      expect(res.body.data.summary).toMatchObject({ created: 5, conflicts: 0, invalid: 0 });
      const trips = await tripsOf(res.body.data.schedule.id);
      expect(trips).toHaveLength(5);
      expect(trips.every((t) => t.ownerId === A.owner.id && t.busId === A.bus.id)).toBe(true);
      const first = trips[0];
      expect(first.departureTime.toISOString()).toBe(new Date(`${ymd(1)}T21:00:00+05:30`).toISOString());
      expect(first.arrivalTime.getTime() - first.departureTime.getTime()).toBe(600 * 60_000); // route duration by default
      expect(istDate(first.arrivalTime)).toBe(ymd(2)); // crosses midnight
      expect(await h.prisma.tripSeat.count({ where: { tripId: first.id } })).toBe(4);
      expect(res.body.data.schedule.timezone).toBe('Asia/Kolkata');
      expect(res.body.data.schedule.generatedThrough).toBe(ymd(5)); // the pattern ends before the generation horizon
      expect(await h.prisma.auditLog.count({ where: { action: 'TRIP_SCHEDULE_CREATED', entityId: res.body.data.schedule.id } })).toBe(1);
    });

    it('weekly / custom / one-time patterns generate only their dates', async () => {
      const target = new Date(`${ymd(2)}T00:00:00Z`).getUTCDay();
      const weekly = await create(ownerA.token, { kind: 'WEEKLY', daysOfWeek: [target], startDate: ymd(1), endDate: ymd(20) });
      expect(weekly.body.data.results.map((r: { date: string }) => r.date)).toEqual([ymd(2), ymd(9), ymd(16)]);
      const custom = await create(ownerA.token, { name: 'Festival', kind: 'CUSTOM', customDates: [ymd(11), ymd(13)], startDate: undefined, endDate: undefined, departureTime: '06:00' });
      expect(custom.body.data.summary.created).toBe(2);
      const once = await create(ownerA.token, { name: 'Special', kind: 'ONCE', customDates: [ymd(14)], departureTime: '14:00' });
      expect(once.body.data.summary.created).toBe(1);
      expect((await create(ownerA.token, { kind: 'ONCE', customDates: [ymd(14), ymd(15)] })).status).toBe(400);
      expect((await create(ownerA.token, { kind: 'WEEKLY', daysOfWeek: [] })).status).toBe(400);
    });

    it('dry run reports every date and writes nothing; conflicts are listed per date and do not stop the other dates', async () => {
      // The owner's existing trip departs at +4 09:00 and runs 10 h: a 08:00 departure that day overlaps it.
      const dry = await create(ownerA.token, { departureTime: '08:00', dryRun: true });
      expect(dry.status).toBe(201);
      expect(dry.body.data.dryRun).toBe(true);
      expect(await h.prisma.tripSchedule.count()).toBe(0);
      expect(await h.prisma.trip.count({ where: { scheduleId: { not: null } } })).toBe(0);
      const clash = dry.body.data.results.find((r: { date: string }) => r.date === ymd(4));
      expect(clash).toMatchObject({ status: 'CONFLICT', code: 'BUS_CONFLICT' });
      expect(dry.body.data.summary).toMatchObject({ wouldCreate: 4, conflicts: 1 });

      const real = await create(ownerA.token, { departureTime: '08:00' });
      expect(real.body.data.summary).toMatchObject({ created: 4, conflicts: 1 });
      // Generating again is idempotent: existing trips are skipped, not duplicated.
      const again = await api().post(`/admin/trip-schedules/${real.body.data.schedule.id}/generate`, ownerA.token, {});
      expect(again.body.data.summary).toMatchObject({ created: 0, skipped: 4, conflicts: 1 });
    });

    it('a long daily trip overlapping the next day’s trip is flagged inside the same dry run', async () => {
      const dry = await create(ownerA.token, { departureTime: '21:00', durationMinutes: 30 * 60, dryRun: true, startDate: ymd(8), endDate: ymd(10) });
      expect(dry.body.data.results.map((r: { status: string }) => r.status)).toEqual(['WOULD_CREATE', 'CONFLICT', 'WOULD_CREATE']); // day 2 clashes with day 1; day 3 is clear again
    });

    it('enforces the stop sequence, the horizon and the per-run limit from configuration', async () => {
      // 90 minutes cannot contain a route whose last boarding is at +30 min and first dropping is 45 min before arrival… it can; 40 cannot.
      const tooShort = await create(ownerA.token, { durationMinutes: 40, dryRun: true });
      expect(tooShort.body.data.results.every((r: { code?: string }) => r.code === 'INVALID_STOP_SEQUENCE')).toBe(true);

      await f.k.setCfg('fleet.schedule_max_trips_per_run', 3);
      const many = await create(ownerA.token);
      expect(many.status).toBe(400);
      expect(many.body.error.code).toBe('TOO_MANY_TRIPS');
      await f.k.setCfg('fleet.schedule_max_trips_per_run', 100);

      await f.k.setCfg('fleet.schedule_max_horizon_days', 3);
      const limited = await create(ownerA.token, { startDate: ymd(1), endDate: ymd(30) });
      expect(limited.body.data.summary.created).toBe(2); // today + 2 days, starting tomorrow
      const id = limited.body.data.schedule.id;
      const beyond = await api().post(`/admin/trip-schedules/${id}/generate`, ownerA.token, { through: ymd(30) });
      expect(beyond.status).toBe(400);
      expect(beyond.body.error.code).toBe('BEYOND_HORIZON');
    });

    it('reads the departure time in the configured business timezone', async () => {
      await f.k.setCfg('platform.timezone', 'America/New_York');
      const res = await create(ownerA.token, { startDate: ymd(1), endDate: ymd(1), dryRun: true });
      const dep = new Date(res.body.data.results[0].departureTime);
      expect(BusinessClock.hhmm(dep, 'America/New_York')).toBe('21:00');
      expect(BusinessClock.hhmm(dep, 'Asia/Kolkata')).not.toBe('21:00');
    });

    it('refuses unapproved buses, inactive agreements and unknown crew exactly like manual trip creation', async () => {
      await h.prisma.bus.update({ where: { id: A.bus.id }, data: { approvalStatus: 'PENDING_APPROVAL' } });
      const pending = await create(ownerA.token, { dryRun: true });
      expect(pending.body.data.results.every((r: { code?: string }) => r.code === 'BUS_NOT_APPROVED')).toBe(true);
      await h.prisma.bus.update({ where: { id: A.bus.id }, data: { approvalStatus: 'APPROVED' } });
      await h.prisma.ownerAgreement.updateMany({ where: { ownerId: A.owner.id }, data: { status: 'TERMINATED' } });
      const noAgreement = await create(ownerA.token, { dryRun: true });
      expect(noAgreement.body.data.results.every((r: { code?: string }) => r.code === 'NO_ACTIVE_AGREEMENT')).toBe(true);
    });
  });

  describe('lifecycle', () => {
    it('pause stops generation; resume restores it; cancel switches off future trips without bookings and reports those with bookings', async () => {
      const res = await create(ownerA.token);
      const id = res.body.data.schedule.id as string;
      expect((await api().post(`/admin/trip-schedules/${id}/pause`, ownerA.token, {})).body.data.status).toBe('PAUSED');
      expect((await api().post(`/admin/trip-schedules/${id}/generate`, ownerA.token, {})).body.error.code).toBe('SCHEDULE_NOT_ACTIVE');
      expect((await api().post(`/admin/trip-schedules/${id}/resume`, ownerA.token, {})).body.data.status).toBe('ACTIVE');

      const trips = await tripsOf(id);
      const booked = trips[1];
      const seat = await h.prisma.tripSeat.findFirstOrThrow({ where: { tripId: booked.id, seatNumber: 'L1' } });
      const sale = await api().post('/admin/bookings', ownerA.token, {
        tripId: booked.id, seatIds: [seat.id], boardingPointId: fx.boarding[0].id, droppingPointId: fx.dropping[0].id,
        passengers: [{ name: 'Walk Customer', age: 30, gender: 'MALE' }], contact: { name: 'Walk Customer', phone: '9876500123' }, source: 'WALK_IN', payment: { method: 'CASH', amount: 860 },
      });
      expect(sale.status).toBe(201);

      const cancelled = await api().post(`/admin/trip-schedules/${id}/cancel`, ownerA.token, { reason: 'Service withdrawn', cancelFutureTrips: true });
      expect(cancelled.body.data).toMatchObject({ status: 'CANCELLED', switchedOffTrips: 4, tripsWithBookings: [booked.id] });
      const after = await tripsOf(id);
      expect(after.filter((t) => t.isActive).map((t) => t.id)).toEqual([booked.id]);
      expect((await api().get('/admin/trip-schedules', ownerA.token)).body.data).toHaveLength(0);
      expect((await api().get('/admin/trip-schedules', ownerA.token, { includeCancelled: true })).body.data).toHaveLength(1);
      expect((await api().post(`/admin/trip-schedules/${id}/cancel`, ownerA.token, { reason: 'again again' })).status).toBe(409);
    });

    it('duplicates a trip onto other dates at the same local time and duration, skipping what already exists', async () => {
      const dry = await api().post(`/admin/trips/${A.trip.id}/duplicate`, ownerA.token, { dates: [ymd(6), ymd(7), ymd(4)], dryRun: true });
      expect(dry.body.data.summary).toMatchObject({ wouldCreate: 2 });
      const res = await api().post(`/admin/trips/${A.trip.id}/duplicate`, ownerA.token, { dates: [ymd(6), ymd(7), ymd(4)] });
      expect(res.body.data.summary).toMatchObject({ created: 2, skipped: 1 });
      const copies = await h.prisma.trip.findMany({ where: { id: { in: res.body.data.results.filter((r: { tripId?: string }) => r.tripId).map((r: { tripId: string }) => r.tripId) } }, orderBy: { departureTime: 'asc' } });
      expect(BusinessClock.hhmm(copies[0].departureTime, 'Asia/Kolkata')).toBe('09:00');
      expect(Number(copies[0].sleeperDoubleFare)).toBe(Number(A.trip.sleeperDoubleFare));
      expect(await h.prisma.auditLog.count({ where: { action: 'TRIP_DUPLICATED', entityId: A.trip.id } })).toBe(1);
    });
  });

  describe('platform cancellation and isolation', () => {
    it('only trips.approve can cancel a trip outright; it refunds every active booking in full', async () => {
      const { booking } = await f.bookAndPay(A.fx2, fx.customer, ['L1']);
      expect((await api().post(`/admin/trips/${A.trip.id}/cancel`, ownerA.token, { reason: 'Bus broke down' })).status).toBe(403);
      const res = await api().post(`/admin/trips/${A.trip.id}/cancel`, admin.token, { reason: 'Bus broke down' });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ cancelledBookings: 1 });
      expect((await h.prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe('CANCELLED');
      expect((await h.prisma.trip.findUniqueOrThrow({ where: { id: A.trip.id } })).isActive).toBe(false);
      expect(Number((await h.prisma.refund.findFirstOrThrow({ where: { bookingId: booking.id } })).amount)).toBeGreaterThan(0);
      void approver;
    });

    it('owner B cannot schedule on, read, duplicate or cancel owner A’s buses, trips and schedules', async () => {
      const B = await f.ownerWithTrip('P4SCHB');
      await f.seedAgreement(B.owner.id, [{ rate: 10 }]);
      const ownerB = await f.k.staff('BUS_OWNER', 'owner-schb@test.ipbs.dev', B.owner.id);
      const mine = await create(ownerA.token);
      const id = mine.body.data.schedule.id as string;

      expect([403, 404]).toContain((await create(ownerB.token)).status); // A's bus
      expect([403, 404]).toContain((await api().get(`/admin/trip-schedules/${id}`, ownerB.token)).status);
      expect((await api().get('/admin/trip-schedules', ownerB.token)).body.data).toHaveLength(0);
      expect((await api().get('/admin/trip-schedules', ownerB.token, { ownerId: A.owner.id })).status).toBe(403);
      expect([403, 404]).toContain((await api().post(`/admin/trip-schedules/${id}/generate`, ownerB.token, {})).status);
      expect([403, 404]).toContain((await api().post(`/admin/trip-schedules/${id}/pause`, ownerB.token, {})).status);
      expect([403, 404]).toContain((await api().post(`/admin/trip-schedules/${id}/cancel`, ownerB.token, { reason: 'sabotage', cancelFutureTrips: true })).status);
      expect([403, 404]).toContain((await api().post(`/admin/trips/${A.trip.id}/duplicate`, ownerB.token, { dates: [ymd(9)] })).status);
      expect((await tripsOf(id)).every((t) => t.isActive)).toBe(true);
      void futureDeparture;
    });
  });
});
