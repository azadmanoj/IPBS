import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { ConfigEngine } from '../src/platform/config/config.engine';
import { Api, boot, createTrip, Fixture, futureDeparture, Harness, mintToken, resetAndSeed, TestUser } from './helpers/harness';

/** Body-first wrapper over the shared supertest helper (which is token-first). */
const wrap = (api: Api) => ({
  get: (p: string, token?: string) => api.get(p, token),
  post: (p: string, body: object = {}, o: { token?: string } = {}) => api.post(p, o.token, body),
  patch: (p: string, body: object = {}, o: { token?: string } = {}) => api.call('patch', p, { token: o.token, body }),
  delete: (p: string, o: { token?: string; body?: object } = {}) => api.call('delete', p, { token: o.token, body: o.body }),
});

/** Creates an owner (tenant) with one bus on the shared test layout. */
async function createOwner(prisma: PrismaClient, fx: Fixture, code: string) {
  const owner = await prisma.busOwner.create({ data: { code, type: 'BUSINESS', legalName: `${code} Travels`, displayName: `${code} Travels`, status: 'ACTIVE', verificationStatus: 'VERIFIED' } });
  const bus = await prisma.bus.create({
    data: { approvalStatus: 'APPROVED', ownerId: owner.id, registrationNumber: `MP09${code}01`, name: `${code} Coach`, busType: 'SLEEPER', isAc: true, seatLayoutId: fx.layout.id },
  });
  await prisma.ownerAgreement.create({
    data: {
      ownerId: owner.id, title: 'Test agreement', status: 'ACTIVE', currentVersion: 1,
      versions: { create: { version: 1, status: 'ACTIVE', effectiveFrom: new Date(0), currency: 'INR', changeReason: 'test', settlementTerms: {}, components: { create: [{ label: 'c', type: 'PERCENTAGE_COMMISSION', basis: 'TICKET_FARE', rate: 10, frequency: 'PER_BOOKING' }] } } },
    },
  });
  return { owner, bus };
}

async function createStaff(prisma: PrismaClient, ownerId: string | null, roleName: string, email: string): Promise<TestUser> {
  const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
  const user = await prisma.user.create({
    data: { name: email.split('@')[0], email, passwordHash: await bcrypt.hash('Passw0rd1', 4), roleId: role.id, ...(ownerId ? { ownerStaff: { create: { ownerId, roleId: role.id } } } : {}) },
  });
  return { id: user.id, name: user.name, email, password: 'Passw0rd1', token: mintToken(user, roleName) };
}

describe('Configuration engine', () => {
  let h: Harness;
  let api: ReturnType<typeof wrap>;
  let fx: Fixture;
  let engine: ConfigEngine;

  beforeAll(async () => {
    h = await boot();
    api = wrap(new Api(h.baseUrl));
    engine = h.app.get(ConfigEngine);
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    h.app.get(ConfigEngine).invalidateAll();
  });

  const set = (body: Record<string, unknown>, token = fx.admin.token) =>
    api.post('/admin/config', { reason: 'test change', ...body }, { token } as never);
  const KEY = 'booking.max_seats_per_booking';

  it('serves seeded global values and never substitutes a missing one', async () => {
    expect(await engine.get('seat_lock.minutes')).toBeGreaterThan(0);
    await h.prisma.platformConfiguration.deleteMany({ where: { key: 'booking.advance_booking_days' } });
    await engine.get('booking.advance_booking_days').then(
      () => { throw new Error('should have thrown'); },
      (e) => expect(e.getResponse()).toMatchObject({ code: 'CONFIGURATION_MISSING', details: { key: 'booking.advance_booking_days' } }),
    );
  });

  it('applies precedence Trip > Bus > Route > Owner > Global', async () => {
    const ctx = { ownerId: fx.bus.ownerId, busId: fx.bus.id, routeId: fx.route.id, tripId: fx.trip.id };
    const base = await engine.get(KEY, ctx);
    for (const [scopeType, scopeId, value] of [['OWNER', ctx.ownerId, 11], ['ROUTE', ctx.routeId, 12], ['BUS', ctx.busId, 13], ['TRIP', ctx.tripId, 14]] as const) {
      expect((await set({ key: KEY, scopeType, scopeId, value })).status).toBe(201);
    }
    expect(await engine.get(KEY, ctx)).toBe(14);
    expect(await engine.get(KEY, { ...ctx, tripId: undefined })).toBe(13);
    expect(await engine.get(KEY, { ...ctx, tripId: undefined, busId: undefined })).toBe(12);
    expect(await engine.get(KEY, { ownerId: ctx.ownerId })).toBe(11);
    expect(await engine.get(KEY)).toBe(base);
  });

  it('explicit inherit defers to the next level; a locked global value cannot be overridden', async () => {
    const ctx = { ownerId: fx.bus.ownerId, busId: fx.bus.id, tripId: fx.trip.id };
    await set({ key: KEY, scopeType: 'BUS', scopeId: ctx.busId, value: 9 });
    await set({ key: KEY, scopeType: 'TRIP', scopeId: ctx.tripId, inherit: true });
    expect(await engine.get(KEY, ctx)).toBe(9);

    const global = await h.prisma.platformConfiguration.findFirstOrThrow({ where: { key: KEY, scopeType: 'GLOBAL' } });
    const lock = await api.patch(`/admin/config/${global.id}`, { key: KEY, scopeType: 'GLOBAL', value: 5, allowOverride: false, reason: 'lock' }, { token: fx.admin.token } as never);
    expect(lock.status).toBe(200);
    expect(await engine.get(KEY, ctx)).toBe(5); // existing bus override ignored while locked
    const blocked = await set({ key: KEY, scopeType: 'OWNER', scopeId: ctx.ownerId, value: 3 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('OVERRIDE_LOCKED');
  });

  it('honours effective dates', async () => {
    const before = await engine.get(KEY);
    const future = new Date(Date.now() + 5 * 86_400_000);
    const res = await set({ key: KEY, scopeType: 'GLOBAL', value: 4, effectiveFrom: future.toISOString() });
    expect(res.status).toBe(201);
    expect(await engine.get(KEY)).toBe(before);
    expect(await engine.get(KEY, {}, new Date(future.getTime() + 1000))).toBe(4);
  });

  it('validates keys, scopes, values and requires a reason', async () => {
    expect((await set({ key: 'nope.key', scopeType: 'GLOBAL', value: 1 })).body.error.code).toBe('UNKNOWN_CONFIG_KEY');
    expect((await set({ key: KEY, scopeType: 'GLOBAL', value: 'abc' })).body.error.code).toBe('INVALID_CONFIG_VALUE');
    expect((await set({ key: 'tax.rules', scopeType: 'TRIP', scopeId: fx.trip.id, value: [] })).body.error.code).toBe('SCOPE_NOT_ALLOWED');
    expect((await set({ key: KEY, scopeType: 'BUS', value: 2 })).status).toBe(400);
    const noReason = await api.post('/admin/config', { key: KEY, scopeType: 'GLOBAL', value: 2 }, { token: fx.admin.token } as never);
    expect(noReason.status).toBe(400);
  });

  it('puts sensitive changes through approval and keeps a version history + audit trail', async () => {
    const key = 'pricing.convenience_fee';
    const before = await engine.get(key);
    const global = await h.prisma.platformConfiguration.findFirstOrThrow({ where: { key, scopeType: 'GLOBAL' } });
    const res = await api.patch(`/admin/config/${global.id}`, { key, scopeType: 'GLOBAL', value: { mode: 'FIXED', value: 99, perSeat: false }, reason: 'raise fee' }, { token: fx.admin.token } as never);
    expect(res.body.data).toMatchObject({ requiresApproval: true, status: 'PENDING' });
    expect(await engine.get(key)).toEqual(before); // not live yet

    const pending = (await api.get('/admin/config/approvals', fx.admin.token)).body.data;
    expect(pending).toHaveLength(1);
    // Self-approval is off by default, so an independent approver applies the change.
    const approver = await createStaff(h.prisma, null, 'SUPER_ADMIN', 'approver@test.ipbs.dev');
    const ok = await api.post(`/admin/config/versions/${pending[0].id}/approve`, { note: 'ok' }, { token: approver.token } as never);
    expect(ok.status).toBe(201);
    expect(await engine.get(key)).toMatchObject({ value: 99 });

    const history = (await api.get(`/admin/config/${global.id}/history`, fx.admin.token)).body.data;
    expect(history.versions.map((v: any) => v.status)).toEqual(['APPROVED', 'APPROVED']);
    expect(history.versions[0].changedBy).toBe('Test Admin');
    const audit = await h.prisma.auditLog.findMany({ where: { entityType: 'PlatformConfiguration', entityId: global.id } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['CONFIG_CHANGE_PROPOSED', 'CONFIG_CHANGE_APPROVED']));
    expect(audit.every((a) => a.actorUserId)).toBe(true);
  });

  it('requires an independent approver by default, and supports rejection', async () => {
    expect(await engine.get('security.allow_self_approval')).toBe(false); // seeded secure default

    const cur = await h.prisma.platformConfiguration.findFirstOrThrow({ where: { key: 'financial.currency', scopeType: 'GLOBAL' } });
    await api.patch(`/admin/config/${cur.id}`, { key: 'financial.currency', scopeType: 'GLOBAL', value: 'USD', reason: 'x' }, { token: fx.admin.token } as never);
    const v2 = (await api.get('/admin/config/approvals', fx.admin.token)).body.data[0];
    const self = await api.post(`/admin/config/versions/${v2.id}/approve`, {}, { token: fx.admin.token } as never);
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');

    const second = await createStaff(h.prisma, null, 'SUPER_ADMIN', 'second.admin@test.ipbs.dev');
    const rejected = await api.post(`/admin/config/versions/${v2.id}/reject`, { note: 'no' }, { token: second.token } as never);
    expect(rejected.body.data.status).toBe('REJECTED');
    expect(await engine.get('financial.currency')).toBe('INR');
    expect((await api.post(`/admin/config/versions/${v2.id}/approve`, {}, { token: second.token } as never)).status).toBe(409);
  });

  it('lets owners tune only their own owner-editable settings', async () => {
    const a = await createOwner(h.prisma, fx, 'AAA');
    const b = await createOwner(h.prisma, fx, 'BBB');
    const userA = await createStaff(h.prisma, a.owner.id, 'BUS_OWNER', 'owner.a@test.ipbs.dev');

    expect((await set({ key: KEY, scopeType: 'OWNER', scopeId: a.owner.id, value: 2 }, userA.token)).status).toBe(201);
    expect(await engine.get(KEY, { ownerId: a.owner.id })).toBe(2);
    expect((await set({ key: KEY, scopeType: 'OWNER', scopeId: b.owner.id, value: 2 }, userA.token)).status).toBe(403);
    expect((await set({ key: KEY, scopeType: 'GLOBAL', value: 2 }, userA.token)).status).toBe(403); // owners cannot change global configuration
    expect((await set({ key: 'tax.rules', scopeType: 'OWNER', scopeId: a.owner.id, value: [] }, userA.token)).status).toBe(403);
    expect((await set({ key: KEY, scopeType: 'BUS', scopeId: b.bus.id, value: 2 }, userA.token)).status).toBe(403);
    expect(await engine.get(KEY, { ownerId: b.owner.id })).not.toBe(2);
  });

  it('exposes only non-sensitive public configuration', async () => {
    const res = await api.get('/platform/config');
    expect(res.status).toBe(200);
    expect(res.body.data['financial.currency']).toBe('INR');
    expect(res.body.data['cancellation.refund_slabs']).toHaveLength(3);
    expect(JSON.stringify(res.body)).not.toMatch(/secret|password|token/i);
  });
});

describe('RBAC and owner isolation', () => {
  let h: Harness;
  let api: ReturnType<typeof wrap>;
  let fx: Fixture;

  beforeAll(async () => {
    h = await boot();
    api = wrap(new Api(h.baseUrl));
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    h.app.get(ConfigEngine).invalidateAll();
  });

  it('lets the Super Admin create a custom role whose permissions are enforced and editable live', async () => {
    const perms = (await api.get('/admin/permissions', fx.admin.token)).body.data.flatMap((g: any) => g.permissions.map((p: any) => p.code));
    expect(perms).toEqual(expect.arrayContaining(['bookings.view', 'trips.manage', 'roles.manage']));

    const created = await api.post('/admin/roles', { name: 'BOOKING_VIEWER', scope: 'PLATFORM', description: 'read only', permissionCodes: ['bookings.view', 'dashboard.view'], reason: 'support team' }, { token: fx.admin.token } as never);
    expect(created.status).toBe(201);
    const roleId = created.body.data.id;
    const staff = await api.post('/admin/users', { name: 'Support Agent', email: 'support@test.ipbs.dev', password: 'Passw0rd1', roleId }, { token: fx.admin.token } as never);
    expect(staff.status).toBe(201);

    const login = await api.post('/auth/login', { email: 'support@test.ipbs.dev', password: 'Passw0rd1' });
    expect(login.body.data.user.permissions).toEqual(['bookings.view', 'dashboard.view']);
    const token = login.body.data.accessToken;
    expect((await api.get('/admin/bookings', token)).status).toBe(200);
    expect((await api.get('/admin/trips', token)).status).toBe(403);
    expect((await api.get('/admin/config/definitions', token)).status).toBe(403);

    // Granting a permission takes effect on the very next request.
    await api.patch(`/admin/roles/${roleId}`, { permissionCodes: ['trips.view'], reason: 'swap' }, { token: fx.admin.token } as never);
    expect((await api.get('/admin/trips', token)).status).toBe(200);
    expect((await api.get('/admin/bookings', token)).status).toBe(403);

    const audit = await h.prisma.auditLog.findMany({ where: { entityType: 'Role', entityId: roleId } });
    expect(audit.map((a) => a.action).sort()).toEqual(['ROLE_CREATED', 'ROLE_UPDATED']);
    expect(audit.find((a) => a.action === 'ROLE_UPDATED')?.before).toMatchObject({ permissions: ['bookings.view', 'dashboard.view'] });
  });

  it('protects system roles and roles that are in use; rejects unknown permissions', async () => {
    const roles = (await api.get('/admin/roles', fx.admin.token)).body.data as any[];
    const names = roles.map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(['SUPER_ADMIN', 'BUS_OWNER', 'OPERATIONS_MANAGER', 'ACCOUNTANT', 'CONDUCTOR', 'CUSTOMER']));
    const superAdmin = roles.find((r) => r.name === 'SUPER_ADMIN');
    expect((await api.patch(`/admin/roles/${superAdmin.id}`, { permissionCodes: [], reason: 'x' }, { token: fx.admin.token } as never)).status).toBe(403);
    expect((await api.delete(`/admin/roles/${superAdmin.id}`, { token: fx.admin.token, body: { reason: 'x' } } as never)).status).toBe(403);
    expect((await api.post('/admin/roles', { name: 'BAD_ROLE', scope: 'OWNER', permissionCodes: ['not.real'], reason: 'x' }, { token: fx.admin.token } as never)).body.error.code).toBe('UNKNOWN_PERMISSION');

    const role = (await api.post('/admin/roles', { name: 'TEMP_ROLE', scope: 'PLATFORM', permissionCodes: ['dashboard.view'], reason: 'x' }, { token: fx.admin.token } as never)).body.data;
    await createStaff(h.prisma, null, 'TEMP_ROLE', 'temp@test.ipbs.dev');
    expect((await api.delete(`/admin/roles/${role.id}`, { token: fx.admin.token, body: { reason: 'cleanup' } } as never)).body.error.code).toBe('ROLE_IN_USE');
  });

  it('denies customers and anonymous callers on admin endpoints', async () => {
    for (const path of ['/admin/bookings', '/admin/roles', '/admin/config', '/admin/audit-logs', '/admin/buses']) {
      expect((await api.get(path, fx.customer.token)).status).toBe(403);
      expect((await api.get(path)).status).toBe(401);
    }
  });

  it('confines owner staff to their own owner everywhere', async () => {
    const a = await createOwner(h.prisma, fx, 'AAA');
    const b = await createOwner(h.prisma, fx, 'BBB');
    const userA = await createStaff(h.prisma, a.owner.id, 'BUS_OWNER', 'owner.a@test.ipbs.dev');
    const tripA = await createTrip(h.prisma, { busId: a.bus.id, routeId: fx.route.id, departureTime: futureDeparture(4, 9) });
    const tripB = await createTrip(h.prisma, { busId: b.bus.id, routeId: fx.route.id, departureTime: futureDeparture(4, 9) });

    // Lists are forced to the owner's own data.
    const buses = (await api.get('/admin/buses', userA.token)).body.data;
    expect(buses.map((x: any) => x.id)).toEqual([a.bus.id]);
    expect((await api.get(`/admin/buses?ownerId=${b.owner.id}`, userA.token)).status).toBe(403);
    const trips = (await api.get('/admin/trips?pageSize=50', userA.token)).body.data;
    expect(trips.map((t: any) => t.id)).toEqual([tripA.id]);

    // Direct object access across owners is rejected.
    expect((await api.get(`/admin/buses/${b.bus.id}`, userA.token)).status).toBe(403);
    expect((await api.get(`/admin/trips/${tripB.id}`, userA.token)).status).toBe(403);
    expect((await api.get(`/admin/trips/${tripB.id}/seats`, userA.token)).status).toBe(403);
    expect((await api.post(`/admin/trips/${tripB.id}/seats/block`, { seatIds: [tripB.seats[0].id] }, { token: userA.token } as never)).status).toBe(403);
    expect((await api.patch(`/admin/buses/${b.bus.id}`, { name: 'hijack' }, { token: userA.token } as never)).status).toBe(403);

    // Creating records for another owner's bus is rejected; own bus works (agreement present).
    const dep = futureDeparture(6, 8);
    const body = (busId: string) => ({ busId, routeId: fx.route.id, departureTime: dep.toISOString(), arrivalTime: new Date(dep.getTime() + 36e5 * 10).toISOString(), seaterFare: 0, sleeperSingleFare: 800, sleeperDoubleFare: 1500 });
    expect((await api.post('/admin/trips', body(b.bus.id), { token: userA.token } as never)).status).toBe(403);
    const own = await api.post('/admin/trips', body(a.bus.id), { token: userA.token } as never);
    expect(own.status).toBe(201);
    expect(own.body.data.ownerId).toBe(a.owner.id);

    // Reports and dashboards are forced to the owner.
    expect((await api.get(`/admin/reports/routes?ownerId=${b.owner.id}`, userA.token)).status).toBe(403);
    expect((await api.get('/admin/reports/revenue/daily', userA.token)).status).toBe(200);
    expect((await api.get('/admin/dashboard', userA.token)).status).toBe(200);
    // Owner staff cannot read platform-level configuration writes / roles.
    expect((await api.get('/admin/roles', userA.token)).status).toBe(403);
    expect((await api.get('/admin/owners/anything', userA.token)).status).not.toBe(200);
  });

  it('isolates bookings: an owner only sees and cancels bookings of their own trips', async () => {
    const a = await createOwner(h.prisma, fx, 'AAA');
    const userA = await createStaff(h.prisma, a.owner.id, 'BUS_OWNER', 'owner.a@test.ipbs.dev');
    const raw = new Api(h.baseUrl);
    const { holdAndBook, pay } = await import('./helpers/harness');
    const booking = await holdAndBook(raw, fx, fx.customer, ['L1']);
    await pay(raw, fx.customer, booking.id); // platform-owner trip

    expect((await api.get('/admin/bookings', userA.token)).body.data).toHaveLength(0);
    expect((await api.get(`/admin/bookings/${booking.id}`, userA.token)).status).toBe(403);
    expect((await api.post(`/admin/bookings/${booking.id}/cancel`, { reason: 'x' }, { token: userA.token } as never)).status).toBe(403);
    expect((await api.get('/admin/bookings', fx.admin.token)).body.data).toHaveLength(1);
  });

  it('blocks staff of a suspended owner and honours deactivation', async () => {
    const a = await createOwner(h.prisma, fx, 'AAA');
    const userA = await createStaff(h.prisma, a.owner.id, 'BUS_OWNER', 'owner.a@test.ipbs.dev');
    expect((await api.get('/admin/buses', userA.token)).status).toBe(200);
    await h.prisma.busOwner.update({ where: { id: a.owner.id }, data: { status: 'SUSPENDED' } });
    const res = await api.get('/admin/buses', userA.token);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('OWNER_SUSPENDED');
    await h.prisma.busOwner.update({ where: { id: a.owner.id }, data: { status: 'ACTIVE' } });
    await h.prisma.user.update({ where: { id: userA.id }, data: { isActive: false } });
    expect((await api.get('/admin/buses', userA.token)).status).toBe(401);
  });

  it('lets owners create staff only with assignable owner-scoped roles, inside their own owner', async () => {
    const a = await createOwner(h.prisma, fx, 'AAA');
    const userA = await createStaff(h.prisma, a.owner.id, 'BUS_OWNER', 'owner.a@test.ipbs.dev');
    const roles = (await api.get('/admin/roles', fx.admin.token)).body.data as any[];
    const idOf = (n: string) => roles.find((r) => r.name === n).id;

    const ok = await api.post('/admin/users', { name: 'Ops Manager', email: 'ops@test.ipbs.dev', password: 'Passw0rd1', roleId: idOf('OPERATIONS_MANAGER') }, { token: userA.token } as never);
    expect(ok.status).toBe(201);
    expect(ok.body.data.ownerId).toBe(a.owner.id);
    expect((await api.post('/admin/users', { name: 'Evil', email: 'evil@test.ipbs.dev', password: 'Passw0rd1', roleId: idOf('SUPER_ADMIN') }, { token: userA.token } as never)).status).toBe(403);
    const ops = (await api.post('/auth/login', { email: 'ops@test.ipbs.dev', password: 'Passw0rd1' })).body.data;
    expect(ops.user).toMatchObject({ role: 'OPERATIONS_MANAGER', ownerId: a.owner.id, scope: 'OWNER' });
    expect((await api.get('/admin/buses', ops.accessToken)).body.data.map((x: any) => x.id)).toEqual([a.bus.id]);
    expect((await api.get('/admin/finance/settlements', ops.accessToken)).status).not.toBe(200);
  });
});
