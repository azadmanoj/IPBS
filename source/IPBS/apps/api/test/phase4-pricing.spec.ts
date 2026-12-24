import { analyzeConflicts, compareRules, AnalysableRule } from '../src/pricing/rule-conflicts';
import { evaluateRules, sortRules } from '../src/pricing/rule-evaluator';
import { Fixture, Harness, TestUser, boot, holdAndBook, lockSeats, passengerFor, pay, resetAndSeed } from './helpers/harness';
import { makeFinanceKit } from './commission.helpers';

// ───────────────────────── Pure: precedence and conflict analysis ─────────────────────────

let n = 0;
const rule = (o: Partial<AnalysableRule> & Pick<AnalysableRule, 'actions'>): AnalysableRule => ({
  id: `r${++n}`, name: `Rule ${n}`, ownerId: null, scopeType: 'GLOBAL', scopeId: null, priority: 100, stackMode: 'STACK', conditions: [], createdAt: new Date(2030, 0, n), ...o,
});
const add = (v: number) => ({ type: 'ADD_AMOUNT' as const, value: v });
const pctUp = (v: number) => ({ type: 'ADD_PERCENT' as const, value: v });

describe('pricing precedence (pure)', () => {
  it('orders by priority, then scope specificity (TRIP → GLOBAL), then age', () => {
    const g = rule({ actions: [add(1)], scopeType: 'GLOBAL' });
    const t = rule({ actions: [add(1)], scopeType: 'TRIP', scopeId: 'x' });
    const b = rule({ actions: [add(1)], scopeType: 'BUS', scopeId: 'x' });
    const first = rule({ actions: [add(1)], scopeType: 'GLOBAL', priority: 10 });
    expect(sortRules([g, b, t, first]).map((r) => r.id)).toEqual([first.id, t.id, b.id, g.id]);
  });

  it('applies a more specific scope before a broader one at equal priority', () => {
    const percent = rule({ actions: [pctUp(10)], scopeType: 'GLOBAL' });
    const amount = rule({ actions: [add(20)], scopeType: 'OWNER', scopeId: 'o1', ownerId: 'o1' });
    const ctx = {
      trip: { id: 't', ownerId: 'o1', busId: 'b', routeId: 'r', departureTime: new Date('2030-06-15T10:00:00+05:30'), busType: 'SLEEPER' as const, isAc: true },
      seats: [{ seatId: 's', seatNumber: 'A', seatType: 'SLEEPER_SINGLE' as const, deck: 'LOWER' as const, category: null, basePrice: 1000 }],
      at: new Date('2030-06-01T10:00:00+05:30'), occupancyPercent: 0, timezone: 'Asia/Kolkata',
    };
    // +20 first (1020), then +10% (1122); the opposite order would give 1120.
    expect(evaluateRules([percent, amount], ctx, false).seats[0].finalPrice).toBe(1122);
  });
});

describe('pricing conflict analysis (pure)', () => {
  it('flags equal priority + equal scope with order-sensitive actions as a blocking conflict', () => {
    const c = compareRules(rule({ actions: [pctUp(10)] }), rule({ actions: [add(50)] }));
    expect(c).toMatchObject({ kind: 'AMBIGUOUS_ORDER', severity: 'BLOCKING' });
    expect(compareRules(rule({ actions: [add(1)], stackMode: 'EXCLUSIVE' }), rule({ actions: [add(2)] }))?.kind).toBe('AMBIGUOUS_ORDER');
    expect(compareRules(rule({ actions: [{ type: 'SET_PRICE', value: 5 }] }), rule({ actions: [{ type: 'SET_PRICE', value: 6 }] }))?.kind).toBe('AMBIGUOUS_ORDER');
  });

  it('accepts rules that are commutative, differ in priority or scope level, or cannot match the same fare', () => {
    expect(compareRules(rule({ actions: [pctUp(10)] }), rule({ actions: [pctUp(5)] }))).toBeNull(); // percentages commute
    expect(compareRules(rule({ actions: [pctUp(10)] }), rule({ actions: [add(50)], priority: 200 }))).toBeNull();
    expect(compareRules(rule({ actions: [pctUp(10)] }), rule({ actions: [add(50)], scopeType: 'BUS', scopeId: 'b' }))).toBeNull();
    const mon = rule({ actions: [add(50)], conditions: [{ field: 'DAY_OF_WEEK', operator: 'EQ', value: 1 }] });
    const tue = rule({ actions: [pctUp(10)], conditions: [{ field: 'DAY_OF_WEEK', operator: 'EQ', value: 2 }] });
    expect(compareRules(mon, tue)).toBeNull();
    const early = rule({ actions: [add(5)], conditions: [{ field: 'ADVANCE_DAYS', operator: 'BETWEEN', value: { min: 0, max: 3 } }] });
    const late = rule({ actions: [pctUp(5)], conditions: [{ field: 'ADVANCE_DAYS', operator: 'GTE', value: 10 }] });
    expect(compareRules(early, late)).toBeNull();
    const a = rule({ actions: [add(1)], stackMode: 'EXCLUSIVE', ownerId: 'o1' });
    const b = rule({ actions: [add(2)], ownerId: 'o2' });
    expect(compareRules(a, b)).toBeNull(); // different owners never meet
    const past = rule({ actions: [add(1)], stackMode: 'EXCLUSIVE', effectiveTo: new Date(2030, 0, 1) });
    const future = rule({ actions: [add(2)], effectiveFrom: new Date(2031, 0, 1) });
    expect(compareRules(past, future)).toBeNull(); // validity windows do not overlap
  });

  it('reports duplicates and rules shadowed by an unconditional exclusive rule as warnings', () => {
    const x = rule({ actions: [add(10)] });
    expect(compareRules(x, { ...x, id: 'copy' })).toMatchObject({ kind: 'DUPLICATE', severity: 'WARNING' });
    const hard = rule({ actions: [add(1)], stackMode: 'EXCLUSIVE', priority: 10 });
    const later = rule({ actions: [add(2)], priority: 50 });
    expect(compareRules(hard, later)).toMatchObject({ kind: 'SHADOWED', severity: 'WARNING', ruleIds: [later.id, hard.id] });
  });

  it('analyses a whole set', () => {
    const a = rule({ actions: [pctUp(10)] });
    const b = rule({ actions: [add(5)] });
    const c = rule({ actions: [add(5)], priority: 7 });
    expect(analyzeConflicts([a, b, c]).map((x) => x.kind)).toEqual(['AMBIGUOUS_ORDER']);
  });
});

// ───────────────────────── API: versioning, conflicts, coupons, price revalidation ─────────────────────────

describe('Pricing management API (Phase 4)', () => {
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
  });

  const api = () => f.k.api;
  const patch = (path: string, token: string, body: object) => api().call('patch', path, { token, body });
  const AT = '2030-06-01T10:00:00+05:30';
  const newRule = async (body: Record<string, unknown> = {}) => {
    const res = await api().post('/admin/pricing-rules', admin.token, { name: 'Rule', scopeType: 'GLOBAL', reason: 'test', actions: [{ type: 'ADD_AMOUNT', value: 100 }], ...body });
    expect(res.status).toBe(201);
    return res.body.data as { id: string; status: string; version: number };
  };
  const approve = (id: string, by = approver) => api().post(`/admin/pricing-rules/${id}/approve`, by.token, { reason: 'ok' });
  const preview = async (body: Record<string, unknown> = {}) => {
    const res = await api().post('/admin/pricing-rules/preview', admin.token, { tripId: fx.trip.id, seatIds: [fx.seats.L1], at: AT, ...body });
    expect(res.status).toBe(200);
    return res.body.data;
  };
  const price = async (body: Record<string, unknown> = {}) => (await preview(body)).seats[0].finalPrice as number;

  describe('rule versions', () => {
    it('editing an approved rule creates version 2; version 1 stays live until version 2 is approved, then is superseded and kept for history', async () => {
      const v1 = await newRule({ name: 'Peak surcharge' });
      expect((await approve(v1.id)).status).toBe(200);
      expect(await price()).toBe(900);

      const v2 = (await patch(`/admin/pricing-rules/${v1.id}`, admin.token, { actions: [{ type: 'ADD_AMOUNT', value: 300 }], reason: 'raise surcharge' })).body.data;
      expect(v2).toMatchObject({ version: 2, status: 'PENDING', supersedesId: v1.id, rootRuleId: v1.id });
      expect(await price()).toBe(900); // approved terms are untouched
      // Simulating the draft replaces v1 instead of stacking on top of it.
      expect(await price({ includeRuleIds: [v2.id] })).toBe(1100);

      // A second edit while one is waiting, and approval by the proposer, are refused.
      expect((await patch(`/admin/pricing-rules/${v1.id}`, admin.token, { actions: [{ type: 'ADD_AMOUNT', value: 1 }], reason: 'again' })).body.error.code).toBe('NEWER_VERSION_PENDING');
      expect((await approve(v2.id, admin)).body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');

      expect((await approve(v2.id)).status).toBe(200);
      expect(await price()).toBe(1100);
      const lineage = (await api().get(`/admin/pricing-rules/${v2.id}/versions`, admin.token)).body.data;
      expect(lineage.map((r: { version: number; status: string }) => [r.version, r.status])).toEqual([[1, 'APPROVED'], [2, 'APPROVED']]);
      expect(lineage[0].supersededAt).not.toBeNull();
      // History keeps v1's terms; the default list shows only current versions.
      expect(lineage[0].actions[0].value).toBe(100);
      const current = (await api().get('/admin/pricing-rules', admin.token)).body.data.map((r: { id: string }) => r.id);
      expect(current).toEqual([v2.id]);
      expect((await api().get('/admin/pricing-rules', admin.token, { includeSuperseded: true })).body.data).toHaveLength(2);
      // The superseded version can no longer be edited.
      expect((await patch(`/admin/pricing-rules/${v1.id}`, admin.token, { actions: [{ type: 'ADD_AMOUNT', value: 5 }], reason: 'old' })).body.error.code).toBe('RULE_SUPERSEDED');
      expect(await h.prisma.auditLog.count({ where: { action: 'PRICING_RULE_VERSIONED', entityId: v2.id } })).toBe(1);
    });

    it('a version that starts in the future takes over exactly at its effective date', async () => {
      const v1 = await newRule({ name: 'Season' });
      await approve(v1.id);
      const v2 = (await patch(`/admin/pricing-rules/${v1.id}`, admin.token, { actions: [{ type: 'ADD_AMOUNT', value: 500 }], effectiveFrom: '2030-07-01T00:00:00+05:30', reason: 'next season' })).body.data;
      await approve(v2.id);
      expect(await price({ at: '2030-06-20T10:00:00+05:30' })).toBe(900); // still version 1
      expect(await price({ at: '2030-07-02T10:00:00+05:30' })).toBe(1300); // version 2 only, no double application
    });

    it('a rejected new version leaves the approved one in force', async () => {
      const v1 = await newRule();
      await approve(v1.id);
      const v2 = (await patch(`/admin/pricing-rules/${v1.id}`, admin.token, { actions: [{ type: 'ADD_AMOUNT', value: 700 }], reason: 'try' })).body.data;
      expect((await api().post(`/admin/pricing-rules/${v2.id}/reject`, approver.token, { reason: 'too high' })).status).toBe(200);
      expect(await price()).toBe(900);
      expect((await patch(`/admin/pricing-rules/${v1.id}`, admin.token, { actions: [{ type: 'ADD_AMOUNT', value: 150 }], reason: 'retry' })).status).toBe(200);
    });
  });

  describe('approval queue', () => {
    it('pending rules show up in the dashboard approvals and leave it once decided', async () => {
      const count = async () => {
        const res = await api().get('/admin/dashboard/overview', approver.token);
        return (res.body.data.pendingApprovals as Array<{ key: string; count: number; link: string | null }>).find((p) => p.key === 'pricing');
      };
      const r = await newRule({ name: 'Queued rule' });
      expect(await count()).toMatchObject({ count: 1, link: '/pricing?tab=rules' });
      await approve(r.id);
      expect((await count())?.count).toBe(0);
    });
  });

  describe('conflict handling', () => {
    it('blocks approving a rule that is order-ambiguous with a live one, and allows it once the priorities differ', async () => {
      const a = await newRule({ name: 'Weekend +10%', actions: [{ type: 'ADD_PERCENT', value: 10 }] });
      await approve(a.id);
      const b = await newRule({ name: 'Festival +₹50', actions: [{ type: 'ADD_AMOUNT', value: 50 }] });

      const report = (await api().get(`/admin/pricing-rules/${b.id}/conflicts`, admin.token)).body.data.conflicts;
      expect(report).toHaveLength(1);
      expect(report[0]).toMatchObject({ kind: 'AMBIGUOUS_ORDER', severity: 'BLOCKING' });
      const blocked = await approve(b.id);
      expect(blocked.status).toBe(409);
      expect(blocked.body.error.code).toBe('PRICING_RULE_CONFLICT');

      expect((await patch(`/admin/pricing-rules/${b.id}`, admin.token, { priority: 150, reason: 'order after the percentage' })).status).toBe(200);
      const b2 = (await api().get('/admin/pricing-rules', admin.token, { status: 'PENDING' })).body.data[0];
      expect((await approve(b2.id)).status).toBe(200);
      expect((await api().get('/admin/pricing-rules/conflicts', admin.token)).body.data.conflicts).toEqual([]);
    });

    it('a new version does not conflict with the version it replaces', async () => {
      const v1 = await newRule({ actions: [{ type: 'ADD_PERCENT', value: 10 }], stackMode: 'EXCLUSIVE' });
      await approve(v1.id);
      const v2 = (await patch(`/admin/pricing-rules/${v1.id}`, admin.token, { actions: [{ type: 'ADD_PERCENT', value: 12 }], reason: 'bump' })).body.data;
      expect((await api().get(`/admin/pricing-rules/${v2.id}/conflicts`, admin.token)).body.data.conflicts).toEqual([]);
      expect((await approve(v2.id)).status).toBe(200);
    });
  });

  describe('boarding / dropping point pricing is the same in the quote and in the booking', () => {
    it('quotes with the chosen boarding point and books at that price', async () => {
      const r = await newRule({ name: 'Premium pickup', conditions: [{ field: 'BOARDING_POINT_ID', operator: 'EQ', value: fx.boarding[1].id }], actions: [{ type: 'ADD_AMOUNT', value: 100 }] });
      await approve(r.id);
      const quote = (point: string) => api().post('/bookings/quote', fx.customer.token, { tripId: fx.trip.id, seatIds: [fx.seats.L1], boardingPointId: point });
      const plain = (await quote(fx.boarding[0].id)).body.data.baseFare;
      const premium = (await quote(fx.boarding[1].id)).body.data.baseFare;
      expect([plain, premium]).toEqual([800, 900]);
      const booking = await holdAndBook(api(), fx, fx.customer, ['L1'], { boardingPointId: fx.boarding[1].id });
      expect(booking.fare.baseFare).toBe(900);
    });
  });

  describe('price revalidation before booking', () => {
    it('refuses a booking whose displayed total is stale (PRICE_CHANGED), accepts the current one, and stores the rule snapshot', async () => {
      const seat = fx.seats.L1;
      const shown = (await api().post('/bookings/quote', fx.customer.token, { tripId: fx.trip.id, seatIds: [seat] })).body.data.totalAmount as number;
      const r = await newRule({ name: 'Late surge', actions: [{ type: 'ADD_AMOUNT', value: 200 }] });
      await approve(r.id);

      await lockSeats(api(), fx.trip.id, fx.customer, [seat]);
      const body = {
        tripId: fx.trip.id, boardingPointId: fx.boarding[0].id, droppingPointId: fx.dropping[0].id, passengers: [passengerFor(seat)],
        contactName: 'Asha', contactPhone: '9876500001', contactEmail: 'asha@example.test',
      };
      const stale = await api().post('/bookings', fx.customer.token, { ...body, expectedTotal: shown });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('PRICE_CHANGED');
      expect(stale.body.error.details.currentTotal).toBeGreaterThan(shown);
      expect(await h.prisma.booking.count()).toBe(0);

      const ok = await api().post('/bookings', fx.customer.token, { ...body, expectedTotal: stale.body.error.details.currentTotal });
      expect(ok.status).toBe(201);
      const snap = await h.prisma.bookingPriceSnapshot.findUniqueOrThrow({ where: { bookingId: ok.body.data.id } });
      expect((snap.rulesApplied as Array<{ ruleName: string }>)[0].ruleName).toBe('Late surge');
      // Later rule changes never alter a stored booking.
      await api().post(`/admin/pricing-rules/${r.id}/deactivate`, admin.token, { reason: 'off' });
      expect(Number((await h.prisma.booking.findUniqueOrThrow({ where: { id: ok.body.data.id } })).totalAmount)).toBe(stale.body.error.details.currentTotal);
    });
  });

  describe('coupons', () => {
    const coupon = (o: Record<string, unknown> = {}) => ({ code: 'SAVE10', discountType: 'PERCENT', value: 10, reason: 'launch', ...o });
    const makeCoupon = async (o: Record<string, unknown> = {}) => {
      const res = await api().post('/admin/coupons', admin.token, coupon(o));
      expect(res.status).toBe(201);
      return res.body.data as { id: string; code: string };
    };

    it('validates definitions, rejects duplicate codes, audits changes and lets the platform edit', async () => {
      const bad = [{ value: 150 }, { discountType: 'FLAT', value: 50, maxDiscount: 10 }, { code: 'bad code!' }, { validFrom: '2031-01-02T00:00:00Z', validTo: '2031-01-01T00:00:00Z' }, { usageLimit: 1, perUserLimit: 2 }, { routeId: '00000000-0000-4000-8000-000000000000' }];
      for (const o of bad) expect((await api().post('/admin/coupons', admin.token, coupon(o))).status).toBe(400);
      const c = await makeCoupon();
      expect((await api().post('/admin/coupons', admin.token, coupon())).status).toBe(409);
      const up = await patch(`/admin/coupons/${c.id}`, admin.token, { value: 15, maxDiscount: 100, reason: 'bigger' });
      expect(up.body.data).toMatchObject({ value: 15, maxDiscount: 100 });
      expect(await h.prisma.auditLog.count({ where: { entityId: c.id, action: { in: ['COUPON_CREATED', 'COUPON_UPDATED'] } } })).toBe(2);
    });

    it('applies minimum fare, validity, route scope, owner scope and the discount cap in quotes', async () => {
      await makeCoupon({ code: 'MIN', minAmount: 5000 });
      await makeCoupon({ code: 'ROUTE', routeId: fx.reverseRoute?.id ?? fx.route.id });
      const owner = await f.ownerWithTrip('P4CPN');
      await makeCoupon({ code: 'OWNERONLY', ownerId: owner.owner.id });
      const q = (code: string, tripId = fx.trip.id, seats = [fx.seats.L1]) => api().post('/bookings/quote', fx.customer.token, { tripId, seatIds: seats, couponCode: code });
      expect((await q('MIN')).body.error.code).toBe('INVALID_COUPON');
      expect((await q('ROUTE')).body.error.message).toMatch(/route/);
      expect((await q('OWNERONLY')).body.error.message).toMatch(/operator/);
      await makeCoupon({ code: 'CAPPED', value: 50, maxDiscount: 40 });
      expect((await q('CAPPED')).body.data.discount).toBe(40);
    });

    it('enforces the per-customer limit and frees the use when the booking is cancelled', async () => {
      await makeCoupon({ code: 'ONCE', perUserLimit: 1 });
      const quote = (token: string, seat: string) => api().post('/bookings/quote', token, { tripId: fx.trip.id, seatIds: [seat], couponCode: 'ONCE' });
      const b1 = await holdAndBook(api(), fx, fx.customer, ['L1'], { couponCode: 'ONCE' });
      expect((await quote(fx.customer.token, fx.seats.L2)).body.error.message).toMatch(/already used/);
      await pay(api(), fx.customer, b1.id);
      expect((await quote(fx.customer.token, fx.seats.L2)).status).toBe(400);
      // Another customer is unaffected.
      const other = await f.k.staff('CUSTOMER', 'other-customer@test.ipbs.dev');
      expect((await quote(other.token, fx.seats.L2)).status).toBe(201);
      // Cancelling frees the redemption.
      await api().post(`/admin/bookings/${b1.id}/cancel`, admin.token, { reason: 'test' });
      expect((await quote(fx.customer.token, fx.seats.L2)).status).toBe(201);
    });

    it('two customers racing for the last redemption: exactly one booking gets the coupon', async () => {
      await makeCoupon({ code: 'LAST', usageLimit: 1 });
      const second = await f.k.staff('CUSTOMER', 'racer2@test.ipbs.dev');
      await lockSeats(api(), fx.trip.id, fx.customer, [fx.seats.L1]);
      await lockSeats(api(), fx.trip.id, second, [fx.seats.L2]);
      const book = (u: TestUser, seat: string) => api().post('/bookings', u.token, {
        tripId: fx.trip.id, boardingPointId: fx.boarding[0].id, droppingPointId: fx.dropping[0].id, passengers: [passengerFor(seat)],
        contactName: 'Racer', contactPhone: '9876500002', contactEmail: 'r@example.test', couponCode: 'LAST',
      });
      const results = await Promise.all([book(fx.customer, fx.seats.L1), book(second, fx.seats.L2)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
      expect(await h.prisma.booking.count({ where: { couponId: { not: null } } })).toBe(1);
    });

    it('owners need the platform switch, can only create their own funded coupons, and never see or edit another owner’s', async () => {
      const a = await f.ownerWithTrip('P4A');
      const b = await f.ownerWithTrip('P4B');
      const ownerA = await f.k.staff('BUS_OWNER', 'p4a@test.ipbs.dev', a.owner.id);
      const ownerB = await f.k.staff('BUS_OWNER', 'p4b@test.ipbs.dev', b.owner.id);
      const denied = await api().post('/admin/coupons', ownerA.token, coupon({ code: 'OWNA' }));
      expect(denied.status).toBe(403);
      expect(denied.body.error.code).toBe('OWNER_RULE_MANAGEMENT_DISABLED');
      await f.k.setCfg('pricing.owners_can_manage_rules', true);

      const forged = await api().post('/admin/coupons', ownerA.token, coupon({ code: 'OWNA', ownerId: b.owner.id }));
      expect(forged.status).toBe(403);
      const mine = await api().post('/admin/coupons', ownerA.token, coupon({ code: 'OWNA', fundedBy: 'PLATFORM' }));
      expect(mine.status).toBe(201);
      expect(mine.body.data).toMatchObject({ ownerId: a.owner.id, fundedBy: 'OWNER' });
      expect((await api().get('/admin/coupons', ownerB.token)).body.data.map((c: { code: string }) => c.code)).not.toContain('OWNA');
      const edit = await patch(`/admin/coupons/${mine.body.data.id}`, ownerB.token, { value: 99, reason: 'hijack' });
      expect([403, 404]).toContain(edit.status);
      expect((await api().get(`/admin/coupons/${mine.body.data.id}`, ownerB.token)).status).toBe(404);
    });
  });
});
