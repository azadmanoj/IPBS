import { Fixture, Harness, TestUser, boot, resetAndSeed } from './helpers/harness';
import { agreementBody, makeKit, ownerBody } from './owners.helpers';

/**
 * API behaviour the Phase 2 admin console relies on: the approval queues feeding the dashboard, independent approval,
 * restricted data and the agreement audit trail. (Owner/agreement rules themselves are covered in owners / agreements specs.)
 */
describe('Admin console API contracts (Phase 2)', () => {
  let h: Harness;
  let fx: Fixture;
  let k: ReturnType<typeof makeKit>;
  let admin: TestUser;
  let approver: TestUser;

  beforeAll(async () => {
    h = await boot();
    k = makeKit(h);
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    k.engine().invalidateAll();
    ({ admin, approver } = await k.baseUsers(fx));
  });

  const pending = async (token = admin.token) => {
    const res = await k.api.get('/admin/dashboard/overview', token);
    expect(res.status).toBe(200);
    return Object.fromEntries(res.body.data.pendingApprovals.map((i: { key: string; count: number }) => [i.key, i.count])) as Record<string, number>;
  };

  describe('owner onboarding through the console flow', () => {
    it('register → documents → submit → self-approval refused → independent approval; the dashboard queue follows', async () => {
      const created = await k.api.post('/admin/owners', admin.token, ownerBody({ displayName: 'Console Travels' }));
      expect(created.status).toBe(201);
      const id = created.body.data.id as string;
      expect(created.body.data.status).toBe('DRAFT');
      for (const type of ['IDENTITY_PROOF', 'BANK_PROOF']) {
        const up = await k.uploadDoc(admin.token, id, type);
        expect(up.status).toBe(201);
        expect((await k.api.post(`/admin/owners/${id}/documents/${up.body.data.id}/verify`, admin.token, {})).status).toBe(200);
      }
      expect((await pending()).owners).toBe(0); // drafts are not "waiting"
      expect((await k.api.post(`/admin/owners/${id}/submit`, admin.token, {})).status).toBe(200);
      expect((await pending()).owners).toBe(1);

      const self = await k.api.post(`/admin/owners/${id}/approve`, admin.token, {});
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');
      expect((await pending()).owners).toBe(1);

      expect((await k.api.post(`/admin/owners/${id}/approve`, approver.token, {})).status).toBe(200);
      expect((await pending()).owners).toBe(0);
      expect((await k.api.get(`/admin/owners/${id}`, admin.token)).body.data.status).toBe('ACTIVE');
    });
  });

  describe('agreement approval and audit trail', () => {
    it('refuses self-approval, lets an independent approver approve, and records every step in the agreement audit trail', async () => {
      const owner = await k.dbOwner('CON-AGR');
      const created = await k.api.post('/admin/agreements', admin.token, agreementBody(owner.id));
      expect(created.status).toBe(201);
      const id = created.body.data.id as string;
      expect((await k.api.post(`/admin/agreements/${id}/versions/1/submit`, admin.token, {})).status).toBe(200);
      expect((await pending()).agreements).toBe(1);

      const self = await k.api.post(`/admin/agreements/${id}/versions/1/approve`, admin.token, {});
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');

      expect((await k.api.post(`/admin/agreements/${id}/versions/1/approve`, approver.token, {})).status).toBe(200);
      expect((await pending()).agreements).toBe(0);

      const trail = await k.api.get(`/admin/agreements/${id}/activity`, admin.token);
      expect(trail.status).toBe(200);
      const actions = trail.body.data.map((a: { action: string }) => a.action);
      expect(actions).toEqual(expect.arrayContaining(['AGREEMENT_CREATED', 'AGREEMENT_VERSION_SUBMITTED', 'AGREEMENT_VERSION_APPROVED']));
      expect(trail.body.data.every((a: { actorName: string | null }) => a.actorName !== undefined)).toBe(true);
      expect(trail.body.meta.total).toBeGreaterThanOrEqual(3);
    });

    it('keeps the trail owner-isolated and behind agreements.view', async () => {
      const a = await k.dbOwner('CON-A');
      const b = await k.dbOwner('CON-B');
      const created = await k.api.post('/admin/agreements', admin.token, agreementBody(a.id));
      const id = created.body.data.id as string;
      const ownerA = await k.staff('BUS_OWNER', 'con-a@test.ipbs.dev', a.id);
      const ownerB = await k.staff('BUS_OWNER', 'con-b@test.ipbs.dev', b.id);
      expect((await k.api.get(`/admin/agreements/${id}/activity`, ownerA.token)).status).toBe(200);
      expect((await k.api.get(`/admin/agreements/${id}/activity`, ownerB.token)).status).toBe(403);
      const noView = await k.customPlatformUser('NoAgreements', ['dashboard.view']);
      expect((await k.api.get(`/admin/agreements/${id}/activity`, noView.token)).status).toBe(403);
      expect((await k.api.get(`/admin/agreements/${id}/activity`, fx.customer.token)).status).toBe(403);
    });
  });

  describe('restricted owner data (what the console hides is also refused by the server)', () => {
    it('masks tax ids and bank numbers and refuses reveal / document download without the specific permission', async () => {
      const id = await k.onboard(admin, approver);
      const viewer = await k.customPlatformUser('OwnerViewer', ['owners.view', 'dashboard.view']);

      const detail = await k.api.get(`/admin/owners/${id}`, viewer.token);
      expect(detail.status).toBe(200);
      expect(detail.body.data.pan).toMatch(/^X+\d{4}$|^X+[A-Z0-9]{4}$/);
      expect(detail.body.data.bankAccounts[0].accountNumber).toMatch(/^X+\d{4}$/);
      expect(detail.body.data.internalNotes).toBeDefined(); // platform users see internal notes

      expect((await k.api.get(`/admin/owners/${id}`, viewer.token, { revealTaxIds: 'true' })).status).toBe(403);
      expect((await k.api.get(`/admin/owners/${id}/bank-accounts/${detail.body.data.bankAccounts[0].id}/reveal`, viewer.token)).status).toBe(403);
      expect((await k.api.get(`/admin/owners/${id}/documents/${detail.body.data.documents[0].id}/download`, viewer.token)).status).toBe(403);

      // The permission, not the role name, is what unlocks them.
      const kyc = await k.customPlatformUser('KycReviewer', ['owners.view', 'owners.kyc.view', 'owners.bank.view', 'owners.documents.view']);
      expect((await k.api.get(`/admin/owners/${id}`, kyc.token, { revealTaxIds: 'true' })).body.data.pan).toBe('ABCDE1234F');
      expect((await k.api.get(`/admin/owners/${id}/bank-accounts/${detail.body.data.bankAccounts[0].id}/reveal`, kyc.token)).status).toBe(200);
      expect((await k.api.get(`/admin/owners/${id}/documents/${detail.body.data.documents[0].id}/download`, kyc.token)).status).toBe(200);
    });

    it('an owner user cannot open another owner or its documents, and sees no platform-only fields', async () => {
      const mine = await k.dbOwner('CON-MINE');
      const other = await k.dbOwner('CON-OTHER');
      const user = await k.staff('BUS_OWNER', 'con-mine@test.ipbs.dev', mine.id);
      const ok = await k.api.get(`/admin/owners/${mine.id}`, user.token);
      expect(ok.status).toBe(200);
      expect(ok.body.data.internalNotes).toBeUndefined();
      expect((await k.api.get(`/admin/owners/${other.id}`, user.token)).status).toBe(403);
      expect((await k.api.get('/admin/owners', user.token)).status).toBe(403); // no owner list for owner users
    });
  });

  describe('configuration never exposes secrets', () => {
    it('no setting definition or public value looks like a credential', async () => {
      const defs = await k.api.get('/admin/config/definitions', admin.token);
      expect(defs.status).toBe(200);
      // Settings such as password_reset_ttl_minutes are durations, not credentials; a credential would be named like a secret / key / password itself.
      const secretLike = /secret|api[_-]?key|credential|private[_-]?key|(^|\.)password$/i;
      expect(defs.body.data.filter((d: { key: string }) => secretLike.test(d.key))).toEqual([]);
      const pub = await k.api.get('/platform/config');
      expect(Object.keys(pub.body.data).filter((key) => secretLike.test(key))).toEqual([]);
      expect(JSON.stringify(pub.body.data)).not.toMatch(/rzp_|sk_live|sk_test/);
    });
  });

  describe('effective configuration (used by the "which value applies" explorer)', () => {
    it('reports which scope supplies a value, and an override at a more specific scope wins', async () => {
      const owner = await k.dbOwner('CON-CFG');
      const base = await k.api.get('/admin/config/effective', admin.token, { key: 'seat_lock.payment_window_minutes', ownerId: owner.id });
      expect(base.status).toBe(200);
      expect(base.body.data.scope).toBe('GLOBAL');
      const global = base.body.data.value as number;

      await h.prisma.platformConfiguration.create({
        data: { key: 'seat_lock.payment_window_minutes', category: 'seat_lock', scopeType: 'OWNER', scopeId: owner.id, value: global + 5, currentVersion: 1, isActive: true, effectiveFrom: new Date(Date.now() - 1000), versions: { create: { version: 1, value: global + 5, status: 'APPROVED', reason: 'test', effectiveFrom: new Date(Date.now() - 1000) } } },
      });
      k.engine().invalidateAll();
      const over = await k.api.get('/admin/config/effective', admin.token, { key: 'seat_lock.payment_window_minutes', ownerId: owner.id });
      expect(over.body.data).toMatchObject({ scope: 'OWNER', scopeId: owner.id, value: global + 5 });
      expect((await k.api.get('/admin/config/effective', admin.token, { key: 'seat_lock.payment_window_minutes' })).body.data.scope).toBe('GLOBAL');
    });
  });
});
