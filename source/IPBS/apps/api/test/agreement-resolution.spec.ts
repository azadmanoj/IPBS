import { AgreementScope, AgreementStatus } from '@prisma/client';
import { AgreementResolutionService } from '../src/owners/agreement-resolution.service';
import { Fixture, Harness, boot, createTrip, resetAndSeed, TestUser } from './helpers/harness';
import { makeKit } from './owners.helpers';

const D0 = new Date('2031-01-01T00:00:00Z');
const D1 = new Date('2031-02-01T00:00:00Z');
const D2 = new Date('2031-03-01T00:00:00Z');
const at = (d: Date, ms = 0) => new Date(d.getTime() + ms);

describe('Agreement resolution', () => {
  let h: Harness;
  let fx: Fixture;
  let k: ReturnType<typeof makeKit>;
  let admin: TestUser;
  let svc: AgreementResolutionService;
  let owner: { id: string };
  let bus: { id: string };
  let bus2: { id: string };
  let trip: { id: string };
  let trip2: { id: string };

  beforeAll(async () => {
    h = await boot();
    k = makeKit(h);
    svc = h.app.get(AgreementResolutionService);
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    k.engine().invalidateAll();
    admin = fx.admin;
    owner = await k.dbOwner('RES-OWN');
    const layoutId = fx.layout.id;
    bus = await h.prisma.bus.create({ data: { approvalStatus: 'APPROVED', ownerId: owner.id, registrationNumber: 'MP09RES01', name: 'R1', busType: 'SLEEPER', isAc: true, seatLayoutId: layoutId } });
    bus2 = await h.prisma.bus.create({ data: { approvalStatus: 'APPROVED', ownerId: owner.id, registrationNumber: 'MP09RES02', name: 'R2', busType: 'SLEEPER', isAc: true, seatLayoutId: layoutId } });
    trip = await createTrip(h.prisma, { busId: bus.id, routeId: fx.route.id, departureTime: new Date('2031-01-15T10:00:00+05:30') });
    trip2 = await createTrip(h.prisma, { busId: bus2.id, routeId: fx.reverseRoute.id, departureTime: new Date('2031-01-15T10:00:00+05:30') });
  });

  /** Writes an agreement straight to the database (the API forbids back-dated and overlapping ones). */
  const seed = (o: {
    scope?: AgreementScope; routeId?: string; busId?: string; tripId?: string; from?: Date; to?: Date | null; rate?: number; title?: string;
    versionStatus?: AgreementStatus; agreementStatus?: AgreementStatus; ownerId?: string;
  } = {}) =>
    h.prisma.ownerAgreement.create({
      data: {
        ownerId: o.ownerId ?? owner.id, title: o.title ?? `Agreement ${o.scope ?? 'OWNER'} ${o.rate ?? 10}`, status: o.agreementStatus ?? 'ACTIVE', currentVersion: 1,
        scopeType: o.scope ?? 'OWNER', routeId: o.routeId, busId: o.busId, tripId: o.tripId,
        versions: {
          create: {
            version: 1, status: o.versionStatus ?? 'ACTIVE', effectiveFrom: o.from ?? D0, effectiveTo: o.to === undefined ? null : o.to, currency: 'INR', changeReason: 'seed',
            settlementTerms: { frequency: 'WEEKLY', holdDays: 2, minimumPayout: 0, paymentTermsDays: 7, deductExpenses: false },
            components: { create: [{ label: 'Commission', type: 'PERCENTAGE_COMMISSION', basis: 'TICKET_FARE', rate: o.rate ?? 10, frequency: 'PER_BOOKING', refundTreatment: 'REVERSE_PROPORTIONAL' }] },
          },
        },
        },
      include: { versions: true },
    });

  // ───────────────────────── No agreement ─────────────────────────

  it('returns nothing – and refuses to finalise – when no approved agreement applies (never zero, never a default)', async () => {
    expect(await svc.resolve({ tripId: trip.id, at: at(D0, 1000) })).toBeNull();
    await expect(svc.resolveOrThrow({ tripId: trip.id, at: at(D0, 1000) })).rejects.toMatchObject({
      response: { code: 'NO_ACTIVE_AGREEMENT', details: expect.objectContaining({ ownerId: owner.id, tripId: trip.id }) },
    });
    const res = await k.api.get('/admin/agreements/resolve', admin.token, { tripId: trip.id, at: at(D0, 1000).toISOString() });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NO_ACTIVE_AGREEMENT');
    expect(res.body.error.message).toMatch(/Financial finalisation is blocked/);
  });

  it('ignores agreements that are not approved or not in force', async () => {
    for (const versionStatus of ['DRAFT', 'PENDING_APPROVAL', 'REJECTED', 'EXPIRED', 'TERMINATED'] as AgreementStatus[]) {
      await seed({ versionStatus, agreementStatus: 'DRAFT', title: `status ${versionStatus}` });
    }
    expect(await svc.resolve({ ownerId: owner.id, at: at(D0, 1000) })).toBeNull();
  });

  it('never uses another owner’s agreement', async () => {
    const other = await k.dbOwner('RES-OTHER');
    await seed({ ownerId: other.id, rate: 99 });
    expect(await svc.resolve({ ownerId: owner.id, at: at(D0, 1000) })).toBeNull();
    expect((await svc.resolveOrThrow({ ownerId: other.id, at: at(D0, 1000) })).components[0].rate).toBe(99);
  });

  // ───────────────────────── Effective dates ─────────────────────────

  it('honours effective dates exactly: start inclusive, end exclusive', async () => {
    await seed({ from: D0, to: D1 });
    expect(await svc.resolve({ ownerId: owner.id, at: at(D0, -1) })).toBeNull();
    expect((await svc.resolve({ ownerId: owner.id, at: D0 }))?.effectiveFrom).toEqual(D0);
    expect(await svc.resolve({ ownerId: owner.id, at: at(D1, -1) })).not.toBeNull();
    expect(await svc.resolve({ ownerId: owner.id, at: D1 })).toBeNull();
  });

  it('picks the right version of an agreement as its terms change over time', async () => {
    const a = await seed({ from: D0, to: D1, rate: 10 });
    await h.prisma.agreementVersion.create({
      data: {
        agreementId: a.id, version: 2, status: 'ACTIVE', effectiveFrom: D1, currency: 'INR', changeReason: 'renegotiated', settlementTerms: {},
        components: { create: [{ label: 'Commission', type: 'PERCENTAGE_COMMISSION', basis: 'TICKET_FARE', rate: 14, frequency: 'PER_BOOKING' }] },
      },
    });
    const before = await svc.resolveOrThrow({ ownerId: owner.id, at: at(D1, -1000) });
    const after = await svc.resolveOrThrow({ ownerId: owner.id, at: at(D1, 1000) });
    expect([before.version, before.components[0].rate]).toEqual([1, 10]);
    expect([after.version, after.components[0].rate]).toEqual([2, 14]);
    expect(after.agreementId).toBe(before.agreementId);
  });

  it('defaults to "now" when no time is given', async () => {
    await seed({ from: new Date(Date.now() - 3600_000), to: null });
    expect(await svc.resolve({ ownerId: owner.id })).not.toBeNull();
  });

  // ───────────────────────── Scope precedence ─────────────────────────

  describe('scope precedence', () => {
    it('the most specific scope in force wins: TRIP > BUS > ROUTE > OWNER', async () => {
      const ownerWide = await seed({ rate: 10 });
      const route = await seed({ scope: 'ROUTE', routeId: fx.route.id, rate: 11 });
      const busWide = await seed({ scope: 'BUS', busId: bus.id, rate: 12 });
      const tripOnly = await seed({ scope: 'TRIP', tripId: trip.id, rate: 13 });
      const when = at(D0, 1000);

      const t = await svc.resolveOrThrow({ tripId: trip.id, at: when });
      expect([t.matchedScope, t.agreementId, t.components[0].rate]).toEqual(['TRIP', tripOnly.id, 13]);
      expect(t.scope).toEqual({ type: 'TRIP', routeId: null, busId: null, tripId: trip.id });

      const b = await svc.resolveOrThrow({ busId: bus.id, routeId: fx.route.id, at: when });
      expect([b.matchedScope, b.agreementId]).toEqual(['BUS', busWide.id]);

      const r = await svc.resolveOrThrow({ ownerId: owner.id, routeId: fx.route.id, at: when });
      expect([r.matchedScope, r.agreementId]).toEqual(['ROUTE', route.id]);

      const o = await svc.resolveOrThrow({ ownerId: owner.id, at: when });
      expect([o.matchedScope, o.agreementId]).toEqual(['OWNER', ownerWide.id]);

      // A trip on another bus and route only sees the owner-wide agreement.
      const other = await svc.resolveOrThrow({ tripId: trip2.id, at: when });
      expect([other.matchedScope, other.agreementId]).toEqual(['OWNER', ownerWide.id]);
    });

    it('falls back to a less specific scope when the specific one is not in force at that time', async () => {
      const ownerWide = await seed({ rate: 10 });
      await seed({ scope: 'TRIP', tripId: trip.id, from: D1, to: D2, rate: 13 });
      expect((await svc.resolveOrThrow({ tripId: trip.id, at: at(D0, 5000) })).agreementId).toBe(ownerWide.id);
      expect((await svc.resolveOrThrow({ tripId: trip.id, at: at(D1, 5000) })).matchedScope).toBe('TRIP');
      expect((await svc.resolveOrThrow({ tripId: trip.id, at: at(D2, 5000) })).agreementId).toBe(ownerWide.id);
    });

    it('agreements for a different route, bus or trip never apply', async () => {
      await seed({ scope: 'ROUTE', routeId: fx.reverseRoute.id });
      await seed({ scope: 'BUS', busId: bus2.id });
      await seed({ scope: 'TRIP', tripId: trip2.id });
      expect(await svc.resolve({ tripId: trip.id, at: at(D0, 1000) })).toBeNull();
    });

    it('works for suspended owners too (finance still has to close their trips)', async () => {
      await seed();
      await h.prisma.busOwner.update({ where: { id: owner.id }, data: { status: 'SUSPENDED' } });
      expect(await svc.resolve({ ownerId: owner.id, at: at(D0, 1000) })).not.toBeNull();
    });
  });

  // ───────────────────────── Ambiguity ─────────────────────────

  describe('ambiguity', () => {
    it('two equally specific agreements in force are an error that names the candidates – no tie-break', async () => {
      const a = await seed({ title: 'Deal A', rate: 10 });
      const b = await seed({ title: 'Deal B', rate: 12 });
      await expect(svc.resolve({ ownerId: owner.id, at: at(D0, 1000) })).rejects.toMatchObject({
        status: 422,
        response: {
          code: 'AGREEMENT_AMBIGUOUS',
          details: { scope: 'OWNER', candidates: expect.arrayContaining([expect.objectContaining({ agreementId: a.id, name: 'Deal A' }), expect.objectContaining({ agreementId: b.id, name: 'Deal B' })]) },
        },
      });
      const res = await k.api.get('/admin/agreements/resolve', admin.token, { ownerId: owner.id, at: at(D0, 1000).toISOString() });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('AGREEMENT_AMBIGUOUS');
    });

    it('is only an error at the deciding level: a more specific unique agreement still wins', async () => {
      await seed({ title: 'Deal A' });
      await seed({ title: 'Deal B' });
      const route = await seed({ scope: 'ROUTE', routeId: fx.route.id, title: 'Route deal' });
      expect((await svc.resolveOrThrow({ tripId: trip.id, at: at(D0, 1000) })).agreementId).toBe(route.id);
      await expect(svc.resolve({ tripId: trip2.id, at: at(D0, 1000) })).rejects.toMatchObject({ response: { code: 'AGREEMENT_AMBIGUOUS' } });
    });

    it('overlap is only ambiguous while both are in force', async () => {
      await seed({ title: 'Deal A', from: D0, to: D1 });
      await seed({ title: 'Deal B', from: D1 });
      expect((await svc.resolveOrThrow({ ownerId: owner.id, at: at(D0, 1000) })).agreementName).toBe('Deal A');
      expect((await svc.resolveOrThrow({ ownerId: owner.id, at: at(D1, 1000) })).agreementName).toBe('Deal B');
    });
  });

  // ───────────────────────── Context validation ─────────────────────────

  describe('context validation', () => {
    it('needs an owner, bus or trip, and rejects contradictory or unknown references', async () => {
      await expect(svc.resolve({ at: D0 })).rejects.toMatchObject({ response: { code: 'OWNER_REQUIRED' } });
      await expect(svc.resolve({ routeId: fx.route.id })).rejects.toMatchObject({ response: { code: 'OWNER_REQUIRED' } });
      const other = await k.dbOwner('RES-OTHER-2');
      await expect(svc.resolve({ tripId: trip.id, ownerId: other.id })).rejects.toMatchObject({ response: { code: 'CONTEXT_MISMATCH' } });
      await expect(svc.resolve({ tripId: trip.id, busId: bus2.id })).rejects.toMatchObject({ response: { code: 'CONTEXT_MISMATCH' } });
      await expect(svc.resolve({ tripId: trip.id, routeId: fx.reverseRoute.id })).rejects.toMatchObject({ response: { code: 'CONTEXT_MISMATCH' } });
      await expect(svc.resolve({ busId: bus.id, ownerId: other.id })).rejects.toMatchObject({ response: { code: 'CONTEXT_MISMATCH' } });
      await expect(svc.resolve({ tripId: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ status: 404 });
      await expect(svc.resolve({ busId: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ status: 404 });
    });
  });

  // ───────────────────────── API endpoint ─────────────────────────

  describe('GET /admin/agreements/resolve', () => {
    it('returns the applicable terms, and is confined to the caller’s own owner', async () => {
      await seed({ rate: 10 });
      const route = await seed({ scope: 'ROUTE', routeId: fx.route.id, rate: 11 });
      const q = { tripId: trip.id, at: at(D0, 1000).toISOString() };

      const res = await k.api.get('/admin/agreements/resolve', admin.token, q);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ agreementId: route.id, matchedScope: 'ROUTE', ownerId: owner.id, version: 1, currency: 'INR' });
      expect(res.body.data.components[0]).toMatchObject({ type: 'PERCENTAGE_COMMISSION', basis: 'TICKET_FARE', rate: 11, refundTreatment: 'REVERSE_PROPORTIONAL' });
      expect(res.body.data.settlementTerms).toMatchObject({ frequency: 'WEEKLY', holdDays: 2 });

      const mine = await k.staff('BUS_OWNER', 'mine@owner.test', owner.id);
      const foreign = await k.staff('BUS_OWNER', 'foreign@owner.test', (await k.dbOwner('RES-FOREIGN')).id);
      expect((await k.api.get('/admin/agreements/resolve', mine.token, q)).status).toBe(200);
      expect((await k.api.get('/admin/agreements/resolve', foreign.token, q)).status).toBe(404); // someone else's trip looks like it does not exist
      expect((await k.api.get('/admin/agreements/resolve', foreign.token, { ownerId: owner.id })).status).toBe(403);
      expect((await k.api.get('/admin/agreements/resolve', fx.customer.token, q)).status).toBe(403);
      expect((await k.api.get('/admin/agreements/resolve', undefined, q)).status).toBe(401);
      expect((await k.api.get('/admin/agreements/resolve', admin.token, { tripId: 'nope' })).status).toBe(400);
      expect((await k.api.get('/admin/agreements/resolve', admin.token, { ...q, at: 'yesterday-ish' })).status).toBe(400);
    });
  });
});
