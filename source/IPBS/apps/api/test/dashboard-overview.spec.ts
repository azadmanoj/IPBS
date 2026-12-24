import { Fixture, Harness, TestUser, boot, resetAndSeed } from './helpers/harness';
import { Comp, makeFinanceKit } from './commission.helpers';
import { agreementBody } from './owners.helpers';

const ymd = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

describe('Super Admin dashboard overview API (Phase 2)', () => {
  let h: Harness;
  let fx: Fixture;
  let f: ReturnType<typeof makeFinanceKit>;
  let admin: TestUser;
  let approver: TestUser;

  beforeAll(async () => {
    h = await boot();
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    f = makeFinanceKit(h, fx);
    f.k.engine().invalidateAll();
    ({ admin, approver } = await f.k.baseUsers(fx));
    await f.k.setCfg('tax.rules', [{ code: 'GST', name: 'GST', percent: 18, appliesTo: 'FARE' }]);
  });

  const ten: Comp[] = [{ label: '10% commission', rate: 10, taxCodes: ['GST'] }];
  const world = async (code: string, comps: Comp[] | null = ten) => {
    const w = await f.ownerWithTrip(code);
    if (comps) await f.seedAgreement(w.owner.id, comps);
    return w;
  };
  const get = (token: string, query: Record<string, string> = {}) => f.k.api.get('/admin/dashboard/overview', token, { to: ymd(10), ...query });
  const data = async (token = admin.token, query: Record<string, string> = {}) => {
    const res = await get(token, query);
    expect(res.status).toBe(200);
    return res.body.data;
  };
  const adminCancel = (id: string, body: object) => f.k.api.post(`/admin/bookings/${id}/cancel`, admin.token, body);

  describe('access and validation', () => {
    it('requires authentication and the dashboard permission', async () => {
      expect((await f.k.api.get('/admin/dashboard/overview')).status).toBe(401);
      expect((await get(fx.customer.token)).status).toBe(403);
      const noDash = await f.k.customPlatformUser('NoDash', ['bookings.view']);
      expect((await get(noDash.token)).status).toBe(403);
    });

    it('validates the date range and filters', async () => {
      expect((await get(admin.token, { from: '2030-02-01', to: '2030-01-01' })).status).toBe(400);
      expect((await get(admin.token, { from: 'yesterday' })).status).toBe(400);
      expect((await get(admin.token, { routeId: 'nope' })).status).toBe(400);
    });

    it('returns the definition and date basis of every metric, the business timezone and the configured currency', async () => {
      const d = await data();
      expect(d.currency).toBe('INR');
      expect(d.period).toMatchObject({ timezone: 'Asia/Kolkata', granularity: 'DAY', to: ymd(10) });
      for (const key of ['bookings', 'cancellations', 'bookedSales', 'collectionsPosted', 'platformCommission', 'ownerPayable', 'unposted', 'occupancy', 'availableSeats', 'pendingApprovals']) {
        expect(d.definitions[key]).toMatchObject({ label: expect.any(String), dateBasis: expect.any(String), definition: expect.any(String) });
      }
    });

    it('switches to monthly buckets for long ranges and fills every bucket', async () => {
      const d = await data(admin.token, { from: ymd(-200), to: ymd(0) });
      expect(d.period.granularity).toBe('MONTH');
      expect(d.trends.buckets.length).toBeGreaterThanOrEqual(7);
      expect(d.trends.buckets.every((b: { date: string }) => /^\d{4}-\d{2}$/.test(b.date))).toBe(true);
    });

    it('shows an empty database as zeros, never invented numbers', async () => {
      const d = await data();
      expect(d.operations).toMatchObject({ bookings: 0, cancellations: 0, bookedSales: 0, refundsProcessed: { count: 0, amount: 0 }, upcoming: { trips: 1, seatsBooked: 0, availableSeats: 4 } }); // the fixture's own trip, nothing booked
      expect(d.finance).toMatchObject({ collectionsPosted: 0, platformCommission: 0, ownerPayable: { net: 0 } });
      expect(d.trends.routes).toEqual([]);
    });
  });

  describe('metrics come from stored records', () => {
    it('counts bookings, booked sales, seats and trips', async () => {
      const w = await world('DASH-A');
      const one = await f.bookAndPay(w.fx2, fx.customer, ['L1']);
      const two = await f.bookAndPay(w.fx2, fx.customer, ['L2', 'L3']);
      const totals = await h.prisma.booking.findMany({ where: { id: { in: [one.booking.id, two.booking.id] } } });
      const sales = totals.reduce((n, b) => n + Number(b.totalAmount), 0);

      const d = await data();
      const own = await data(admin.token, { ownerId: w.owner.id });
      expect(d.operations.bookings).toBe(2);
      expect(d.operations.bookedSales).toBeCloseTo(sales, 2);
      expect(own.operations.occupancy).toMatchObject({ seatsBooked: 3, seatCapacity: 4, percent: 75, trips: 1 });
      expect(own.operations.upcoming).toMatchObject({ trips: 1, bookableSeats: 4, seatsBooked: 3, availableSeats: 1 });
      expect(d.operations.activeOwners).toBeGreaterThanOrEqual(2); // platform owner + DASH-A
      expect(d.operations.activeBuses).toBeGreaterThanOrEqual(2);
      expect(d.upcomingTrips.find((t: { id: string }) => t.id === w.trip.id)).toMatchObject({ seatsBooked: 3, availableSeats: 1 });
      const today = d.trends.buckets.find((b: { date: string }) => b.date === ymd(0));
      expect(today).toMatchObject({ bookings: 2 });
      expect(d.trends.routes[0]).toMatchObject({ bookings: 2, passengers: 3 });
    });

    it('posted ledger figures match the ledger; commission excludes tax and nets out refunds', async () => {
      const w = await world('DASH-B');
      const a = await f.bookAndPay(w.fx2, fx.customer, ['L1']);
      const b = await f.bookAndPay(w.fx2, fx.customer, ['L2']);
      const paid = (await h.prisma.payment.findMany({ where: { bookingId: { in: [a.booking.id, b.booking.id] } } })).reduce((n, p) => n + Number(p.amount), 0);
      const fares = (await h.prisma.booking.findMany({ where: { id: { in: [a.booking.id, b.booking.id] } } })).reduce((n, x) => n + Number(x.baseFare), 0);

      let d = await data();
      expect(d.finance.collectionsPosted).toBeCloseTo(paid, 2);
      expect(d.finance.platformCommission).toBeCloseTo(fares * 0.1, 2);
      expect(d.finance.commissionTax).toBeCloseTo(fares * 0.1 * 0.18, 2);
      expect(d.finance.unposted.collections.posted.count).toBe(2);
      expect(d.finance.unposted.collections.notPosted).toEqual({ count: 0, amount: 0 });
      expect(d.finance.ownerPayable.outstandingPayable).toBeGreaterThan(0);

      // A full refund of booking A returns its share of the commission and the money.
      expect((await adminCancel(a.booking.id, { reason: 'test', refundPercent: 100 })).status).toBe(201);
      const refund = await h.prisma.refund.findFirstOrThrow({ where: { bookingId: a.booking.id } });
      await f.waitRefund(refund.id);
      d = await data();
      expect(d.operations.cancellations).toBe(1);
      expect(d.operations.refundsProcessed).toMatchObject({ count: 1 });
      expect(d.operations.refundsProcessed.amount).toBeCloseTo(Number(refund.amount), 2);
      expect(d.finance.refundsPosted).toBeCloseTo(Number(refund.amount), 2);
      const fareB = Number((await h.prisma.booking.findUniqueOrThrow({ where: { id: b.booking.id } })).baseFare);
      expect(d.finance.platformCommission).toBeCloseTo(fareB * 0.1, 2);
    });

    it('does not count failed or legacy postings as ledger revenue: they are reported as not posted', async () => {
      const failed = await world('DASH-FAIL', null); // no agreement: payment succeeds, posting FAILED
      const legacy = await world('DASH-LEG', null);
      const f1 = await f.bookAndPay(failed.fx2, fx.customer, ['L1']);
      await f.bookAndPay(legacy.fx2, fx.customer, ['L1']);
      await h.prisma.financialPosting.updateMany({ where: { ownerId: legacy.owner.id }, data: { status: 'LEGACY' } });
      expect(f1.posting.status).toBe('FAILED');

      const d = await data();
      const un = d.finance.unposted.collections;
      expect(un.byStatus.FAILED.count).toBe(1);
      expect(un.byStatus.LEGACY.count).toBe(1);
      expect(un.notPosted.count).toBe(2);
      expect(un.notPosted.amount).toBeGreaterThan(0);
      expect(un.posted.count).toBe(0);
      expect(d.operations.bookedSales).toBeGreaterThan(0); // operational sales exist…
      expect(d.finance.collectionsPosted).toBe(0); // …but nothing is settled revenue
      expect(d.finance.platformCommission).toBe(0);
      expect(d.pendingApprovals.find((i: { key: string }) => i.key === 'failedPostings').count).toBe(1);
    });

    it('filters by route and by date', async () => {
      const w = await world('DASH-R');
      await f.bookAndPay(w.fx2, fx.customer, ['L1']);
      const nagpur = await h.prisma.city.create({ data: { name: 'Nagpur', state: 'Maharashtra' } });
      const other = await h.prisma.route.create({ data: { sourceCityId: fx.pune.id, destinationCityId: nagpur.id, distanceKm: 700, durationMinutes: 700 } });
      expect((await data(admin.token, { routeId: other.id })).operations.bookings).toBe(0);
      expect((await data(admin.token, { routeId: fx.route.id })).operations.bookings).toBe(1);
      expect((await data(admin.token, { from: ymd(-20), to: ymd(-10) })).operations.bookings).toBe(0);
    });

    it('reports owner payable as of now regardless of the date filter', async () => {
      const w = await world('DASH-P');
      await f.bookAndPay(w.fx2, fx.customer, ['L1']);
      const inRange = await data();
      const past = await data(admin.token, { from: ymd(-30), to: ymd(-20) });
      expect(past.finance.collectionsPosted).toBe(0);
      expect(past.finance.ownerPayable.net).toBeCloseTo(inRange.finance.ownerPayable.net, 2);
    });
  });

  describe('pending approvals', () => {
    it('counts the items that wait for a decision, only for areas the user may see', async () => {
      const draft = await f.k.dbOwner('DASH-PEND', 'DRAFT');
      await h.prisma.busOwner.update({ where: { id: draft.id }, data: { status: 'PENDING_APPROVAL' } });
      const created = await f.k.api.post('/admin/agreements', admin.token, agreementBody(draft.id));
      await f.k.api.post(`/admin/agreements/${created.body.data.id}/versions/1/submit`, admin.token, {});
      const d = await data();
      const counts = Object.fromEntries(d.pendingApprovals.map((i: { key: string; count: number }) => [i.key, i.count]));
      expect(counts).toMatchObject({ owners: 1, agreements: 1, ownerChanges: 0, settlements: 0, expenses: 0, config: 0, cancellations: 0, failedPostings: 0 });

      const limited = await f.k.customPlatformUser('Limited', ['dashboard.view', 'bookings.view']);
      const dl = await data(limited.token);
      expect(dl.pendingApprovals.map((i: { key: string }) => i.key)).toEqual(['cancellations']);
      expect(dl.finance).toBeNull();
      expect(approver.id).toBeTruthy();
    });
  });

  describe('owner isolation', () => {
    it('owner users only see their own owner, never platform totals or another owner', async () => {
      const a = await world('ISO-DA');
      const b = await world('ISO-DB');
      const ua = await f.k.staff('BUS_OWNER', 'dash-a@test.ipbs.dev', a.owner.id);
      await f.bookAndPay(a.fx2, fx.customer, ['L1']);
      await f.bookAndPay(b.fx2, fx.customer, ['L1', 'L2']);

      const mine = await data(ua.token);
      expect(mine.filters.ownerId).toBe(a.owner.id);
      expect(mine.operations.bookings).toBe(1);
      expect(mine.operations.activeOwners).toBe(1);
      expect(mine.operations.upcoming.trips).toBe(1);
      expect(mine.finance.ownerPayable.owners).toBe(1);
      expect(mine.trends.routes[0].passengers).toBe(1);
      expect(mine.pendingApprovals.map((i: { key: string }) => i.key)).not.toContain('owners');
      expect(mine.pendingApprovals.map((i: { key: string }) => i.key)).not.toContain('config');

      expect((await get(ua.token, { ownerId: b.owner.id })).status).toBe(403);
      const platform = await data();
      expect(platform.operations.bookings).toBe(2);
      const scoped = await data(admin.token, { ownerId: b.owner.id });
      expect(scoped.operations.bookings).toBe(1);
      expect(scoped.operations.occupancy.seatsBooked).toBe(2);
    });
  });

  describe('read-only financial views', () => {
    it('summarises posted commission per owner and agreement, scoped to the caller', async () => {
      const a = await world('COM-A');
      const b = await world('COM-B', [{ label: '5%', rate: 5 }]);
      const ua = await f.k.staff('BUS_OWNER', 'com-a@test.ipbs.dev', a.owner.id);
      const one = await f.bookAndPay(a.fx2, fx.customer, ['L1']);
      await f.bookAndPay(b.fx2, fx.customer, ['L1']);
      const fare = Number((await h.prisma.booking.findUniqueOrThrow({ where: { id: one.booking.id } })).baseFare);

      const all = await f.k.api.get('/admin/finance/commission/summary', admin.token);
      expect(all.status).toBe(200);
      const rowA = all.body.data.items.find((i: { ownerId: string }) => i.ownerId === a.owner.id);
      const rowB = all.body.data.items.find((i: { ownerId: string }) => i.ownerId === b.owner.id);
      expect(rowA).toMatchObject({ collections: 1, agreementName: expect.any(String) });
      expect(rowA.commission).toBeCloseTo(fare * 0.1, 2);
      expect(rowA.commissionTax).toBeCloseTo(fare * 0.1 * 0.18, 2);
      expect(rowB.commissionTax).toBe(0);

      // A full refund returns the commission.
      await f.k.api.post(`/admin/bookings/${one.booking.id}/cancel`, admin.token, { reason: 'test', refundPercent: 100 });
      await f.waitRefund((await h.prisma.refund.findFirstOrThrow({ where: { bookingId: one.booking.id } })).id);
      const after = await f.k.api.get('/admin/finance/commission/summary', admin.token, { ownerId: a.owner.id });
      expect(after.body.data.items[0].commission).toBe(0);
      expect(after.body.data.items[0].commissionReturnedOnRefunds).toBeCloseTo(fare * 0.1, 2);

      const mine = await f.k.api.get('/admin/finance/commission/summary', ua.token);
      expect(mine.body.data.items.map((i: { ownerId: string }) => i.ownerId)).toEqual([a.owner.id]);
      expect((await f.k.api.get('/admin/finance/commission/summary', ua.token, { ownerId: b.owner.id })).status).toBe(403);
      expect((await f.k.api.get('/admin/finance/commission/summary', fx.customer.token)).status).toBe(403);
    });

    it('exposes no way to edit or delete a finalized ledger transaction', async () => {
      const w = await world('RO');
      const { booking } = await f.bookAndPay(w.fx2, fx.customer, ['L1']);
      const txn = await h.prisma.financialTransaction.findFirstOrThrow({ where: { bookingId: booking.id } });
      for (const method of ['patch', 'delete'] as const) {
        const res = await f.k.api.call(method, `/admin/finance/transactions/${txn.id}`, { token: admin.token, body: { description: 'x' } });
        expect([404, 405]).toContain(res.status);
      }
      await expect(h.prisma.financialTransaction.update({ where: { id: txn.id }, data: { description: 'tamper' } })).rejects.toThrow();
    });
  });
});
