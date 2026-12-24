import { ConfigEngine } from '../src/platform/config/config.engine';
import { PricingEngine } from '../src/pricing/pricing-engine.service';
import { Api, boot, createTrip, createUser, Fixture, Harness, mintToken, TestUser } from './helpers/harness';

interface OwnerCtx {
  owner: { id: string };
  user: TestUser;
  bus: { id: string };
  trip: { id: string; seats: Record<string, string> };
}

describe('Pricing rule management API', () => {
  let h: Harness;
  let api: Api;
  let fx: Fixture;
  let engine: PricingEngine;
  let config: ConfigEngine;

  beforeAll(async () => {
    h = await boot();
    api = new Api(h.baseUrl);
    engine = h.app.get(PricingEngine);
    config = h.app.get(ConfigEngine);
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    const { allowSelfApproval, resetAndSeed } = await import('./helpers/harness');
    fx = await resetAndSeed(h.prisma);
    await allowSelfApproval(h); // legacy single-admin flows; independent-approval behaviour is covered in phase0-hardening.spec.ts
    engine.invalidate();
    (config as unknown as { cache: Map<string, unknown> }).cache.clear();
  });

  const actor = () => ({ id: fx.admin.id, email: fx.admin.email, role: 'SUPER_ADMIN', scope: 'PLATFORM' as const, ownerId: null, permissions: ['*'] });
  const setConfig = async (
    key: string,
    value: unknown,
    scope: { scopeType: 'GLOBAL' | 'OWNER'; scopeId?: string } = { scopeType: 'GLOBAL' },
    decider: ReturnType<typeof actor> = actor(),
  ) => {
    const res = await config.propose({ key, ...scope, value, reason: 'test' } as never, actor());
    if (res.requiresApproval) {
      const ver = await h.prisma.configurationVersion.findFirstOrThrow({ where: { configurationId: res.configurationId, version: res.version } });
      await config.decide(ver.id, true, decider);
    }
  };

  const body = (extra: Record<string, unknown> = {}) => ({
    name: 'Weekend', scopeType: 'GLOBAL', reason: 'seasonal demand',
    conditions: [{ field: 'IS_WEEKEND', operator: 'EQ', value: true }],
    actions: [{ type: 'ADD_PERCENT', value: 10 }],
    ...extra,
  });
  const create = (extra: Record<string, unknown> = {}, token = fx.admin.token) => api.post('/admin/pricing-rules', token, body(extra));
  const send = (method: 'patch' | 'delete', path: string, token: string | undefined, payload: object) => api.call(method, path, { token, body: payload });
  const audits = (entityId: string) => h.prisma.auditLog.findMany({ where: { entityType: 'PricingRule', entityId }, orderBy: { createdAt: 'asc' } });

  const makeOwner = async (code: string): Promise<OwnerCtx> => {
    const owner = await h.prisma.busOwner.create({ data: { code, legalName: code, displayName: code, status: 'ACTIVE' } });
    const bus = await h.prisma.bus.create({ data: { approvalStatus: 'APPROVED', ownerId: owner.id, registrationNumber: `REG-${code}`, name: code, busType: 'SLEEPER', isAc: true, seatLayoutId: fx.layout.id } });
    const t = await createTrip(h.prisma, { busId: bus.id, routeId: fx.route.id, departureTime: new Date('2030-06-15T10:00:00+05:30') });
    const role = await h.prisma.role.findUniqueOrThrow({ where: { name: 'BUS_OWNER' } });
    const u = await createUser(h.prisma, { role: 'BUS_OWNER', email: `${code.toLowerCase()}@owner.test` });
    await h.prisma.ownerStaff.create({ data: { ownerId: owner.id, userId: u.id, roleId: role.id } });
    return { owner, user: { ...u, token: mintToken(u, 'BUS_OWNER') }, bus, trip: { id: t.id, seats: Object.fromEntries(t.seats.map((s) => [s.seatNumber, s.id])) as Record<string, string> } };
  };
  const enableGate = (o: OwnerCtx, value = true) => setConfig('pricing.owners_can_manage_rules', value, { scopeType: 'OWNER', scopeId: o.owner.id });

  describe('validation', () => {
    it.each([
      ['no actions', { actions: [] }],
      ['missing actions', { actions: undefined }],
      ['missing reason', { reason: undefined }],
      ['unknown property', { bogus: 1 }],
      ['unknown condition field', { conditions: [{ field: 'MOON_PHASE', operator: 'EQ', value: 1 }] }],
      ['negative action value', { actions: [{ type: 'ADD_PERCENT', value: -5 }] }],
      ['too many decimals', { actions: [{ type: 'ADD_PERCENT', value: 1.123456 }] }],
      ['unsupported operator for field', { conditions: [{ field: 'IS_AC', operator: 'GTE', value: true }] }],
      ['wrong value type', { conditions: [{ field: 'IS_WEEKEND', operator: 'EQ', value: 'yes' }] }],
      ['weekday out of range', { conditions: [{ field: 'DAY_OF_WEEK', operator: 'IN', value: [1, 9] }] }],
      ['bad date range', { conditions: [{ field: 'DATE_RANGE', operator: 'BETWEEN', value: { from: '2030-07-01', to: '2030-06-01' } }] }],
      ['BETWEEN min > max', { conditions: [{ field: 'ADVANCE_DAYS', operator: 'BETWEEN', value: { min: 9, max: 1 } }] }],
      ['occupancy > 100', { conditions: [{ field: 'OCCUPANCY_PERCENT', operator: 'GTE', value: 120 }] }],
      ['enum value', { conditions: [{ field: 'DECK', operator: 'EQ', value: 'MIDDLE' }] }],
      ['non-uuid id', { conditions: [{ field: 'ROUTE_ID', operator: 'EQ', value: 'abc' }] }],
      ['>100% discount', { actions: [{ type: 'SUBTRACT_PERCENT', value: 150 }] }],
      ['negative cap', { actions: [{ type: 'ADD_AMOUNT', value: 10, cap: -1 }] }],
      ['GLOBAL with scopeId', { scopeType: 'GLOBAL', scopeId: '00000000-0000-4000-8000-000000000001' }],
      ['ROUTE without scopeId', { scopeType: 'ROUTE' }],
      ['unknown route', { scopeType: 'ROUTE', scopeId: '00000000-0000-4000-8000-000000000001' }],
      ['effectiveTo before effectiveFrom', { effectiveFrom: '2030-02-01T00:00:00Z', effectiveTo: '2030-01-01T00:00:00Z' }],
      ['negative priority', { priority: -1 }],
    ])('rejects %s', async (_label, extra) => {
      const res = await create(extra);
      expect(res.status).toBe(400);
      expect(await h.prisma.pricingRule.count()).toBe(0);
    });

    it('reports every invalid condition with its index', async () => {
      const res = await create({ conditions: [{ field: 'IS_AC', operator: 'GTE', value: true }, { field: 'DECK', operator: 'EQ', value: 'UPPER' }, { field: 'DECK', operator: 'IN', value: 'UPPER' }] });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('conditions[0]');
      expect(JSON.stringify(res.body)).toContain('conditions[2]');
      expect(JSON.stringify(res.body)).not.toContain('conditions[1]');
    });

    it('rejects an owner that does not match the scope target', async () => {
      const o = await makeOwner('OWN-V');
      const other = await h.prisma.busOwner.create({ data: { code: 'OWN-W', legalName: 'W', displayName: 'W', status: 'ACTIVE' } });
      const res = await create({ scopeType: 'BUS', scopeId: o.bus.id, ownerId: other.id });
      expect(res.status).toBe(400);
    });

    it('normalizes stored condition values and keeps decimals as numbers', async () => {
      const res = await create({
        conditions: [{ field: 'DAY_OF_WEEK', operator: 'IN', value: [6, 0, 6] }, { field: 'DATE_RANGE', operator: 'BETWEEN', value: ['2030-06-01', '2030-06-30'] }],
        actions: [{ type: 'ADD_PERCENT', value: 12.5, cap: 99.5, label: 'surge' }],
      });
      expect(res.status).toBe(201);
      expect(res.body.data.conditions.map((c: any) => c.value)).toEqual([[6, 0], { from: '2030-06-01', to: '2030-06-30' }]);
      expect(res.body.data.actions[0]).toMatchObject({ type: 'ADD_PERCENT', value: 12.5, cap: 99.5, label: 'surge' });
      expect(res.body.data).toMatchObject({ status: 'APPROVED', isActive: true, ownerId: null, priority: 100, stackMode: 'STACK', createdByUserId: fx.admin.id });
    });
  });

  describe('CRUD (platform)', () => {
    it('lists with pagination and filters', async () => {
      const a = (await create({ name: 'A', priority: 5 })).body.data;
      await create({ name: 'B', status: 'PENDING', priority: 6 });
      const c = (await create({ name: 'C', isActive: false, scopeType: 'ROUTE', scopeId: fx.route.id, priority: 7 })).body.data;

      const all = await api.get('/admin/pricing-rules', fx.admin.token);
      expect(all.status).toBe(200);
      expect(all.body.data.map((r: any) => r.name)).toEqual(['A', 'B', 'C']);
      expect(all.body.meta).toMatchObject({ page: 1, pageSize: 20, total: 3, totalPages: 1 });

      const page = await api.get('/admin/pricing-rules', fx.admin.token, { page: 2, pageSize: 2 });
      expect(page.body.data.map((r: any) => r.name)).toEqual(['C']);
      expect(page.body.meta).toMatchObject({ page: 2, total: 3, totalPages: 2 });

      const q = (query: Record<string, string | boolean>) => api.get('/admin/pricing-rules', fx.admin.token, query).then((r) => r.body.data.map((x: any) => x.id));
      expect(await q({ isActive: false })).toEqual([c.id]);
      expect(await q({ status: 'PENDING' })).toHaveLength(1);
      expect(await q({ scopeType: 'ROUTE' })).toEqual([c.id]);
      expect(await q({ scopeType: 'GLOBAL', isActive: true, status: 'APPROVED' })).toEqual([a.id]);
      expect(await q({ q: 'b' })).toHaveLength(1);
      expect(await q({ platformOnly: true })).toHaveLength(3);
      expect((await api.get('/admin/pricing-rules', fx.admin.token, { status: 'NOPE' })).status).toBe(400);
    });

    it('gets, updates (replacing conditions and actions), activates/deactivates and soft-deletes', async () => {
      const rule = (await create()).body.data;
      expect((await api.get(`/admin/pricing-rules/${rule.id}`, fx.admin.token)).body.data).toMatchObject({ id: rule.id, name: 'Weekend' });
      expect((await api.get('/admin/pricing-rules/00000000-0000-4000-8000-000000000001', fx.admin.token)).status).toBe(404);
      expect((await api.get('/admin/pricing-rules/nope', fx.admin.token)).status).toBe(400);

      const upd = await send('patch', `/admin/pricing-rules/${rule.id}`, fx.admin.token, {
        name: 'Weekend v2', priority: 3, conditions: [], actions: [{ type: 'SET_PRICE', value: 999 }, { type: 'ADD_AMOUNT', value: 1 }], reason: 'rework',
      });
      expect(upd.status).toBe(200);
      expect(upd.body.data).toMatchObject({ name: 'Weekend v2', priority: 3, status: 'APPROVED', conditions: [] });
      expect(upd.body.data.actions.map((a: any) => a.type)).toEqual(expect.arrayContaining(['SET_PRICE', 'ADD_AMOUNT']));
      expect(await h.prisma.pricingRuleCondition.count({ where: { ruleId: rule.id } })).toBe(0);
      expect(await h.prisma.pricingRuleAction.count({ where: { ruleId: rule.id } })).toBe(2);

      expect((await send('patch', `/admin/pricing-rules/${rule.id}`, fx.admin.token, { name: 'x' })).status).toBe(400); // reason required
      expect((await send('patch', `/admin/pricing-rules/${rule.id}`, fx.admin.token, { actions: [], reason: 'r' })).status).toBe(400);
      expect((await send('patch', `/admin/pricing-rules/${rule.id}`, fx.admin.token, { conditions: [{ field: 'IS_AC', operator: 'GTE', value: true }], reason: 'r' })).status).toBe(400);
      expect((await h.prisma.pricingRuleAction.count({ where: { ruleId: rule.id } }))).toBe(2); // failed updates change nothing

      const off = await api.post(`/admin/pricing-rules/${rule.id}/deactivate`, fx.admin.token, { reason: 'pause' });
      expect(off.body.data.isActive).toBe(false);
      const on = await api.post(`/admin/pricing-rules/${rule.id}/activate`, fx.admin.token, { reason: 'resume' });
      expect(on.body.data.isActive).toBe(true);
      expect((await api.post(`/admin/pricing-rules/${rule.id}/activate`, fx.admin.token, {})).status).toBe(400);

      const del = await send('delete', `/admin/pricing-rules/${rule.id}`, fx.admin.token, { reason: 'obsolete' });
      expect(del.status).toBe(200);
      expect(del.body.data).toMatchObject({ deleted: true, isActive: false });
      const kept = await h.prisma.pricingRule.findUniqueOrThrow({ where: { id: rule.id } });
      expect(kept.isActive).toBe(false);
      expect((await send('delete', `/admin/pricing-rules/${rule.id}`, fx.admin.token, {})).status).toBe(400); // reason required
    });

    it('changing scope re-validates the target', async () => {
      const rule = (await create()).body.data;
      const bad = await send('patch', `/admin/pricing-rules/${rule.id}`, fx.admin.token, { scopeType: 'BUS', scopeId: '00000000-0000-4000-8000-000000000001', reason: 'r' });
      expect(bad.status).toBe(400);
      const ok = await send('patch', `/admin/pricing-rules/${rule.id}`, fx.admin.token, { scopeType: 'ROUTE', scopeId: fx.route.id, reason: 'r' });
      expect(ok.body.data).toMatchObject({ scopeType: 'ROUTE', scopeId: fx.route.id });
    });

    it('requires authentication and the right permissions', async () => {
      expect((await api.get('/admin/pricing-rules')).status).toBe(401);
      expect((await api.get('/admin/pricing-rules', fx.customer.token)).status).toBe(403);
      expect((await create({}, fx.customer.token)).status).toBe(403);

      const perm = await h.prisma.permission.findUniqueOrThrow({ where: { code: 'pricing.view' } });
      const role = await h.prisma.role.create({ data: { name: 'PRICING_VIEWER', scope: 'PLATFORM', rolePermissions: { create: [{ permissionId: perm.id }] } } });
      const viewer = await createUser(h.prisma, { role: role.name });
      expect((await api.get('/admin/pricing-rules', viewer.token)).status).toBe(200);
      expect((await create({}, viewer.token)).status).toBe(403);
      const rule = (await create()).body.data;
      expect((await send('patch', `/admin/pricing-rules/${rule.id}`, viewer.token, { name: 'z', reason: 'r' })).status).toBe(403);
      expect((await api.post(`/admin/pricing-rules/${rule.id}/approve`, viewer.token, { reason: 'r' })).status).toBe(403);
      expect((await api.post('/admin/pricing-rules/preview', viewer.token, { tripId: fx.trip.id, seatIds: [fx.seats.L1] })).status).toBe(200);
    });
  });

  describe('approval workflow', () => {
    it('platform rules are approved immediately unless a status is requested', async () => {
      expect((await create()).body.data.status).toBe('APPROVED');
      const pending = (await create({ status: 'PENDING' })).body.data;
      expect(pending).toMatchObject({ status: 'PENDING', approvedByUserId: null });
      const approved = await api.post(`/admin/pricing-rules/${pending.id}/approve`, fx.admin.token, { reason: 'looks right' });
      expect(approved.body.data).toMatchObject({ status: 'APPROVED', approvedByUserId: fx.admin.id });
      expect((await api.post(`/admin/pricing-rules/${pending.id}/reject`, fx.admin.token, { reason: 'again' })).status).toBe(409);
    });

    it('rejects a pending rule and keeps it out of evaluation', async () => {
      const rule = (await create({ status: 'PENDING', actions: [{ type: 'ADD_AMOUNT', value: 100 }], conditions: [] })).body.data;
      const rej = await api.post(`/admin/pricing-rules/${rule.id}/reject`, fx.admin.token, { reason: 'too aggressive' });
      expect(rej.body.data.status).toBe('REJECTED');
      const q = await api.post('/bookings/quote', fx.customer.token, { tripId: fx.trip.id, seatIds: [fx.seats.L1] });
      expect(q.body.data.baseFare).toBe(800);
    });

    it('enforces maker≠checker unless security.allow_self_approval is on', async () => {
      const rule = (await create({ status: 'PENDING' })).body.data;
      await setConfig('security.allow_self_approval', false);
      const self = await api.post(`/admin/pricing-rules/${rule.id}/approve`, fx.admin.token, { reason: 'me' });
      expect(self.status).toBe(403);
      expect(JSON.stringify(self.body)).toContain('SELF_APPROVAL_FORBIDDEN');

      const checker = await createUser(h.prisma, { role: 'SUPER_ADMIN' });
      const ok = await api.post(`/admin/pricing-rules/${rule.id}/approve`, checker.token, { reason: 'reviewed' });
      expect(ok.body.data).toMatchObject({ status: 'APPROVED', approvedByUserId: checker.id });

      const rule2 = (await create({ status: 'PENDING' })).body.data;
      await setConfig('security.allow_self_approval', true, { scopeType: 'GLOBAL' }, { ...actor(), id: checker.id });
      expect((await api.post(`/admin/pricing-rules/${rule2.id}/approve`, fx.admin.token, { reason: 'ok' })).status).toBe(200);
    });

    it('requires a reason to decide', async () => {
      const rule = (await create({ status: 'PENDING' })).body.data;
      expect((await api.post(`/admin/pricing-rules/${rule.id}/approve`, fx.admin.token, {})).status).toBe(400);
    });
  });

  describe('owner users', () => {
    it('are blocked while pricing.owners_can_manage_rules is false (default)', async () => {
      const o = await makeOwner('OWN-1');
      expect((await create({ scopeType: 'OWNER', scopeId: o.owner.id }, o.user.token)).status).toBe(403);
      expect(JSON.stringify((await create({ scopeType: 'OWNER', scopeId: o.owner.id }, o.user.token)).body)).toContain('OWNER_RULE_MANAGEMENT_DISABLED');
      expect((await api.get('/admin/pricing-rules', o.user.token)).status).toBe(200);
      expect(await h.prisma.pricingRule.count()).toBe(0);
    });

    it('can create rules once enabled, but they stay PENDING until a platform user approves', async () => {
      const o = await makeOwner('OWN-2');
      const other = await makeOwner('OWN-3');
      await enableGate(o);
      const res = await create({ scopeType: 'OWNER', scopeId: o.owner.id, status: 'APPROVED', actions: [{ type: 'ADD_AMOUNT', value: 100 }], conditions: [] }, o.user.token);
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ ownerId: o.owner.id, status: 'PENDING', createdByUserId: o.user.id });

      const quote = (t: OwnerCtx['trip']) => api.post('/admin/pricing-rules/preview', fx.admin.token, { tripId: t.id, seatIds: [t.seats.L1], at: '2030-06-01T10:00:00+05:30' }).then((r) => r.body.data.seats[0].finalPrice);
      expect(await quote(o.trip)).toBe(800);

      expect((await api.post(`/admin/pricing-rules/${res.body.data.id}/approve`, o.user.token, { reason: 'self' })).status).toBe(403);
      expect((await api.post(`/admin/pricing-rules/${res.body.data.id}/approve`, fx.admin.token, { reason: 'ok' })).status).toBe(200);
      expect(await quote(o.trip)).toBe(900);
      expect(await quote(other.trip)).toBe(800);

      // Editing an approved rule creates version 2 for approval; the approved terms stay live until then and are never overwritten.
      const upd = await send('patch', `/admin/pricing-rules/${res.body.data.id}`, o.user.token, { actions: [{ type: 'ADD_AMOUNT', value: 200 }], reason: 'raise' });
      expect(upd.body.data).toMatchObject({ status: 'PENDING', version: 2, supersedesId: res.body.data.id });
      expect(upd.body.data.id).not.toBe(res.body.data.id);
      expect(await quote(o.trip)).toBe(900);
      expect((await api.post(`/admin/pricing-rules/${upd.body.data.id}/approve`, fx.admin.token, { reason: 'ok' })).status).toBe(200);
      expect(await quote(o.trip)).toBe(1000);
    });

    it('is switched off again when the platform withdraws the permission', async () => {
      const o = await makeOwner('OWN-4');
      await enableGate(o);
      const rule = (await create({ scopeType: 'OWNER', scopeId: o.owner.id }, o.user.token)).body.data;
      await enableGate(o, false);
      expect((await send('patch', `/admin/pricing-rules/${rule.id}`, o.user.token, { name: 'x', reason: 'r' })).status).toBe(403);
      expect((await api.post(`/admin/pricing-rules/${rule.id}/deactivate`, o.user.token, { reason: 'r' })).status).toBe(403);
    });

    it('cannot create GLOBAL/ROUTE rules, target others, or impersonate another owner', async () => {
      const o = await makeOwner('OWN-5');
      const other = await makeOwner('OWN-6');
      await enableGate(o);
      expect((await create({ scopeType: 'GLOBAL' }, o.user.token)).status).toBe(403);
      expect((await create({ scopeType: 'ROUTE', scopeId: fx.route.id }, o.user.token)).status).toBe(403);
      expect((await create({ scopeType: 'OWNER', scopeId: other.owner.id }, o.user.token)).status).toBe(403);
      expect((await create({ scopeType: 'BUS', scopeId: other.bus.id }, o.user.token)).status).toBe(403);
      expect((await create({ scopeType: 'TRIP', scopeId: other.trip.id }, o.user.token)).status).toBe(403);
      expect((await create({ scopeType: 'OWNER', scopeId: o.owner.id, ownerId: other.owner.id }, o.user.token)).status).toBe(403);
      expect((await create({ scopeType: 'BUS', scopeId: fx.bus.id }, o.user.token)).status).toBe(403); // platform fleet bus
      expect((await create({ scopeType: 'BUS', scopeId: o.bus.id }, o.user.token)).status).toBe(201);
      expect((await create({ scopeType: 'TRIP', scopeId: o.trip.id }, o.user.token)).status).toBe(201);
      expect(await h.prisma.pricingRule.count({ where: { ownerId: { not: o.owner.id } } })).toBe(0);
    });

    it('cannot see or touch another owner’s rules or platform rules, and only lists their own', async () => {
      const a = await makeOwner('OWN-7');
      const b = await makeOwner('OWN-8');
      await enableGate(a);
      await enableGate(b);
      const ruleB = (await create({ scopeType: 'OWNER', scopeId: b.owner.id }, b.user.token)).body.data;
      const platform = (await create()).body.data;
      const ruleA = (await create({ scopeType: 'OWNER', scopeId: a.owner.id }, a.user.token)).body.data;

      for (const target of [ruleB, platform]) {
        const p = `/admin/pricing-rules/${target.id}`;
        expect((await api.get(p, a.user.token)).status).toBe(403);
        expect((await send('patch', p, a.user.token, { name: 'hijack', reason: 'r' })).status).toBe(403);
        expect((await api.post(`${p}/deactivate`, a.user.token, { reason: 'r' })).status).toBe(403);
        expect((await api.post(`${p}/activate`, a.user.token, { reason: 'r' })).status).toBe(403);
        expect((await send('delete', p, a.user.token, { reason: 'r' })).status).toBe(403);
      }
      expect((await h.prisma.pricingRule.findUniqueOrThrow({ where: { id: ruleB.id } })).name).toBe(ruleB.name);

      const mine = await api.get('/admin/pricing-rules', a.user.token);
      expect(mine.body.data.map((r: any) => r.id)).toEqual([ruleA.id]);
      expect((await api.get('/admin/pricing-rules', a.user.token, { ownerId: b.owner.id })).status).toBe(403);
      expect((await send('delete', `/admin/pricing-rules/${ruleA.id}`, a.user.token, { reason: 'mine' })).status).toBe(200);
    });

    it('preview is limited to own trips and own draft rules; holidays are platform-only', async () => {
      const a = await makeOwner('OWN-9');
      const b = await makeOwner('OWN-10');
      await enableGate(b);
      const draftB = (await create({ scopeType: 'OWNER', scopeId: b.owner.id }, b.user.token)).body.data;
      const mine = await api.post('/admin/pricing-rules/preview', a.user.token, { tripId: a.trip.id, seatIds: [a.trip.seats.L1] });
      expect(mine.status).toBe(200);
      expect(mine.body.data.seats[0]).toMatchObject({ basePrice: 800, finalPrice: 800 });
      expect((await api.post('/admin/pricing-rules/preview', a.user.token, { tripId: b.trip.id, seatIds: [b.trip.seats.L1] })).status).toBe(403);
      expect((await api.post('/admin/pricing-rules/preview', a.user.token, { tripId: fx.trip.id, seatIds: [fx.seats.L1] })).status).toBe(403);
      expect((await api.post('/admin/pricing-rules/preview', a.user.token, { tripId: a.trip.id, seatIds: [a.trip.seats.L1], includeRuleIds: [draftB.id] })).status).toBe(403);
      expect((await api.get('/admin/holidays', a.user.token)).status).toBe(403);
      expect((await api.post('/admin/holidays', a.user.token, { date: '2030-01-01', name: 'x', reason: 'r' })).status).toBe(403);
    });
  });

  describe('preview validation', () => {
    it('rejects bad input and unknown trips/seats', async () => {
      const pv = (b: object) => api.post('/admin/pricing-rules/preview', fx.admin.token, b);
      expect((await pv({ tripId: fx.trip.id, seatIds: [] })).status).toBe(400);
      expect((await pv({ tripId: 'x', seatIds: [fx.seats.L1] })).status).toBe(400);
      expect((await pv({ tripId: fx.trip.id, seatIds: [fx.seats.L1, fx.seats.L1] })).status).toBe(400);
      expect((await pv({ tripId: fx.trip.id, seatIds: [fx.seats.L1], extra: 1 })).status).toBe(400);
      expect((await pv({ tripId: '00000000-0000-4000-8000-000000000001', seatIds: [fx.seats.L1] })).status).toBe(400);
      expect((await pv({ tripId: fx.trip.id, seatIds: ['00000000-0000-4000-8000-000000000001'] })).status).toBe(400);
      expect((await pv({ tripId: fx.trip.id, seatIds: [fx.seats.L1], includeRuleIds: ['00000000-0000-4000-8000-000000000001'] })).status).toBe(400);
    });

    it('returns the full breakdown including coupon, fees and taxes', async () => {
      await create({ conditions: [], actions: [{ type: 'ADD_AMOUNT', value: 100 }] });
      const res = await api.post('/admin/pricing-rules/preview', fx.admin.token, { tripId: fx.trip.id, seatIds: [fx.seats.L1], couponCode: 'TESTPCT' });
      expect(res.status).toBe(200);
      expect(res.body.data.fare).toMatchObject({ baseFare: 900, discount: 90, convenienceFee: 20, currency: expect.any(String) });
      expect(res.body.data.coupon).toMatchObject({ code: 'TESTPCT' });
      expect(res.body.data.seats[0].adjustments).toHaveLength(1);
      expect(res.body.data.rulesApplied).toHaveLength(1);
    });
  });

  describe('audit trail', () => {
    it('records every change with the actor, before/after and mandatory reason', async () => {
      const rule = (await create({ status: 'PENDING', reason: 'launch promo' })).body.data;
      await send('patch', `/admin/pricing-rules/${rule.id}`, fx.admin.token, { name: 'Renamed', reason: 'typo' });
      await api.post(`/admin/pricing-rules/${rule.id}/approve`, fx.admin.token, { reason: 'checked' });
      await api.post(`/admin/pricing-rules/${rule.id}/deactivate`, fx.admin.token, { reason: 'paused' });
      await api.post(`/admin/pricing-rules/${rule.id}/activate`, fx.admin.token, { reason: 'resumed' });
      await send('delete', `/admin/pricing-rules/${rule.id}`, fx.admin.token, { reason: 'retired' });

      const log = await audits(rule.id);
      expect(log.map((a) => [a.action, a.reason])).toEqual([
        ['PRICING_RULE_CREATED', 'launch promo'], ['PRICING_RULE_UPDATED', 'typo'], ['PRICING_RULE_APPROVED', 'checked'],
        ['PRICING_RULE_DEACTIVATED', 'paused'], ['PRICING_RULE_ACTIVATED', 'resumed'], ['PRICING_RULE_DELETED', 'retired'],
      ]);
      expect(log.every((a) => a.actorUserId === fx.admin.id && a.actorRole === 'SUPER_ADMIN')).toBe(true);
      expect(log[1]).toMatchObject({ before: expect.objectContaining({ name: 'Weekend' }), after: expect.objectContaining({ name: 'Renamed' }) });
      expect(log[2]).toMatchObject({ before: { status: 'PENDING' }, after: { status: 'APPROVED' } });
    });

    it('attributes owner changes to the owner and does not audit failed requests', async () => {
      const o = await makeOwner('OWN-11');
      await enableGate(o);
      const res = await create({ scopeType: 'OWNER', scopeId: o.owner.id }, o.user.token);
      const [entry] = await audits(res.body.data.id);
      expect(entry).toMatchObject({ action: 'PRICING_RULE_CREATED', actorUserId: o.user.id, ownerId: o.owner.id });
      const before = await h.prisma.auditLog.count({ where: { entityType: 'PricingRule' } });
      await create({ actions: [] });
      await create({ scopeType: 'GLOBAL' }, o.user.token);
      expect(await h.prisma.auditLog.count({ where: { entityType: 'PricingRule' } })).toBe(before);
    });
  });

  describe('holidays', () => {
    const holiday = (extra: Record<string, unknown> = {}, token = fx.admin.token) =>
      api.post('/admin/holidays', token, { date: '2030-08-15', name: 'Independence Day', reason: 'national holiday', ...extra });

    it('creates, reads, lists, updates and deletes with audit entries', async () => {
      const created = await holiday();
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({ date: '2030-08-15', name: 'Independence Day', regionCode: null, isActive: true });
      const id = created.body.data.id;
      await holiday({ date: '2030-01-26', name: 'Republic Day', regionCode: 'IN' });
      await holiday({ date: '2030-10-02', name: 'Gandhi Jayanti', isActive: false });

      expect((await api.get(`/admin/holidays/${id}`, fx.admin.token)).body.data.name).toBe('Independence Day');
      const list = await api.get('/admin/holidays', fx.admin.token);
      expect(list.body.data.map((x: any) => x.date)).toEqual(['2030-01-26', '2030-08-15', '2030-10-02']);
      expect(list.body.meta.total).toBe(3);
      const q = (query: Record<string, string | boolean | number>) => api.get('/admin/holidays', fx.admin.token, query).then((r) => r.body.data.map((x: any) => x.date));
      expect(await q({ from: '2030-02-01', to: '2030-09-01' })).toEqual(['2030-08-15']);
      expect(await q({ isActive: false })).toEqual(['2030-10-02']);
      expect(await q({ regionCode: 'IN' })).toEqual(['2030-01-26']);
      expect(await q({ page: 2, pageSize: 2 })).toEqual(['2030-10-02']);

      const upd = await send('patch', `/admin/holidays/${id}`, fx.admin.token, { name: 'Independence Day (India)', regionCode: 'IN-MH', reason: 'rename' });
      expect(upd.body.data).toMatchObject({ name: 'Independence Day (India)', regionCode: 'IN-MH', date: '2030-08-15' });
      expect((await send('delete', `/admin/holidays/${id}`, fx.admin.token, { reason: 'wrong year' })).body.data).toEqual({ id, deleted: true });
      expect((await api.get(`/admin/holidays/${id}`, fx.admin.token)).status).toBe(404);

      const log = await h.prisma.auditLog.findMany({ where: { entityType: 'Holiday', entityId: id }, orderBy: { createdAt: 'asc' } });
      expect(log.map((a) => [a.action, a.reason])).toEqual([['HOLIDAY_CREATED', 'national holiday'], ['HOLIDAY_UPDATED', 'rename'], ['HOLIDAY_DELETED', 'wrong year']]);
    });

    it('validates input and rejects duplicates for the same date and region (including null region)', async () => {
      expect((await holiday({ date: '2030-02-30' })).status).toBe(400);
      expect((await holiday({ date: '15-08-2030' })).status).toBe(400);
      expect((await holiday({ name: '' })).status).toBe(400);
      expect((await holiday({ reason: undefined })).status).toBe(400);
      expect((await holiday({ extra: true })).status).toBe(400);
      expect((await holiday()).status).toBe(201);
      expect((await holiday()).status).toBe(409);
      expect((await holiday({ regionCode: 'IN' })).status).toBe(201);
      const other = (await holiday({ date: '2030-08-16' })).body.data;
      expect((await send('patch', `/admin/holidays/${other.id}`, fx.admin.token, { date: '2030-08-15', reason: 'move' })).status).toBe(409);
    });

    it('is restricted to users holding pricing.manage', async () => {
      expect((await api.get('/admin/holidays')).status).toBe(401);
      expect((await holiday({}, fx.customer.token)).status).toBe(403);
      expect((await api.get('/admin/holidays', fx.customer.token)).status).toBe(403);
    });
  });
});
