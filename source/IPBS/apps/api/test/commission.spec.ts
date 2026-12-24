import { Fixture, Harness, boot, resetAndSeed } from './helpers/harness';
import { AgreementCommissionCalculator } from '../src/owners/commission.calculator';
import { CommissionCalculator, CommissionResult } from '../src/owners/commission.contract';
import { Comp, dayOffset, makeFinanceKit } from './commission.helpers';
import { agreementBody } from './owners.helpers';

/** Error code of a Nest HttpException thrown by the calculator. */
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    const body = (e as { getResponse?: () => { code?: string } }).getResponse?.();
    return { status: (e as { getStatus: () => number }).getStatus(), code: body?.code };
  }
  throw new Error('expected the calculation to fail');
};

const fixedPerBooking = (amount: number, o: Comp = {}): Comp => ({ type: 'FIXED_PER_BOOKING', basis: 'FIXED', rate: null, amount, ...o });
const fixedPerTicket = (amount: number, o: Comp = {}): Comp => ({ type: 'FIXED_PER_TICKET', basis: 'FIXED', rate: null, amount, frequency: 'PER_TICKET', ...o });

describe('Commission calculator (Phase 1B)', () => {
  let h: Harness;
  let fx: Fixture;
  let f: ReturnType<typeof makeFinanceKit>;

  beforeAll(async () => {
    h = await boot();
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    f = makeFinanceKit(h, fx);
    f.k.engine().invalidateAll();
    await f.k.setCfg('tax.rules', [{ code: 'GST', name: 'GST', percent: 18, appliesTo: 'FARE' }]);
  });

  /** Owner + trip + one approved agreement made of the given components. */
  const setup = async (comps: Comp[], code = 'CALC-OWN') => {
    const { owner, trip } = await f.ownerWithTrip(code);
    await f.seedAgreement(owner.id, comps);
    return { owner, trip };
  };

  it('is the real calculator, not a placeholder', () => {
    expect(h.app.get(CommissionCalculator)).toBeInstanceOf(AgreementCommissionCalculator);
  });

  describe('percentage models and calculation basis', () => {
    it.each([
      ['TICKET_FARE', 100], // 10% of 1000 – discounts do not reduce the basis
      ['NET_OF_DISCOUNT', 90], // 10% of 1000 − 100
      ['NET_REVENUE', 90],
      ['BOOKING_TOTAL', 105], // 10% of what the customer paid (1050)
    ])('applies the rate to the %s basis', async (basis, expected) => {
      const { owner, trip } = await setup([{ basis, rate: 10 }]);
      const r = await f.calculate(f.input(owner.id, trip.id, { discountTotal: 100, bookingTotal: 1050 }));
      expect(r.total).toBe(expected);
      expect(r.lines[0]).toMatchObject({ basis, rateApplied: 10, amount: expected });
    });

    it('rounds half-up to the paisa and never uses floating-point drift', async () => {
      const { owner, trip } = await setup([{ rate: 5 }]);
      // 0.10 × 5% = 0.5 paisa → 1 paisa; 100.30 × 2.5% would be 2.5075 → 2.51
      expect((await f.calculate(f.input(owner.id, trip.id, { ticketFareTotal: 0.1 }))).total).toBe(0.01);
      const owner2 = await setup([{ rate: 2.5 }], 'CALC-OWN2');
      expect((await f.calculate(f.input(owner2.owner.id, owner2.trip.id, { ticketFareTotal: 100.3 }))).total).toBe(2.51);
      expect((await f.calculate(f.input(owner2.owner.id, owner2.trip.id, { ticketFareTotal: 100.1 }))).total).toBe(2.5);
    });

    it('supports a four-decimal rate exactly', async () => {
      const { owner, trip } = await setup([{ rate: 12.3456 }]);
      expect((await f.calculate(f.input(owner.id, trip.id, { ticketFareTotal: 1000 }))).total).toBe(123.46);
    });

    it('treats an explicitly approved 0% agreement as a valid zero commission', async () => {
      const { owner, trip } = await setup([{ rate: 0 }]);
      const r = await f.calculate(f.input(owner.id, trip.id));
      expect(r.total).toBe(0);
      expect(r.totalTax).toBe(0);
      expect(r.lines).toHaveLength(1);
      expect(r.agreementId).toBeTruthy();
    });

    it('revenue share is a percentage of net revenue (fare − discount)', async () => {
      const { owner, trip } = await setup([{ type: 'REVENUE_SHARE', basis: 'NET_REVENUE', rate: 30 }]);
      const r = await f.calculate(f.input(owner.id, trip.id, { discountTotal: 100 }));
      expect(r.total).toBe(270);
    });
  });

  describe('fixed, custom and hybrid models', () => {
    it('charges a fixed amount once per booking', async () => {
      const { owner, trip } = await setup([fixedPerBooking(50)]);
      expect((await f.calculate(f.input(owner.id, trip.id, { ticketCount: 4 }))).total).toBe(50);
    });

    it('charges a fixed amount per ticket multiplied by the ticket count', async () => {
      const { owner, trip } = await setup([fixedPerTicket(25)]);
      expect((await f.calculate(f.input(owner.id, trip.id, { ticketCount: 3 }))).total).toBe(75);
    });

    it('supports CUSTOM components with a rate or a per-booking amount', async () => {
      const a = await setup([{ type: 'CUSTOM', basis: 'TICKET_FARE', rate: 7 }], 'CUS-A');
      expect((await f.calculate(f.input(a.owner.id, a.trip.id))).total).toBe(70);
      const b = await setup([{ type: 'CUSTOM', basis: 'FIXED', rate: null, amount: 40, frequency: 'PER_BOOKING' }], 'CUS-B');
      expect((await f.calculate(f.input(b.owner.id, b.trip.id))).total).toBe(40);
    });

    it('sums every per-booking component of a hybrid agreement', async () => {
      const { owner, trip } = await setup([{ label: 'Commission', rate: 2 }, fixedPerTicket(10, { label: 'Per ticket' }), fixedPerBooking(5, { label: 'Handling' })]);
      const r = await f.calculate(f.input(owner.id, trip.id, { ticketCount: 2 }));
      expect(r.lines.map((l) => [l.label, l.amount])).toEqual([['Commission', 20], ['Per ticket', 20], ['Handling', 5]]);
      expect(r.total).toBe(45);
    });

    it('does not treat subscription, registration fee or profit share as per-booking commission', async () => {
      const { owner, trip } = await setup([
        { label: 'Commission', rate: 10 },
        { label: 'Monthly fee', type: 'MONTHLY_SUBSCRIPTION', basis: 'FIXED', rate: null, amount: 2500, frequency: 'MONTHLY', refundTreatment: 'RETAIN' },
        { label: 'Onboarding', type: 'REGISTRATION_FEE', basis: 'FIXED', rate: null, amount: 10000, frequency: 'ONE_TIME', refundTreatment: 'RETAIN' },
        { label: 'Profit split', type: 'PROFIT_SHARE', basis: 'PROFIT', rate: 20, frequency: 'MONTHLY', refundTreatment: 'RETAIN' },
      ]);
      const r = await f.calculate(f.input(owner.id, trip.id));
      expect(r.total).toBe(100);
      expect(r.lines).toHaveLength(1);
      const excluded = (r.snapshot.excludedComponents as Array<{ label: string; reason: string }>).map((e) => e.label).sort();
      expect(excluded).toEqual(['Monthly fee', 'Onboarding', 'Profit split']);
    });

    it('an agreement made only of periodic components yields no per-booking charge but says why', async () => {
      const { owner, trip } = await setup([{ label: 'Monthly fee', type: 'MONTHLY_SUBSCRIPTION', basis: 'FIXED', rate: null, amount: 999, frequency: 'MONTHLY', refundTreatment: 'RETAIN' }]);
      const r = await f.calculate(f.input(owner.id, trip.id));
      expect(r.lines).toEqual([]);
      expect(r.total).toBe(0);
      expect((r.snapshot.excludedComponents as unknown[]).length).toBe(1);
    });
  });

  describe('minimum / maximum and tax', () => {
    it('raises a charge to the minimum and caps it at the maximum', async () => {
      const lo = await setup([{ rate: 1, minAmount: 25 }], 'LIM-LO');
      const rLo = await f.calculate(f.input(lo.owner.id, lo.trip.id));
      expect(rLo.lines[0]).toMatchObject({ amount: 25, rawAmount: 10, limitApplied: 'MIN' });
      const hi = await setup([{ rate: 20, maxAmount: 150 }], 'LIM-HI');
      const rHi = await f.calculate(f.input(hi.owner.id, hi.trip.id));
      expect(rHi.lines[0]).toMatchObject({ amount: 150, rawAmount: 200, limitApplied: 'MAX' });
    });

    it('applies the limits after the per-ticket multiplication', async () => {
      const { owner, trip } = await setup([fixedPerTicket(100, { maxAmount: 250 })]);
      expect((await f.calculate(f.input(owner.id, trip.id, { ticketCount: 5 }))).total).toBe(250);
    });

    it('adds configured tax on top of the charge (exclusive) and records each tax part', async () => {
      const { owner, trip } = await setup([{ rate: 10, taxCodes: ['GST'] }]);
      const r = await f.calculate(f.input(owner.id, trip.id));
      expect(r.total).toBe(100);
      expect(r.totalTax).toBe(18);
      expect(r.lines[0].taxParts).toEqual([{ code: 'GST', percent: 18, amount: 18 }]);
    });

    it('charges no tax when the component lists no tax code', async () => {
      const { owner, trip } = await setup([{ rate: 10 }]);
      expect((await f.calculate(f.input(owner.id, trip.id))).totalTax).toBe(0);
    });

    it('takes the tax percentage from configuration, not code', async () => {
      await f.k.setCfg('tax.rules', [{ code: 'GST', name: 'GST', percent: 12.5, appliesTo: 'FARE' }]);
      const { owner, trip } = await setup([{ rate: 10, taxCodes: ['GST'] }]);
      expect((await f.calculate(f.input(owner.id, trip.id))).totalTax).toBe(12.5);
    });

    it('rounds tax half-up on the rounded charge', async () => {
      const { owner, trip } = await setup([{ rate: 2.5, taxCodes: ['GST'] }]);
      const r = await f.calculate(f.input(owner.id, trip.id, { ticketFareTotal: 100.3 })); // charge 2.51, tax 0.4518 → 0.45
      expect([r.total, r.totalTax]).toEqual([2.51, 0.45]);
    });

    it('refuses to guess when a tax code is not configured', async () => {
      const { owner, trip } = await setup([{ rate: 10, taxCodes: ['VAT'] }]);
      expect(await codeOf(f.calculate(f.input(owner.id, trip.id)))).toEqual({ status: 422, code: 'COMMISSION_NOT_CALCULABLE' });
    });
  });

  describe('refund treatment', () => {
    const base = async (treatment: string) => {
      const { owner, trip } = await setup([{ rate: 10, taxCodes: ['GST'], refundTreatment: treatment }], `REF-${treatment}`);
      return f.calculate(f.input(owner.id, trip.id, { bookingTotal: 1000, ticketFareTotal: 1000 }));
    };
    const calc = () => h.app.get(CommissionCalculator);

    it('REVERSE_PROPORTIONAL gives back refund ÷ booking total of charge and tax', async () => {
      const r = calc().reversalFor(await base('REVERSE_PROPORTIONAL'), 250, 1000);
      expect([r.total, r.totalTax]).toEqual([25, 4.5]);
    });

    it('REVERSE_FULL gives everything back whatever the refund size', async () => {
      const r = calc().reversalFor(await base('REVERSE_FULL'), 1, 1000);
      expect([r.total, r.totalTax]).toEqual([100, 18]);
    });

    it('RETAIN gives nothing back', async () => {
      const r = calc().reversalFor(await base('RETAIN'), 1000, 1000);
      expect([r.total, r.totalTax]).toEqual([0, 0]);
    });

    it('never reverses more than the original charge, even if the refund exceeds the total', async () => {
      const r = calc().reversalFor(await base('REVERSE_PROPORTIONAL'), 5000, 1000);
      expect(r.total).toBe(100);
    });

    it('rounds proportional reversals half-up', async () => {
      const { owner, trip } = await setup([{ rate: 10, refundTreatment: 'REVERSE_PROPORTIONAL' }], 'REF-RND');
      const orig = await f.calculate(f.input(owner.id, trip.id, { ticketFareTotal: 100.05, bookingTotal: 100.05 })); // 10.005 → 10.01
      expect(orig.total).toBe(10.01);
      expect(calc().reversalFor(orig, 33.35, 100.05).total).toBe(3.34); // 10.01 × 33.35/100.05 = 3.3367 → 3.34
    });
  });

  describe('agreement resolution through the calculator', () => {
    it('fails with NO_ACTIVE_AGREEMENT instead of returning zero when nothing applies', async () => {
      const { owner, trip } = await f.ownerWithTrip('NO-AGR');
      expect(await codeOf(f.calculate(f.input(owner.id, trip.id)))).toEqual({ status: 409, code: 'NO_ACTIVE_AGREEMENT' });
    });

    it('ignores agreements that are not approved', async () => {
      const { owner, trip } = await f.ownerWithTrip('DRAFT-AGR');
      for (const status of ['DRAFT', 'PENDING_APPROVAL', 'REJECTED', 'TERMINATED'] as const) await f.seedAgreement(owner.id, [{ rate: 10 }], { status });
      expect((await codeOf(f.calculate(f.input(owner.id, trip.id)))).code).toBe('NO_ACTIVE_AGREEMENT');
    });

    it('picks the version in force at the evaluation time (start inclusive, end exclusive)', async () => {
      const { owner, trip } = await f.ownerWithTrip('DATES');
      const boundary = dayOffset(-30);
      await f.seedAgreement(owner.id, [{ rate: 5 }], { from: dayOffset(-90), to: boundary, title: 'Old' });
      await f.seedAgreement(owner.id, [{ rate: 8 }], { from: boundary, title: 'New' });
      const at = (d: Date) => f.calculate(f.input(owner.id, trip.id, { at: d }));
      expect((await at(dayOffset(-45))).total).toBe(50);
      expect((await at(boundary)).total).toBe(80);
      expect((await at(new Date())).total).toBe(80);
      expect((await codeOf(at(dayOffset(-120)))).code).toBe('NO_ACTIVE_AGREEMENT');
    });

    it('prefers trip > bus > route > owner scope', async () => {
      const { owner, bus, trip } = await f.ownerWithTrip('SCOPES');
      const rate = async () => (await f.calculate(f.input(owner.id, trip.id))).lines[0].rateApplied;
      await f.seedAgreement(owner.id, [{ rate: 10 }]);
      expect(await rate()).toBe(10);
      await f.seedAgreement(owner.id, [{ rate: 9 }], { scope: 'ROUTE', routeId: fx.route.id });
      expect(await rate()).toBe(9);
      await f.seedAgreement(owner.id, [{ rate: 8 }], { scope: 'BUS', busId: bus.id });
      expect(await rate()).toBe(8);
      await f.seedAgreement(owner.id, [{ rate: 7 }], { scope: 'TRIP', tripId: trip.id });
      expect(await rate()).toBe(7);
    });

    it('does not use a scoped agreement for a different trip', async () => {
      const a = await f.ownerWithTrip('SCOPE-A');
      const other = await f.ownerWithTrip('SCOPE-B');
      await f.seedAgreement(a.owner.id, [{ rate: 10 }], { scope: 'TRIP', tripId: a.trip.id });
      const second = await f.prisma.trip.create({ data: { ownerId: a.owner.id, busId: a.bus.id, routeId: fx.route.id, journeyDate: new Date('2031-01-01'), departureTime: new Date('2031-01-01T05:00:00Z'), arrivalTime: new Date('2031-01-01T15:00:00Z'), seaterFare: 0, sleeperSingleFare: 1, sleeperDoubleFare: 1 } });
      expect((await codeOf(f.calculate(f.input(a.owner.id, second.id)))).code).toBe('NO_ACTIVE_AGREEMENT');
      expect(other.owner.id).not.toBe(a.owner.id);
    });

    it('reports ambiguity instead of choosing between two equally specific agreements', async () => {
      const { owner, trip } = await f.ownerWithTrip('AMBIG');
      await f.seedAgreement(owner.id, [{ rate: 10 }]);
      await f.seedAgreement(owner.id, [{ rate: 12 }]);
      expect(await codeOf(f.calculate(f.input(owner.id, trip.id)))).toEqual({ status: 422, code: 'AGREEMENT_AMBIGUOUS' });
    });

    it('never applies another owner\'s agreement', async () => {
      const a = await f.ownerWithTrip('ISO-A');
      const b = await f.ownerWithTrip('ISO-B');
      await f.seedAgreement(a.owner.id, [{ rate: 10 }]);
      expect((await codeOf(f.calculate(f.input(b.owner.id, b.trip.id)))).code).toBe('NO_ACTIVE_AGREEMENT');
    });

    it('rejects a booking currency that differs from the agreement currency (no silent conversion)', async () => {
      const { owner, trip } = await f.ownerWithTrip('CUR');
      await f.seedAgreement(owner.id, [{ rate: 10 }], { currency: 'USD' });
      expect(await codeOf(f.calculate(f.input(owner.id, trip.id)))).toEqual({ status: 409, code: 'AGREEMENT_CURRENCY_MISMATCH' });
    });
  });

  describe('input validation', () => {
    it.each([
      ['zero tickets', { ticketCount: 0 }],
      ['negative fare', { ticketFareTotal: -1 }],
      ['NaN total', { bookingTotal: Number.NaN }],
      ['negative discount', { discountTotal: -5 }],
    ])('refuses %s', async (_n, patch) => {
      const { owner, trip } = await setup([{ rate: 10 }]);
      expect(await codeOf(f.calculate(f.input(owner.id, trip.id, patch)))).toEqual({ status: 422, code: 'COMMISSION_NOT_CALCULABLE' });
    });
  });

  describe('immutable snapshot', () => {
    it('describes the agreement version, inputs, bases and rules used', async () => {
      const { owner, trip } = await setup([{ rate: 10, taxCodes: ['GST'] }]);
      const r: CommissionResult = await f.calculate(f.input(owner.id, trip.id, { discountTotal: 100 }));
      const s = r.snapshot as Record<string, any>;
      expect(s.calculator).toMatchObject({ rounding: 'HALF_UP_TO_PAISA', tax: 'EXCLUSIVE_ON_TOP' });
      expect(s.agreement).toMatchObject({ id: r.agreementId, versionId: r.agreementVersionId, version: 1, currency: 'INR', matchedScope: 'OWNER' });
      expect(s.inputs.basesPaise).toMatchObject({ TICKET_FARE: 100000, NET_OF_DISCOUNT: 90000 });
      expect(s.taxRulesUsed).toEqual([{ code: 'GST', name: 'GST', percent: 18, appliesTo: 'FARE' }]);
    });
  });

  describe('agreement authoring rules that protect the calculator', () => {
    const admin = () => fx.admin.token;
    const body = (ownerId: string, extra: Record<string, unknown>) => agreementBody(ownerId, { components: [{ label: 'Share', type: 'PROFIT_SHARE', basis: 'PROFIT', rate: 20, frequency: 'MONTHLY', refundTreatment: 'RETAIN' }], ...extra });

    it('only allows profit share on an owner-wide agreement (profit is not defined per route/bus/trip)', async () => {
      const { owner, bus } = await f.ownerWithTrip('PS-SCOPE');
      const ok = await f.k.api.post('/admin/agreements', admin(), body(owner.id, {}));
      expect(ok.status).toBe(201);
      const bad = await f.k.api.post('/admin/agreements', admin(), body(owner.id, { scopeType: 'BUS', busId: bus.id }));
      expect(bad.status).toBe(400);
      expect(bad.body.error?.code ?? bad.body.code).toBe('INVALID_AGREEMENT_TERMS');
    });

    it('rejects CUSTOM components that are not per-booking or per-ticket', async () => {
      const { owner } = await f.ownerWithTrip('CUS-RULE');
      const res = await f.k.api.post('/admin/agreements', admin(), body(owner.id, { components: [{ label: 'Odd', type: 'CUSTOM', basis: 'FIXED', amount: 10, frequency: 'MONTHLY', refundTreatment: 'RETAIN' }] }));
      expect(res.status).toBe(400);
      expect(res.body.error?.code ?? res.body.code).toBe('INVALID_AGREEMENT_TERMS');
    });
  });
});
