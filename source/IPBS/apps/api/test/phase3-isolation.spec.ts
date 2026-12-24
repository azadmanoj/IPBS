import { Fixture, Harness, SeatNo, TestUser, boot, resetAndSeed } from './helpers/harness';
import { makeFinanceKit } from './commission.helpers';
import { pdf } from './owners.helpers';

/**
 * Phase 3 – tenant isolation and least privilege: passenger data, booking visibility, staff permission ceilings and a
 * cross-owner attack matrix. Every attacker is a real owner account; the owner scope always comes from the token.
 */
describe('Owner isolation & staff least-privilege (Phase 3)', () => {
  let h: Harness;
  let fx: Fixture;
  let f: ReturnType<typeof makeFinanceKit>;
  let admin: TestUser;
  let A: Awaited<ReturnType<ReturnType<typeof makeFinanceKit>['ownerWithTrip']>>;
  let B: Awaited<ReturnType<ReturnType<typeof makeFinanceKit>['ownerWithTrip']>>;
  let ownerA: TestUser;
  let ownerB: TestUser;
  let opsA: TestUser;
  let accountantA: TestUser;
  let conductorA: TestUser;
  let agentA: TestUser;
  let agent2A: TestUser;

  beforeAll(async () => {
    h = await boot();
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    f = makeFinanceKit(h, fx);
    f.k.engine().invalidateAll();
    ({ admin } = await f.k.baseUsers(fx));
    A = await f.ownerWithTrip('ISOA');
    B = await f.ownerWithTrip('ISOB');
    await f.seedAgreement(A.owner.id, [{ rate: 10 }]);
    await f.seedAgreement(B.owner.id, [{ rate: 12 }]);
    ownerA = await f.k.staff('BUS_OWNER', 'owner-a@test.ipbs.dev', A.owner.id);
    ownerB = await f.k.staff('BUS_OWNER', 'owner-b@test.ipbs.dev', B.owner.id);
    opsA = await f.k.staff('OPERATIONS_MANAGER', 'ops-a@test.ipbs.dev', A.owner.id);
    accountantA = await f.k.staff('ACCOUNTANT', 'acc-a@test.ipbs.dev', A.owner.id);
    conductorA = await f.k.staff('CONDUCTOR', 'cond-a@test.ipbs.dev', A.owner.id);
    agentA = await f.k.staff('BOOKING_AGENT', 'agent-a@test.ipbs.dev', A.owner.id);
    agent2A = await f.k.staff('BOOKING_AGENT', 'agent2-a@test.ipbs.dev', A.owner.id);
  });

  const api = () => f.k.api;
  const patch = (path: string, token: string, body: object) => api().call('patch', path, { token, body });
  const offline = (token: string, o: typeof A, seat: SeatNo, name: string, extra: Record<string, unknown> = {}) =>
    api().post('/admin/bookings', token, {
      tripId: o.trip.id, seatIds: [o.fx2.seats[seat]], boardingPointId: fx.boarding[0].id, droppingPointId: fx.dropping[0].id,
      passengers: [{ name, age: 31, gender: 'MALE', mobile: '9876543210', email: 'rahul.sharma@example.test' }],
      contact: { name, phone: '9876543210', email: 'rahul.sharma@example.test' }, source: 'AGENT', payment: { method: 'CASH', amount: 860 }, ...extra,
    });
  const denied = (status: number) => expect([403, 404]).toContain(status);
  /** Naming another owner is either refused outright or answered with data that contains nothing of theirs (the error echo of the URL is not data). */
  const confined = (res: { status: number; body: { data?: unknown } }, needle: string) => {
    if (res.status === 403 || res.status === 404) return;
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body.data ?? null)).not.toContain(needle);
  };

  describe('passenger data and booking visibility', () => {
    let ownBooking: string;
    let otherBooking: string;
    beforeEach(async () => {
      const a = await offline(agentA.token, A, 'L1', 'Rahul Sharma');
      expect(a.status).toBe(201);
      ownBooking = a.body.data.id;
      const o = await offline(ownerA.token, A, 'L2', 'Meera Joshi', { source: 'OFFLINE' });
      expect(o.status).toBe(201);
      otherBooking = o.body.data.id;
    });

    it('agents see and open only the bookings they created; owners and ops managers see all', async () => {
      const mine = await api().get('/admin/bookings', agentA.token);
      expect(mine.body.data.map((b: { id: string }) => b.id)).toEqual([ownBooking]);
      expect((await api().get('/admin/bookings', agent2A.token)).body.data).toHaveLength(0);
      denied((await api().get(`/admin/bookings/${otherBooking}`, agentA.token)).status);
      denied((await api().get(`/admin/bookings/${ownBooking}`, agent2A.token)).status);
      expect((await api().get('/admin/bookings', ownerA.token)).body.data).toHaveLength(2);
      expect((await api().get('/admin/bookings', opsA.token)).body.data).toHaveLength(2);
    });

    it('staff without passengers.view see masked names and phones, cannot search by name, and cannot read manifests or tickets', async () => {
      const list = await api().get('/admin/bookings', accountantA.token);
      expect(list.status).toBe(200);
      const row = list.body.data.find((b: { id: string }) => b.id === ownBooking);
      expect(row.contactName).toBe('R•••');
      expect(row.contactPhone).toBe('XXXXXX3210');
      expect(JSON.stringify(list.body)).not.toContain('Rahul');
      expect((await api().get('/admin/bookings', accountantA.token, { passenger: 'rahul' })).status).toBe(403);

      const detail = await api().get(`/admin/bookings/${ownBooking}`, accountantA.token);
      expect(JSON.stringify(detail.body)).not.toContain('Rahul');
      expect(JSON.stringify(detail.body)).not.toContain('9876543210');

      expect((await api().get(`/admin/trips/${A.trip.id}/manifest`, accountantA.token)).status).toBe(403);
      expect((await api().get(`/bookings/${ownBooking}/ticket`, accountantA.token)).status).toBe(403);
    });

    it('roles that need passengers get full details: owner, ops manager, conductor (manifest) and the agent’s own booking', async () => {
      expect(JSON.stringify((await api().get(`/admin/bookings/${ownBooking}`, ownerA.token)).body)).toContain('Rahul Sharma');
      expect(JSON.stringify((await api().get(`/admin/bookings/${ownBooking}`, agentA.token)).body)).toContain('Rahul Sharma');
      const manifest = await api().get(`/admin/trips/${A.trip.id}/manifest`, conductorA.token);
      expect(manifest.status).toBe(200);
      expect(JSON.stringify(manifest.body)).toContain('Rahul Sharma');
      expect((await api().get(`/admin/trips/${A.trip.id}/manifest`, agentA.token)).status).toBe(403);
      const ticket = await api().binary(`/bookings/${ownBooking}/ticket`, ownerA.token);
      expect(ticket.status).toBe(200);
      expect(ticket.body.subarray(0, 4).toString()).toBe('%PDF');
    });

    it('an agent can sell seats but cannot cancel, manage trips or see finance', async () => {
      expect((await api().post(`/admin/bookings/${ownBooking}/cancel`, agentA.token, { reason: 'changed my mind' })).status).toBe(403);
      expect((await api().post('/admin/trips', agentA.token, {})).status).toBe(403);
      expect((await api().get('/admin/finance/balances', agentA.token)).status).toBe(403);
      expect((await api().get(`/admin/finance/owners/${A.owner.id}/ledger`, agentA.token)).status).toBe(403);
    });
  });

  describe('staff permission ceiling', () => {
    const role = async (name: string, perms: string[], scope: 'OWNER' | 'PLATFORM' = 'OWNER') => {
      const r = await h.prisma.role.create({ data: { name, scope, isSystem: false } });
      const rows = await h.prisma.permission.findMany({ where: { code: { in: perms } } });
      await h.prisma.rolePermission.createMany({ data: rows.map((p) => ({ roleId: r.id, permissionId: p.id })) });
      return r;
    };
    const create = (token: string, roleId: string, email: string) => api().post('/admin/users', token, { name: 'New Staff', email, password: 'Passw0rd1', roleId });
    const roleId = async (name: string) => (await h.prisma.role.findUniqueOrThrow({ where: { name } })).id;

    it('owners can create staff in the allowed roles but never an owner-level role, and the list matches', async () => {
      expect((await create(ownerA.token, await roleId('BOOKING_AGENT'), 'new-agent@test.ipbs.dev')).status).toBe(201);
      const user = await h.prisma.user.findUniqueOrThrow({ where: { email: 'new-agent@test.ipbs.dev' }, include: { ownerStaff: true } });
      expect(user.ownerStaff?.ownerId).toBe(A.owner.id);
      const res = await create(ownerA.token, await roleId('BUS_OWNER'), 'clone@test.ipbs.dev');
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ROLE_NOT_ASSIGNABLE');
      expect((await create(ownerA.token, await roleId('SUPER_ADMIN'), 'root@test.ipbs.dev')).status).toBe(403);

      const roles = await api().get('/admin/staff-roles', ownerA.token);
      expect(roles.status).toBe(200);
      const names = roles.body.data.map((r: { name: string }) => r.name);
      expect(names).toEqual(expect.arrayContaining(['OPERATIONS_MANAGER', 'ACCOUNTANT', 'CONDUCTOR', 'BOOKING_AGENT']));
      expect(names).not.toContain('BUS_OWNER');
      expect(names).not.toContain('SUPER_ADMIN');
    });

    it('an assignable role carrying permissions the owner does not hold is refused (PERMISSION_CEILING)', async () => {
      await role('OVERPOWERED', ['trips.view', 'owners.approve']);
      await f.k.setCfg('staff.owner_assignable_roles', ['OPERATIONS_MANAGER', 'OVERPOWERED']);
      const res = await create(ownerA.token, await roleId('OVERPOWERED'), 'over@test.ipbs.dev');
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('PERMISSION_CEILING');
      expect((await api().get('/admin/staff-roles', ownerA.token)).body.data.map((r: { name: string }) => r.name)).not.toContain('OVERPOWERED');
    });

    it('a delegated user manager cannot grant more than they hold, change their own role, or manage the owner account', async () => {
      await role('LIMITED_MGR', ['users.manage', 'trips.view', 'dashboard.view']);
      await f.k.setCfg('staff.owner_assignable_roles', ['OPERATIONS_MANAGER', 'LIMITED_MGR', 'BOOKING_AGENT']);
      const mgr = await f.k.staff('LIMITED_MGR', 'mgr-a@test.ipbs.dev', A.owner.id);

      const grant = await create(mgr.token, await roleId('OPERATIONS_MANAGER'), 'esc@test.ipbs.dev');
      expect(grant.status).toBe(403);
      expect(grant.body.error.code).toBe('PERMISSION_CEILING');

      const self = await patch(`/admin/users/${mgr.id}`, mgr.token, { roleId: await roleId('OPERATIONS_MANAGER') });
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('SELF_ROLE_CHANGE');

      const ownerAcct = await patch(`/admin/users/${ownerA.id}`, mgr.token, { isActive: false });
      expect(ownerAcct.status).toBe(403);
      expect(ownerAcct.body.error.code).toBe('PERMISSION_CEILING');
      expect((await h.prisma.user.findUniqueOrThrow({ where: { id: ownerA.id } })).isActive).toBe(true);

      const roleSwap = await patch(`/admin/users/${agentA.id}`, mgr.token, { roleId: await roleId('OPERATIONS_MANAGER') });
      expect(roleSwap.status).toBe(403);
    });

    it('owner users cannot reach role, permission or platform user administration', async () => {
      for (const path of ['/admin/roles', '/admin/permissions']) expect((await api().get(path, ownerA.token)).status).toBe(403);
      const other = await api().post('/admin/users', ownerA.token, { name: 'Sneaky', email: 'sneaky@test.ipbs.dev', password: 'Passw0rd1', roleId: await roleId('OPERATIONS_MANAGER'), ownerId: B.owner.id });
      expect(other.status).toBe(201);
      const created = await h.prisma.user.findUniqueOrThrow({ where: { email: 'sneaky@test.ipbs.dev' }, include: { ownerStaff: true } });
      expect(created.ownerStaff?.ownerId).toBe(A.owner.id);
    });
  });

  describe('cross-owner attack matrix (owner A attacking owner B)', () => {
    let bBooking: string;
    let bDocId: string;
    let bAgreementId: string;

    beforeEach(async () => {
      bBooking = (await offline(ownerB.token, B, 'L1', 'Bhavna Rao', { source: 'OFFLINE' })).body.data.id;
      const up = await api().call('post', `/admin/buses/${B.bus.id}/documents`, { token: ownerB.token }).field('type', 'PERMIT').attach('file', pdf(), { filename: 'p.pdf', contentType: 'application/pdf' });
      bDocId = up.body.data.id;
      bAgreementId = (await h.prisma.ownerAgreement.findFirstOrThrow({ where: { ownerId: B.owner.id } })).id;
      await f.bookAndPay(B.fx2, fx.customer, ['L2']);
    });

    it('cannot read or touch B’s bookings, manifest, tickets or seat data', async () => {
      denied((await api().get(`/admin/bookings/${bBooking}`, ownerA.token)).status);
      denied((await api().post(`/admin/bookings/${bBooking}/cancel`, ownerA.token, { reason: 'attack attempt' })).status);
      denied((await api().get(`/bookings/${bBooking}`, ownerA.token)).status);
      denied((await api().get(`/bookings/${bBooking}/ticket`, ownerA.token)).status);
      denied((await api().get(`/admin/trips/${B.trip.id}/manifest`, ownerA.token)).status);
      denied((await api().get(`/admin/trips/${B.trip.id}`, ownerA.token)).status);
      const list = await api().get('/admin/bookings', ownerA.token, { passenger: 'Bhavna' });
      expect(list.body.data).toHaveLength(0);
      const booked = await offline(ownerA.token, B, 'L3', 'Intruder');
      denied(booked.status);
    });

    it('cannot see or modify B’s buses, documents or fleet', async () => {
      denied((await api().get(`/admin/buses/${B.bus.id}`, ownerA.token)).status);
      denied((await patch(`/admin/buses/${B.bus.id}`, ownerA.token, { name: 'Hijacked' })).status);
      denied((await api().get(`/admin/buses/${B.bus.id}/documents`, ownerA.token)).status);
      denied((await api().get(`/admin/buses/${B.bus.id}/documents/${bDocId}/download`, ownerA.token)).status);
      denied((await api().post(`/admin/buses/${B.bus.id}/documents/${bDocId}/verify`, ownerA.token, {})).status);
      denied((await api().post(`/admin/buses/${B.bus.id}/resubmit`, ownerA.token, {})).status);
      expect((await api().get('/admin/buses', ownerA.token)).body.data.map((b: { id: string }) => b.id)).toEqual([A.bus.id]);
      const forged = await api().post('/admin/trips', ownerA.token, { busId: B.bus.id, routeId: fx.route.id, departureTime: new Date(Date.now() + 20 * 86_400_000).toISOString(), arrivalTime: new Date(Date.now() + 21 * 86_400_000).toISOString(), seaterFare: 0, sleeperSingleFare: 1, sleeperDoubleFare: 1 });
      denied(forged.status);
    });

    it('cannot request, list or decide changes to B’s trips', async () => {
      denied((await api().post(`/admin/trips/${B.trip.id}/change-requests`, ownerA.token, { kind: 'CANCEL', reason: 'sabotage the other owner' })).status);
      const req = await api().post(`/admin/trips/${B.trip.id}/change-requests`, ownerB.token, { kind: 'CANCEL', reason: 'legitimate reason here' });
      expect(req.status).toBe(201);
      expect((await api().get('/admin/trip-change-requests', ownerA.token)).body.data).toHaveLength(0);
      expect((await api().post(`/admin/trip-change-requests/${req.body.data.id}/approve`, ownerA.token, {})).status).toBe(403);
      expect((await api().post(`/admin/trip-change-requests/${req.body.data.id}/reject`, ownerA.token, { reason: 'no way' })).status).toBe(403);
    });

    it('cannot read B’s owner profile, bank data, agreements or agreement documents', async () => {
      denied((await api().get(`/admin/owners/${B.owner.id}`, ownerA.token)).status);
      denied((await api().get(`/admin/owners/${B.owner.id}/bank-accounts`, ownerA.token)).status);
      denied((await api().get(`/admin/owners/${B.owner.id}/documents`, ownerA.token)).status);
      denied((await patch(`/admin/owners/${B.owner.id}`, ownerA.token, { displayName: 'Hijacked' })).status);
      denied((await api().get(`/admin/agreements/${bAgreementId}`, ownerA.token)).status);
      denied((await api().get(`/admin/agreements/${bAgreementId}/documents`, ownerA.token)).status);
      const mine = await api().get('/admin/agreements', ownerA.token, { ownerId: B.owner.id });
      expect((mine.body.data ?? []).every((a: { ownerId: string }) => a.ownerId === A.owner.id)).toBe(true);
      denied((await api().post(`/admin/agreements/${bAgreementId}/approve`, ownerA.token, {})).status);
    });

    it('cannot read B’s ledger, statements, balances, settlements, expenses or reports', async () => {
      denied((await api().get(`/admin/finance/owners/${B.owner.id}/ledger`, ownerA.token)).status);
      denied((await api().get(`/admin/finance/owners/${B.owner.id}/statement`, ownerA.token, { format: 'csv', from: '2020-01-01', to: '2099-01-01' })).status);
      const bTx = await h.prisma.financialTransaction.findFirstOrThrow({ where: { ownerId: B.owner.id } });
      denied((await api().get(`/admin/finance/transactions/${bTx.id}`, ownerA.token)).status);
      confined(await api().get('/admin/finance/transactions', ownerA.token, { ownerId: B.owner.id }), bTx.id);
      confined(await api().get('/admin/finance/balances', ownerA.token, { ownerId: B.owner.id }), B.owner.id);
      confined(await api().get('/admin/finance/settlements', ownerA.token, { ownerId: B.owner.id }), B.owner.id);
      confined(await api().get('/admin/finance/expenses', ownerA.token, { ownerId: B.owner.id }), B.owner.id);

      const dash = await api().get('/admin/dashboard/overview', ownerA.token, { ownerId: B.owner.id });
      confined(dash, B.owner.id);
      confined(await api().get('/admin/reports/payments', ownerA.token, { from: '2020-01-01', to: '2099-01-01' }), bBooking);
    });

    it('cannot list or edit B’s staff', async () => {
      const staffB = await f.k.staff('CONDUCTOR', 'cond-b@test.ipbs.dev', B.owner.id);
      confined(await api().get('/admin/users', ownerA.token, { ownerId: B.owner.id }), staffB.email);
      denied((await patch(`/admin/users/${staffB.id}`, ownerA.token, { isActive: false })).status);
      expect((await h.prisma.user.findUniqueOrThrow({ where: { id: staffB.id } })).isActive).toBe(true);
    });

    it('B’s staff tokens are equally confined: an agent of B cannot see A’s booking or manifest', async () => {
      const agentB = await f.k.staff('BOOKING_AGENT', 'agent-b@test.ipbs.dev', B.owner.id);
      const aBooking = (await offline(agentA.token, A, 'L1', 'A Passenger')).body.data.id;
      denied((await api().get(`/admin/bookings/${aBooking}`, agentB.token)).status);
      denied((await offline(agentB.token, A, 'L2', 'Cross Sale')).status);
      expect((await api().get('/admin/bookings', agentB.token)).body.data).toHaveLength(0);
    });
  });

  describe('dashboard bus filter', () => {
    it('narrows the owner dashboard to one bus without leaking other owners', async () => {
      await f.bookAndPay(A.fx2, fx.customer, ['L1']);
      const all = await api().get('/admin/dashboard/overview', ownerA.token);
      expect(all.status).toBe(200);
      const filtered = await api().get('/admin/dashboard/overview', ownerA.token, { busId: A.bus.id });
      expect(filtered.status).toBe(200);
      const other = await api().get('/admin/dashboard/overview', ownerA.token, { busId: B.bus.id });
      expect(other.status).toBe(200);
      confined(other, B.owner.id);
      const bookingsOf = (r: { body: { data: { operations: { bookings: number } } } }) => r.body.data.operations.bookings;
      expect(bookingsOf(all)).toBe(1);
      expect(bookingsOf(filtered)).toBe(1);
      expect(bookingsOf(other)).toBe(0);
      expect(filtered.body.data.filters.busId).toBe(A.bus.id);
    });
  });
});
