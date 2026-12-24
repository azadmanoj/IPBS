import { PricingEngine } from '../src/pricing/pricing-engine.service';
import { ConfigEngine } from '../src/platform/config/config.engine';
import { PricingContext } from '../src/pricing/pricing.types';
import {
  applyAction, EvaluableRule, evaluateRules, normalizeCondition, RuleAction, RuleCondition, ruleInScope,
} from '../src/pricing/rule-evaluator';
import { allowSelfApproval, Api, boot, createTrip, createUser, Fixture, Harness, holdAndBook, lockSeats, resetAndSeed } from './helpers/harness';

// ───────────────────────── Pure evaluator ─────────────────────────

const TRIP = { id: 't1', ownerId: 'o1', busId: 'b1', routeId: 'r1', departureTime: new Date('2030-06-15T10:00:00+05:30'), busType: 'SLEEPER' as const, isAc: true };
const seat = (n: string, extra: Record<string, unknown> = {}) => ({
  seatId: `s-${n}`, seatNumber: n, seatType: 'SLEEPER_SINGLE' as const, deck: 'LOWER' as const, category: null, basePrice: 1000, ...extra,
});
const ctx = (over: Partial<PricingContext> = {}): PricingContext => ({
  trip: TRIP, seats: [seat('A')], at: new Date('2030-06-01T10:00:00+05:30'), occupancyPercent: 0, timezone: 'Asia/Kolkata', ...over,
});
let nextId = 0;
const rule = (over: Partial<EvaluableRule> & { actions: RuleAction[] }): EvaluableRule => ({
  id: `r${++nextId}`, name: `Rule ${nextId}`, ownerId: null, scopeType: 'GLOBAL', scopeId: null, priority: 100, stackMode: 'STACK', conditions: [], ...over,
});
const cond = (field: RuleCondition['field'], operator: RuleCondition['operator'], value: unknown): RuleCondition => ({ field, operator, value });

describe('rule evaluator (pure)', () => {
  it('applies every action type in integer minor units, never below zero', () => {
    const p = 100_00;
    expect(applyAction(p, { type: 'ADD_PERCENT', value: 12.5 })).toEqual({ price: 112_50, delta: 12_50 });
    expect(applyAction(p, { type: 'SUBTRACT_PERCENT', value: 10 })).toEqual({ price: 90_00, delta: -10_00 });
    expect(applyAction(p, { type: 'ADD_AMOUNT', value: 5.5 })).toEqual({ price: 105_50, delta: 5_50 });
    expect(applyAction(p, { type: 'SUBTRACT_AMOUNT', value: 30 })).toEqual({ price: 70_00, delta: -30_00 });
    expect(applyAction(p, { type: 'MULTIPLY', value: 1.25 })).toEqual({ price: 125_00, delta: 25_00 });
    expect(applyAction(p, { type: 'SET_PRICE', value: 42 })).toEqual({ price: 42_00, delta: -58_00 });
    expect(applyAction(p, { type: 'SUBTRACT_AMOUNT', value: 500 })).toEqual({ price: 0, delta: -100_00 });
    expect(applyAction(333, { type: 'ADD_PERCENT', value: 10 }).price).toBe(366); // 33.3 → 33 rounded
  });

  it('caps the absolute change of an action per seat', () => {
    expect(applyAction(1000_00, { type: 'ADD_PERCENT', value: 50, cap: 100 }).delta).toBe(100_00);
    expect(applyAction(1000_00, { type: 'SUBTRACT_PERCENT', value: 50, cap: 75 }).delta).toBe(-75_00);
    expect(applyAction(1000_00, { type: 'SET_PRICE', value: 1, cap: 200 })).toEqual({ price: 800_00, delta: -200_00 });
  });

  it('validates operator support and value shapes per field', () => {
    expect(() => normalizeCondition('IS_AC', 'GTE', true)).toThrow(/does not support operator/);
    expect(() => normalizeCondition('DATE_RANGE', 'EQ', '2030-01-01')).toThrow(/does not support operator/);
    expect(() => normalizeCondition('DAY_OF_WEEK', 'IN', [7])).toThrow(/0 \(Sunday\)/);
    expect(() => normalizeCondition('DAY_OF_WEEK', 'IN', [])).toThrow(/non-empty array/);
    expect(() => normalizeCondition('DATE_RANGE', 'BETWEEN', { from: '2030-02-30', to: '2030-03-01' })).toThrow(/DATE_RANGE value/);
    expect(() => normalizeCondition('DATE_RANGE', 'BETWEEN', { from: '2030-03-02', to: '2030-03-01' })).toThrow(/must not be after/);
    expect(() => normalizeCondition('ADVANCE_DAYS', 'BETWEEN', { min: 5, max: 2 })).toThrow(/min/);
    expect(() => normalizeCondition('OCCUPANCY_PERCENT', 'GTE', 101)).toThrow(/0 and 100/);
    expect(() => normalizeCondition('DECK', 'EQ', 'MIDDLE')).toThrow(/one of/);
    expect(() => normalizeCondition('ROUTE_ID', 'EQ', 'not-a-uuid')).toThrow(/UUID/);
    expect(normalizeCondition('ADVANCE_DAYS', 'BETWEEN', [1, 3])).toEqual({ min: 1, max: 3 });
    expect(normalizeCondition('DAY_OF_WEEK', 'IN', [6, 0, 6])).toEqual([6, 0]);
  });

  it('matches scope by owner/route/bus/trip', () => {
    expect(ruleInScope({ ownerId: null, scopeType: 'GLOBAL', scopeId: null }, TRIP)).toBe(true);
    expect(ruleInScope({ ownerId: 'other', scopeType: 'GLOBAL', scopeId: null }, TRIP)).toBe(false);
    expect(ruleInScope({ ownerId: null, scopeType: 'ROUTE', scopeId: 'r1' }, TRIP)).toBe(true);
    expect(ruleInScope({ ownerId: null, scopeType: 'BUS', scopeId: 'bX' }, TRIP)).toBe(false);
    expect(ruleInScope({ ownerId: 'o1', scopeType: 'TRIP', scopeId: 't1' }, TRIP)).toBe(true);
  });

  it('evaluates weekday/weekend in the business timezone, not UTC', () => {
    const lateFriday = { ...TRIP, departureTime: new Date('2030-06-15T00:30:00+05:30') }; // Sat 00:30 IST = Fri 19:00 UTC
    const r = rule({ conditions: [cond('IS_WEEKEND', 'EQ', true)], actions: [{ type: 'ADD_PERCENT', value: 10 }] });
    expect(evaluateRules([r], ctx({ trip: lateFriday }), false).seats[0].finalPrice).toBe(1100);
    expect(evaluateRules([r], ctx({ trip: lateFriday, timezone: 'UTC' }), false).seats[0].finalPrice).toBe(1000);
  });

  it('uses AND semantics across conditions and per-seat attributes', () => {
    const r = rule({
      conditions: [cond('DECK', 'EQ', 'UPPER'), cond('SEAT_CATEGORY', 'IN', ['PREMIUM', 'WINDOW'])],
      actions: [{ type: 'ADD_AMOUNT', value: 100 }],
    });
    const res = evaluateRules(
      [r],
      ctx({ seats: [seat('U1', { deck: 'UPPER', category: 'PREMIUM' }), seat('U2', { deck: 'UPPER' }), seat('L1', { category: 'PREMIUM' })] }),
      false,
    );
    expect(res.seats.map((s) => s.finalPrice)).toEqual([1100, 1000, 1000]);
    expect(res.rulesApplied).toEqual([{ ruleId: r.id, ruleName: r.name, priority: 100, matchedSeatIds: ['s-U1'] }]);
  });

  it('orders by priority, honours EXCLUSIVE per seat and keeps same-priority rules together', () => {
    const late = rule({ priority: 20, actions: [{ type: 'ADD_PERCENT', value: 10 }] });
    const first = rule({ priority: 10, actions: [{ type: 'SET_PRICE', value: 2000 }] });
    expect(evaluateRules([late, first], ctx(), false).seats[0].finalPrice).toBe(2200);

    const excl = rule({ priority: 10, stackMode: 'EXCLUSIVE', conditions: [cond('DECK', 'EQ', 'UPPER')], actions: [{ type: 'ADD_PERCENT', value: 50 }] });
    const sibling = rule({ priority: 10, actions: [{ type: 'ADD_AMOUNT', value: 10 }] });
    const lower = rule({ priority: 20, actions: [{ type: 'ADD_PERCENT', value: 100 }] });
    const res = evaluateRules([lower, sibling, excl], ctx({ seats: [seat('U', { deck: 'UPPER' }), seat('L')] }), false);
    expect(res.seats.map((s) => s.finalPrice)).toEqual([1510, 2020]); // upper: exclusive stopped `lower`; lower deck: everything stacks
    const matched = Object.fromEntries(res.rulesApplied.map((r) => [r.ruleId, r.matchedSeatIds]));
    expect(matched).toEqual({ [excl.id]: ['s-U'], [sibling.id]: ['s-U', 's-L'], [lower.id]: ['s-L'] });
  });

  it('records signed adjustments and ignores rules that are out of window, scope or have no actions', () => {
    const r = rule({ actions: [{ type: 'SUBTRACT_PERCENT', value: 10 }, { type: 'ADD_AMOUNT', value: 0 }] });
    const expired = rule({ effectiveTo: new Date('2030-01-01'), actions: [{ type: 'ADD_AMOUNT', value: 500 }] });
    const foreign = rule({ ownerId: 'o2', actions: [{ type: 'ADD_AMOUNT', value: 500 }] });
    const res = evaluateRules([r, expired, foreign], ctx(), false);
    expect(res.seats[0]).toMatchObject({ basePrice: 1000, finalPrice: 900, adjustments: [{ ruleId: r.id, actionType: 'SUBTRACT_PERCENT', amount: -100 }] });
    expect(res.rulesApplied).toHaveLength(1);
  });

  it('computes advance days as business-calendar days and supports occupancy/seat-count/hour', () => {
    const r = rule({
      conditions: [cond('ADVANCE_DAYS', 'BETWEEN', { min: 10, max: 20 }), cond('OCCUPANCY_PERCENT', 'GTE', 50), cond('SEAT_COUNT', 'LTE', 2), cond('DEPARTURE_HOUR', 'IN', [9, 10])],
      actions: [{ type: 'MULTIPLY', value: 2 }],
    });
    expect(evaluateRules([r], ctx({ occupancyPercent: 60 }), false).seats[0].finalPrice).toBe(2000);
    expect(evaluateRules([r], ctx({ occupancyPercent: 40 }), false).seats[0].finalPrice).toBe(1000);
    expect(evaluateRules([r], ctx({ occupancyPercent: 60, at: new Date('2030-06-10T23:00:00+05:30') }), false).seats[0].finalPrice).toBe(1000);
  });
});

// ───────────────────────── End to end through the API ─────────────────────────

describe('Dynamic pricing engine (API)', () => {
  let h: Harness;
  let api: Api;
  let fx: Fixture;
  let engine: PricingEngine;
  let config: ConfigEngine;

  const AT = '2030-06-01T10:00:00+05:30';
  const actor = () => ({ id: fx.admin.id, email: fx.admin.email, role: 'SUPER_ADMIN', scope: 'PLATFORM' as const, ownerId: null, permissions: ['*'] });

  beforeAll(async () => {
    h = await boot();
    api = new Api(h.baseUrl);
    engine = h.app.get(PricingEngine);
    config = h.app.get(ConfigEngine);
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    await allowSelfApproval(h); // these tests create platform rules with a single admin and expect them live immediately
    // The harness truncates tables behind the services' back; drop their in-memory caches.
    engine.invalidate();
    (config as unknown as { cache: Map<string, unknown> }).cache.clear();
  });

  const setConfig = async (key: string, value: unknown) => {
    const res = await config.propose({ key, scopeType: 'GLOBAL', value, reason: 'test' } as never, actor());
    if (res.requiresApproval) {
      const ver = await h.prisma.configurationVersion.findFirstOrThrow({ where: { configurationId: res.configurationId, version: res.version } });
      await config.decide(ver.id, true, actor());
    }
  };

  let ruleSeq = 0;
  const createRule = async (body: Record<string, unknown>) => {
    ruleSeq += 1;
    const res = await api.post('/admin/pricing-rules', fx.admin.token, { name: `Rule ${ruleSeq}`, scopeType: 'GLOBAL', reason: 'test', ...body });
    if (res.status !== 201) throw new Error(`rule create failed ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body.data as { id: string; name: string; status: string };
  };
  const pct = (type: string, value: number, extra: Record<string, unknown> = {}) => ({ type, value, ...extra });

  const tripOn = async (ymd: string, hour = 10, busId = fx.bus.id) => {
    const t = await createTrip(h.prisma, { busId, routeId: fx.route.id, departureTime: new Date(`${ymd}T${String(hour).padStart(2, '0')}:00:00+05:30`) });
    return { id: t.id, seats: Object.fromEntries(t.seats.map((s) => [s.seatNumber, s.id])) as Record<string, string> };
  };

  const preview = async (body: Record<string, unknown> = {}) => {
    const res = await api.post('/admin/pricing-rules/preview', fx.admin.token, { tripId: fx.trip.id, seatIds: [fx.seats.L1, fx.seats.D1], at: AT, ...body });
    if (res.status !== 200) throw new Error(`preview failed ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body.data as {
      fare: Record<string, any>;
      seats: Array<{ seatNumber: string; basePrice: number; finalPrice: number; adjustments: Array<{ ruleId: string; ruleName: string; actionType: string; amount: number }> }>;
      rulesApplied: Array<{ ruleId: string; ruleName: string; priority: number; matchedSeatIds: string[] }>;
    };
  };
  const prices = (p: Awaited<ReturnType<typeof preview>>) => Object.fromEntries(p.seats.map((s) => [s.seatNumber, s.finalPrice]));

  it('without rules, prices are the trip base fares', async () => {
    const p = await preview();
    expect(prices(p)).toEqual({ L1: 800, D1: 1500 });
    expect(p.rulesApplied).toEqual([]);
    expect(p.fare).toMatchObject({ baseFare: 2300 });
  });

  describe('calendar rules', () => {
    it('weekend markup uses the departure weekday (Sat yes, Mon no) and rules are picked up immediately after writes', async () => {
      const sat = await tripOn('2030-06-15');
      const mon = await tripOn('2030-06-17');
      expect(prices(await preview({ tripId: sat.id, seatIds: [sat.seats.L1] }))).toEqual({ L1: 800 });
      await createRule({ name: 'Weekend +20%', conditions: [{ field: 'IS_WEEKEND', operator: 'EQ', value: true }], actions: [pct('ADD_PERCENT', 20)] });
      expect(prices(await preview({ tripId: sat.id, seatIds: [sat.seats.L1, sat.seats.D1] }))).toEqual({ L1: 960, D1: 1800 });
      expect(prices(await preview({ tripId: mon.id, seatIds: [mon.seats.L1] }))).toEqual({ L1: 800 });
    });

    it('day-of-week IN list', async () => {
      const fri = await tripOn('2030-06-14');
      const sat = await tripOn('2030-06-15');
      const mon = await tripOn('2030-06-17');
      await createRule({ conditions: [{ field: 'DAY_OF_WEEK', operator: 'IN', value: [5, 6] }], actions: [pct('ADD_AMOUNT', 100)] });
      const p = async (t: typeof fri) => prices(await preview({ tripId: t.id, seatIds: [t.seats.L1] })).L1;
      expect([await p(fri), await p(sat), await p(mon)]).toEqual([900, 900, 800]);
    });

    it('holiday markup follows the Holiday table (create, deactivate, delete)', async () => {
      const xmas = await tripOn('2030-12-25');
      const other = await tripOn('2030-12-26');
      await createRule({ name: 'Holiday +25%', conditions: [{ field: 'IS_HOLIDAY', operator: 'EQ', value: true }], actions: [pct('ADD_PERCENT', 25)] });
      const at = '2030-12-01T10:00:00+05:30';
      const price = async (t: typeof xmas) => prices(await preview({ tripId: t.id, seatIds: [t.seats.L1], at })).L1;
      expect(await price(xmas)).toBe(800);

      const created = await api.post('/admin/holidays', fx.admin.token, { date: '2030-12-25', name: 'Christmas', reason: 'public holiday' });
      expect(created.status).toBe(201);
      expect(await price(xmas)).toBe(1000);
      expect(await price(other)).toBe(800);

      await api.call('patch', `/admin/holidays/${created.body.data.id}`, { token: fx.admin.token, body: { isActive: false, reason: 'oops' } });
      expect(await price(xmas)).toBe(800);
      await api.call('patch', `/admin/holidays/${created.body.data.id}`, { token: fx.admin.token, body: { isActive: true, reason: 'back' } });
      expect(await price(xmas)).toBe(1000);
      await api.call('delete', `/admin/holidays/${created.body.data.id}`, { token: fx.admin.token, body: { reason: 'wrong' } });
      expect(await price(xmas)).toBe(800);
    });

    it('peak-season DATE_RANGE applies to the departure date inclusive of both ends', async () => {
      const inside = await tripOn('2030-06-15');
      const edge = await tripOn('2030-06-20');
      const outside = await tripOn('2030-06-21');
      await createRule({ name: 'Peak', conditions: [{ field: 'DATE_RANGE', operator: 'BETWEEN', value: { from: '2030-06-10', to: '2030-06-20' } }], actions: [pct('ADD_PERCENT', 30)] });
      const p = async (t: typeof inside) => prices(await preview({ tripId: t.id, seatIds: [t.seats.L1] })).L1;
      expect([await p(inside), await p(edge), await p(outside)]).toEqual([1040, 1040, 800]);
    });

    it('advance-booking discount (ADVANCE_DAYS GTE) and last-minute surcharge (BETWEEN)', async () => {
      await createRule({ name: 'Early bird', conditions: [{ field: 'ADVANCE_DAYS', operator: 'GTE', value: 7 }], actions: [pct('SUBTRACT_PERCENT', 10)] });
      await createRule({ name: 'Last minute', conditions: [{ field: 'ADVANCE_DAYS', operator: 'BETWEEN', value: { min: 0, max: 1 } }], actions: [pct('ADD_PERCENT', 15)] });
      const dep = fx.trip.date; // IST date of departure, 3 days ahead
      const at = (daysBefore: number) => new Date(new Date(`${dep}T12:00:00+05:30`).getTime() - daysBefore * 86_400_000).toISOString();
      const l1 = async (daysBefore: number) => prices(await preview({ at: at(daysBefore), seatIds: [fx.seats.L1] })).L1;
      expect(await l1(10)).toBe(720);
      expect(await l1(7)).toBe(720);
      expect(await l1(6)).toBe(800);
      expect(await l1(1)).toBe(920);
      expect(await l1(0)).toBe(920);
    });
  });

  describe('demand-based pricing', () => {
    it('raises prices as occupancy (booked + locked seats) crosses thresholds', async () => {
      await createRule({ name: 'Demand 50', priority: 10, conditions: [{ field: 'OCCUPANCY_PERCENT', operator: 'GTE', value: 50 }], actions: [pct('ADD_PERCENT', 20)] });
      await createRule({ name: 'Demand 75', priority: 20, conditions: [{ field: 'OCCUPANCY_PERCENT', operator: 'GTE', value: 75 }], actions: [pct('ADD_PERCENT', 10)] });
      const l1 = async () => prices(await preview({ at: undefined, seatIds: [fx.seats.L1] })).L1;

      expect(await l1()).toBe(800); // 0 of 4
      await lockSeats(api, fx.trip.id, fx.customer, [fx.seats.L2]);
      expect(await l1()).toBe(800); // 25%
      const second = await createUser(h.prisma);
      const third = await createUser(h.prisma);
      await lockSeats(api, fx.trip.id, second, [fx.seats.L3]);
      expect(await l1()).toBe(960); // 50%
      await lockSeats(api, fx.trip.id, third, [fx.seats.D1]);
      expect(await l1()).toBe(1056); // 75%: 800 * 1.2 * 1.1
    });
  });

  describe('seat / bus / point attributes', () => {
    it('deck, seat category and seat type surcharges', async () => {
      const bs = await h.prisma.tripSeat.findMany({ where: { tripId: fx.trip.id } });
      const bySeat = (n: string) => bs.find((s) => s.seatNumber === n)!.busSeatId;
      await h.prisma.busSeat.update({ where: { id: bySeat('L3') }, data: { deck: 'UPPER' } });
      await h.prisma.busSeat.update({ where: { id: bySeat('L2') }, data: { category: 'PREMIUM' } });
      await createRule({ name: 'Upper deck', conditions: [{ field: 'DECK', operator: 'EQ', value: 'UPPER' }], actions: [pct('ADD_AMOUNT', 50)] });
      await createRule({ name: 'Premium', conditions: [{ field: 'SEAT_CATEGORY', operator: 'IN', value: ['PREMIUM'] }], actions: [pct('ADD_PERCENT', 10)] });
      await createRule({ name: 'Double berth', conditions: [{ field: 'SEAT_TYPE', operator: 'EQ', value: 'SLEEPER_DOUBLE' }], actions: [pct('SUBTRACT_AMOUNT', 100)] });
      const p = await preview({ seatIds: [fx.seats.L1, fx.seats.L2, fx.seats.L3, fx.seats.D1] });
      expect(prices(p)).toEqual({ L1: 800, L2: 880, L3: 850, D1: 1400 });
      const l2 = p.seats.find((s) => s.seatNumber === 'L2')!;
      expect(l2.adjustments).toEqual([expect.objectContaining({ ruleName: 'Premium', actionType: 'ADD_PERCENT', amount: 80 })]);
      expect(p.rulesApplied.find((r) => r.ruleName === 'Upper deck')!.matchedSeatIds).toEqual([fx.seats.L3]);
    });

    it('AC / non-AC rules only touch the matching bus', async () => {
      const nonAc = await tripOn('2030-06-17', 10, fx.nonAcBus.id);
      await createRule({ name: 'Non-AC discount', conditions: [{ field: 'IS_AC', operator: 'EQ', value: false }], actions: [pct('SUBTRACT_PERCENT', 10)] });
      await createRule({ name: 'Sleeper AC premium', conditions: [{ field: 'BUS_TYPE', operator: 'EQ', value: 'SLEEPER' }, { field: 'IS_AC', operator: 'EQ', value: true }], actions: [pct('ADD_AMOUNT', 40)] });
      expect(prices(await preview({ tripId: nonAc.id, seatIds: [nonAc.seats.L1] })).L1).toBe(720);
      expect(prices(await preview({ seatIds: [fx.seats.L1] })).L1).toBe(840);
    });

    it('boarding and dropping point surcharges', async () => {
      await createRule({ name: 'Bhawarkuan pickup', conditions: [{ field: 'BOARDING_POINT_ID', operator: 'EQ', value: fx.boarding[1].id }], actions: [pct('ADD_AMOUNT', 30)] });
      await createRule({ name: 'Hinjewadi drop', conditions: [{ field: 'DROPPING_POINT_ID', operator: 'IN', value: [fx.dropping[1].id] }], actions: [pct('ADD_AMOUNT', 70)] });
      const l1 = async (extra: Record<string, unknown>) => prices(await preview({ seatIds: [fx.seats.L1], ...extra })).L1;
      expect(await l1({})).toBe(800);
      expect(await l1({ boardingPointId: fx.boarding[0].id })).toBe(800);
      expect(await l1({ boardingPointId: fx.boarding[1].id })).toBe(830);
      expect(await l1({ boardingPointId: fx.boarding[1].id, droppingPointId: fx.dropping[1].id })).toBe(900);
    });

    it('seat-count (group) rules', async () => {
      await createRule({ name: 'Group', conditions: [{ field: 'SEAT_COUNT', operator: 'GTE', value: 3 }], actions: [pct('SUBTRACT_PERCENT', 10)] });
      expect(prices(await preview({ seatIds: [fx.seats.L1, fx.seats.L2] }))).toEqual({ L1: 800, L2: 800 });
      expect(prices(await preview({ seatIds: [fx.seats.L1, fx.seats.L2, fx.seats.L3] }))).toEqual({ L1: 720, L2: 720, L3: 720 });
    });
  });

  describe('fare tables (SET_PRICE)', () => {
    it('route + bus-type + seat-type tables override the base fare', async () => {
      await createRule({
        name: 'Indore-Pune sleeper single table', scopeType: 'ROUTE', scopeId: fx.route.id, priority: 1,
        conditions: [{ field: 'BUS_TYPE', operator: 'EQ', value: 'SLEEPER' }, { field: 'SEAT_TYPE', operator: 'EQ', value: 'SLEEPER_SINGLE' }],
        actions: [pct('SET_PRICE', 950)],
      });
      await createRule({
        name: 'Reverse route table', scopeType: 'ROUTE', scopeId: fx.reverseRoute.id, actions: [pct('SET_PRICE', 111)],
      });
      const p = await preview();
      expect(prices(p)).toEqual({ L1: 950, D1: 1500 });
      expect(p.seats[0].adjustments).toEqual([expect.objectContaining({ actionType: 'SET_PRICE', amount: 150 })]);
      expect(p.rulesApplied).toHaveLength(1);
    });

    it('trip- and bus-scoped rules only apply to their target', async () => {
      const other = await tripOn('2030-06-17');
      await createRule({ name: 'This trip only', scopeType: 'TRIP', scopeId: other.id, actions: [pct('ADD_AMOUNT', 5)] });
      await createRule({ name: 'Non-AC bus only', scopeType: 'BUS', scopeId: fx.nonAcBus.id, actions: [pct('ADD_AMOUNT', 7)] });
      expect(prices(await preview({ tripId: other.id, seatIds: [other.seats.L1] })).L1).toBe(805);
      expect(prices(await preview({ seatIds: [fx.seats.L1] })).L1).toBe(800);
    });
  });

  describe('priority, stacking and caps', () => {
    it('applies rules in ascending priority regardless of creation order', async () => {
      await createRule({ name: 'Percent later', priority: 20, actions: [pct('ADD_PERCENT', 10)] });
      await createRule({ name: 'Fare table first', priority: 10, actions: [pct('SET_PRICE', 1000)] });
      const p = await preview({ seatIds: [fx.seats.L1] });
      expect(prices(p).L1).toBe(1100);
      expect(p.seats[0].adjustments.map((a) => [a.ruleName, a.amount])).toEqual([['Fare table first', 200], ['Percent later', 100]]);
      expect(p.rulesApplied.map((r) => [r.ruleName, r.priority])).toEqual([['Fare table first', 10], ['Percent later', 20]]);
    });

    it('STACK combines, EXCLUSIVE blocks lower-priority rules', async () => {
      await createRule({ name: 'A', priority: 10, actions: [pct('ADD_PERCENT', 10)] });
      const b = await createRule({ name: 'B', priority: 20, actions: [pct('ADD_PERCENT', 50)] });
      expect(prices(await preview({ seatIds: [fx.seats.L1] })).L1).toBe(1320);

      await api.call('patch', `/admin/pricing-rules/${(await h.prisma.pricingRule.findFirstOrThrow({ where: { name: 'A' } })).id}`, { token: fx.admin.token, body: { stackMode: 'EXCLUSIVE', reason: 'exclusive' } });
      const p = await preview({ seatIds: [fx.seats.L1] });
      expect(prices(p).L1).toBe(880);
      expect(p.rulesApplied.map((r) => r.ruleId)).not.toContain(b.id);
    });

    it('an exclusive rule that does not match does not block the others', async () => {
      await createRule({ name: 'Exclusive Sunday', priority: 1, stackMode: 'EXCLUSIVE', conditions: [{ field: 'DAY_OF_WEEK', operator: 'EQ', value: 0 }], actions: [pct('SET_PRICE', 1) ] });
      await createRule({ name: 'Always', priority: 2, actions: [pct('ADD_AMOUNT', 10)] });
      expect(prices(await preview({ seatIds: [fx.seats.L1] })).L1).toBe(810);
    });

    it('per-action caps limit each seat adjustment; price never goes below zero', async () => {
      await createRule({ name: 'Capped surge', priority: 1, actions: [pct('ADD_PERCENT', 50, { cap: 100 })] });
      await createRule({ name: 'Huge discount', priority: 2, conditions: [{ field: 'SEAT_TYPE', operator: 'EQ', value: 'SLEEPER_DOUBLE' }], actions: [pct('SUBTRACT_AMOUNT', 99999)] });
      const p = await preview();
      expect(prices(p)).toEqual({ L1: 900, D1: 0 });
      expect(p.seats[1].adjustments.map((a) => a.amount)).toEqual([100, -1600]);
    });

    it('global min fare and max discount caps still bound the outcome (PricingService)', async () => {
      await createRule({ name: 'Fire sale', actions: [pct('SUBTRACT_PERCENT', 95)] });
      await setConfig('pricing.min_fare', 300);
      const p = await preview({ couponCode: 'TESTPCT' });
      expect(prices(p)).toEqual({ L1: 300, D1: 300 });
      expect(p.fare).toMatchObject({ baseFare: 600, discount: 60 });

      await setConfig('pricing.max_discount_percent', 5);
      expect((await preview({ couponCode: 'TESTPCT' })).fare.discount).toBe(30);
    });
  });

  describe('rule eligibility', () => {
    it('ignores inactive, unapproved, rejected, expired and not-yet-effective rules; owner-bound platform rules stay in their lane', async () => {
      const now = Date.now();
      await createRule({ name: 'Inactive', isActive: false, actions: [pct('ADD_AMOUNT', 1)] });
      await createRule({ name: 'Pending', status: 'PENDING', actions: [pct('ADD_AMOUNT', 2)] });
      const rej = await createRule({ name: 'Rejected', status: 'PENDING', actions: [pct('ADD_AMOUNT', 3)] });
      await api.post(`/admin/pricing-rules/${rej.id}/reject`, fx.admin.token, { reason: 'no' });
      await createRule({ name: 'Expired', effectiveTo: new Date(now - 86_400_000).toISOString(), actions: [pct('ADD_AMOUNT', 4)] });
      await createRule({ name: 'Future', effectiveFrom: new Date(now + 86_400_000).toISOString(), actions: [pct('ADD_AMOUNT', 5)] });
      const otherOwner = await h.prisma.busOwner.create({ data: { code: 'OWN-X', legalName: 'X', displayName: 'X', status: 'ACTIVE' } });
      await createRule({ name: 'Other owner rule', ownerId: otherOwner.id, actions: [pct('ADD_AMOUNT', 6)] });
      const p = await preview({ at: undefined, seatIds: [fx.seats.L1] });
      expect(prices(p).L1).toBe(800);
      expect(p.rulesApplied).toEqual([]);
    });

    it('preview can include draft rules before they are approved/activated', async () => {
      const draft = await createRule({ name: 'Draft', isActive: false, status: 'PENDING', actions: [pct('ADD_AMOUNT', 25)] });
      expect(prices(await preview({ seatIds: [fx.seats.L1] })).L1).toBe(800);
      const p = await preview({ seatIds: [fx.seats.L1], includeRuleIds: [draft.id] });
      expect(prices(p).L1).toBe(825);
      expect(prices(await preview({ seatIds: [fx.seats.L1] })).L1).toBe(800);
    });

    it('platform rules apply to every owner, owner rules to that owner only', async () => {
      const mk = async (code: string) => {
        const owner = await h.prisma.busOwner.create({ data: { code, legalName: code, displayName: code, status: 'ACTIVE' } });
        const bus = await h.prisma.bus.create({ data: { approvalStatus: 'APPROVED', ownerId: owner.id, registrationNumber: `REG-${code}`, name: code, busType: 'SLEEPER', isAc: true, seatLayoutId: fx.layout.id } });
        const trip = await createTrip(h.prisma, { busId: bus.id, routeId: fx.route.id, departureTime: new Date('2030-06-17T10:00:00+05:30') });
        return { owner, trip: { id: trip.id, seats: Object.fromEntries(trip.seats.map((s) => [s.seatNumber, s.id])) as Record<string, string> } };
      };
      const a = await mk('OWN-A');
      const b = await mk('OWN-B');
      await createRule({ name: 'Platform +10', actions: [pct('ADD_PERCENT', 10)] });
      await createRule({ name: 'A only', ownerId: a.owner.id, scopeType: 'OWNER', scopeId: a.owner.id, actions: [pct('ADD_AMOUNT', 20)] });
      await createRule({ name: 'A global-scope', ownerId: a.owner.id, actions: [pct('ADD_AMOUNT', 1)] });
      const price = async (t: typeof a.trip) => prices(await preview({ tripId: t.id, seatIds: [t.seats.L1] })).L1;
      // Equal priority: the more specific scope runs first (OWNER +20 → 820, then platform +10% → 902, then the global-scope +1).
      expect(await price(a.trip)).toBe(903);
      expect(await price(b.trip)).toBe(880);
      expect(prices(await preview({ seatIds: [fx.seats.L1] })).L1).toBe(880); // platform fleet trip
    });
  });

  describe('quote & booking integration', () => {
    it('quote reflects rules and the booking stores a BookingPriceSnapshot with rulesApplied', async () => {
      const r = await createRule({ name: 'Flat surcharge', actions: [pct('ADD_AMOUNT', 100)] });
      const q = await api.post('/bookings/quote', fx.customer.token, { tripId: fx.trip.id, seatIds: [fx.seats.L1] });
      expect(q.status).toBe(201);
      expect(q.body.data).toMatchObject({ baseFare: 900, taxes: 45, convenienceFee: 20, totalAmount: 965, appliedRules: ['Flat surcharge'] });

      const booking = await holdAndBook(api, fx, fx.customer, ['L1']);
      const snap = await h.prisma.bookingPriceSnapshot.findUniqueOrThrow({ where: { bookingId: booking.id } });
      expect(Number(snap.baseFare)).toBe(900);
      expect(snap.rulesApplied).toEqual([{ ruleId: r.id, ruleName: 'Flat surcharge', priority: 100, matchedSeatIds: [fx.seats.L1] }]);
      expect((snap.seats as any[])[0]).toMatchObject({ basePrice: 800, finalPrice: 900, adjustments: [{ ruleId: r.id, actionType: 'ADD_AMOUNT', amount: 100 }] });
      expect(booking.fare).toMatchObject({ baseFare: 900 });
    });

    it('rule changes do not alter an already stored snapshot', async () => {
      const r = await createRule({ name: 'Temp surcharge', actions: [pct('ADD_AMOUNT', 100)] });
      const booking = await holdAndBook(api, fx, fx.customer, ['L1']);
      await api.post(`/admin/pricing-rules/${r.id}/deactivate`, fx.admin.token, { reason: 'end of promo' });
      const snap = await h.prisma.bookingPriceSnapshot.findUniqueOrThrow({ where: { bookingId: booking.id } });
      expect(Number(snap.baseFare)).toBe(900);
      const q = await api.post('/bookings/quote', fx.customer.token, { tripId: fx.trip.id, seatIds: [fx.seats.L1] });
      expect(q.body.data.baseFare).toBe(800);
    });
  });

  it('preview is not available to customers or anonymous callers', async () => {
    const body = { tripId: fx.trip.id, seatIds: [fx.seats.L1] };
    expect((await api.post('/admin/pricing-rules/preview', fx.customer.token, body)).status).toBe(403);
    expect((await api.post('/admin/pricing-rules/preview', undefined, body)).status).toBe(401);
    const stranger = await createUser(h.prisma, { role: 'CUSTOMER' });
    expect((await api.post('/admin/pricing-rules/preview', stranger.token, body)).status).toBe(403);
  });
});
