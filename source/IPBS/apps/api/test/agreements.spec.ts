import { AgreementsService } from '../src/owners/agreements.service';
import { Fixture, Harness, boot, resetAndSeed, TestUser } from './helpers/harness';
import { agreementBody, daysFromNow, makeKit, pdf, termsBody } from './owners.helpers';

const component = (o: Record<string, unknown> = {}) => ({
  label: 'Booking commission', type: 'PERCENTAGE_COMMISSION', basis: 'TICKET_FARE', rate: 10, frequency: 'PER_BOOKING', refundTreatment: 'REVERSE_PROPORTIONAL', ...o,
});

describe('Commercial agreement API', () => {
  let h: Harness;
  let fx: Fixture;
  let k: ReturnType<typeof makeKit>;
  let admin: TestUser;
  let approver: TestUser;
  let owner: { id: string };

  beforeAll(async () => {
    h = await boot();
    k = makeKit(h);
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    k.engine().invalidateAll();
    ({ admin, approver } = await k.baseUsers(fx));
    owner = await k.dbOwner('AGR-OWN');
  });

  const create = (o: Record<string, unknown> = {}, token = admin.token, ownerId = owner.id) => k.api.post('/admin/agreements', token, agreementBody(ownerId, o));
  const post = (path: string, token: string, body: object = {}) => k.api.post(path, token, body);
  const patch = (path: string, token: string, body: object) => k.api.call('patch', path, { token, body });
  const getAgreement = (id: string, token = admin.token) => k.api.get(`/admin/agreements/${id}`, token);
  const submit = (id: string, v = 1, token = admin.token) => post(`/admin/agreements/${id}/versions/${v}/submit`, token);
  const approve = (id: string, v = 1, token = approver.token) => post(`/admin/agreements/${id}/versions/${v}/approve`, token);

  /** Creates, submits and approves an agreement through the API. */
  const activeAgreement = async (o: Record<string, unknown> = {}, ownerId = owner.id) => {
    const created = await create(o, admin.token, ownerId);
    if (created.status !== 201) throw new Error(`create failed: ${JSON.stringify(created.body)}`);
    const id = created.body.data.id as string;
    expect((await submit(id)).status).toBe(200);
    const ok = await approve(id);
    if (ok.status !== 200) throw new Error(`approve failed: ${JSON.stringify(ok.body)}`);
    return id;
  };

  // ───────────────────────── Creation ─────────────────────────

  describe('creation', () => {
    it('creates a DRAFT agreement with version 1, currency from configuration and a derived type', async () => {
      const res = await create({ description: 'Standard 12.5% commission' });
      expect(res.status).toBe(201);
      const a = res.body.data;
      expect(a).toMatchObject({ ownerId: owner.id, name: 'Standard agreement', description: 'Standard 12.5% commission', status: 'DRAFT', agreementType: 'PERCENTAGE_COMMISSION', currentVersion: 0, scope: { type: 'OWNER', routeId: null, busId: null, tripId: null } });
      expect(a.versions).toHaveLength(1);
      expect(a.versions[0]).toMatchObject({ version: 1, status: 'DRAFT', currency: 'INR', changeReason: 'Negotiated terms', createdByUserId: admin.id });
      expect(a.versions[0].settlementTerms).toEqual({ frequency: 'WEEKLY', holdDays: 2, minimumPayout: 0, paymentTermsDays: 7, deductExpenses: false });
      expect(a.versions[0].components[0]).toMatchObject({ type: 'PERCENTAGE_COMMISSION', basis: 'TICKET_FARE', rate: 12.5, amount: null, refundTreatment: 'REVERSE_PROPORTIONAL' });
    });

    it('takes the currency from configuration, never from code', async () => {
      await k.setCfg('financial.currency', 'USD');
      expect((await create()).body.data.versions[0].currency).toBe('USD');
    });

    it('supports hybrid agreements: commission + subscription + registration fee with tax codes', async () => {
      const res = await create({
        components: [
          component({ rate: 8 }),
          { label: 'Platform subscription', type: 'MONTHLY_SUBSCRIPTION', basis: 'FIXED', amount: 2500, frequency: 'MONTHLY', refundTreatment: 'RETAIN', taxCodes: ['GST'] },
          { label: 'Onboarding fee', type: 'REGISTRATION_FEE', basis: 'FIXED', amount: 10000, frequency: 'ONE_TIME', refundTreatment: 'RETAIN', taxCodes: ['GST', 'GST'] },
          { label: 'Per-ticket service charge', type: 'FIXED_PER_TICKET', basis: 'FIXED', amount: 15, minAmount: 15, maxAmount: 60, frequency: 'PER_TICKET', refundTreatment: 'REVERSE_FULL' },
        ],
      });
      expect(res.status).toBe(201);
      expect(res.body.data.agreementType).toBe('HYBRID');
      const comps = res.body.data.versions[0].components;
      expect(comps.map((c: any) => c.type)).toEqual(['PERCENTAGE_COMMISSION', 'MONTHLY_SUBSCRIPTION', 'REGISTRATION_FEE', 'FIXED_PER_TICKET']);
      expect(comps[2].taxCodes).toEqual(['GST']); // de-duplicated
      expect(comps[3]).toMatchObject({ minAmount: 15, maxAmount: 60 });
    });

    it('supports revenue share, profit share and custom components when fully specified', async () => {
      const res = await create({
        components: [
          { label: 'Revenue share', type: 'REVENUE_SHARE', basis: 'NET_REVENUE', rate: 5, frequency: 'PER_BOOKING', refundTreatment: 'REVERSE_PROPORTIONAL' },
          { label: 'Profit share', type: 'PROFIT_SHARE', basis: 'PROFIT', rate: 20, frequency: 'QUARTERLY', refundTreatment: 'RETAIN' },
          { label: 'Festival surcharge', type: 'CUSTOM', basis: 'BOOKING_TOTAL', rate: 1, frequency: 'PER_BOOKING', refundTreatment: 'REVERSE_FULL', description: 'Extra 1% during festival weeks' },
        ],
      });
      expect(res.status).toBe(201);
    });

    it('never guesses: the basis, rate, refund treatment, frequency, settlement terms and scope are all mandatory', async () => {
      const missing: Array<[string, Record<string, unknown>]> = [
        ['basis', { components: [{ ...component(), basis: undefined }] }],
        ['rate', { components: [{ ...component(), rate: undefined }] }],
        ['refundTreatment', { components: [{ ...component(), refundTreatment: undefined }] }],
        ['frequency', { components: [{ ...component(), frequency: undefined }] }],
        ['settlementTerms', { settlementTerms: undefined }],
        ['settlement frequency', { settlementTerms: { holdDays: 1, minimumPayout: 0, paymentTermsDays: 7 } }],
        ['scopeType', { scopeType: undefined }],
        ['effectiveFrom', { effectiveFrom: undefined }],
        ['reason', { reason: undefined }],
        ['components', { components: [] }],
      ];
      for (const [label, o] of missing) {
        const res = await create(o);
        expect([label, res.status]).toEqual([label, 400]);
      }
      expect(await h.prisma.ownerAgreement.count({ where: { ownerId: owner.id } })).toBe(0);
    });

    it('rejects combinations that cannot be calculated, explaining each problem', async () => {
      const bad: Array<[string, unknown[], RegExp]> = [
        ['percentage on FIXED basis', [component({ basis: 'FIXED' })], /basis FIXED is not valid for PERCENTAGE_COMMISSION/],
        ['percentage with an amount', [component({ amount: 5 })], /needs a rate \(percentage\) and no fixed amount/],
        ['fixed without amount', [{ label: 'Fee', type: 'FIXED_PER_BOOKING', basis: 'FIXED', frequency: 'PER_BOOKING', refundTreatment: 'RETAIN' }], /needs a fixed amount/],
        ['fixed on a monetary basis', [{ label: 'Fee', type: 'FIXED_PER_BOOKING', basis: 'TICKET_FARE', amount: 5, frequency: 'PER_BOOKING', refundTreatment: 'RETAIN' }], /basis TICKET_FARE is not valid for FIXED_PER_BOOKING/],
        ['subscription per booking', [{ label: 'Sub', type: 'MONTHLY_SUBSCRIPTION', basis: 'FIXED', amount: 100, frequency: 'PER_BOOKING', refundTreatment: 'RETAIN' }], /frequency PER_BOOKING is not valid for MONTHLY_SUBSCRIPTION/],
        ['registration fee recurring', [{ label: 'Reg', type: 'REGISTRATION_FEE', basis: 'FIXED', amount: 100, frequency: 'MONTHLY', refundTreatment: 'RETAIN' }], /frequency MONTHLY is not valid for REGISTRATION_FEE/],
        ['profit share on fares', [{ label: 'Profit', type: 'PROFIT_SHARE', basis: 'TICKET_FARE', rate: 10, frequency: 'MONTHLY', refundTreatment: 'RETAIN' }], /basis TICKET_FARE is not valid for PROFIT_SHARE/],
        ['custom without description', [{ label: 'Custom term', type: 'CUSTOM', basis: 'FIXED', amount: 10, frequency: 'ONE_TIME', refundTreatment: 'RETAIN' }], /must be described/],
        ['custom with rate and amount', [{ label: 'Custom term', type: 'CUSTOM', basis: 'TICKET_FARE', rate: 2, amount: 10, frequency: 'PER_BOOKING', refundTreatment: 'RETAIN', description: 'x' }], /exactly one of rate or amount/],
        ['min above max', [component({ minAmount: 50, maxAmount: 10 })], /minAmount cannot exceed maxAmount/],
        ['unknown tax code', [component({ taxCodes: ['VAT'] })], /unknown tax code\(s\) VAT; configured codes: GST/],
        ['duplicate labels', [component(), component({ rate: 2 })], /labels must be unique/],
        ['percentages above 100', [component({ rate: 70 }), component({ label: 'Second', rate: 40 })], /add up to 110% \(more than 100%\)/],
      ];
      for (const [label, components, pattern] of bad) {
        const res = await create({ components });
        expect([label, res.status, res.body.error?.code]).toEqual([label, 400, 'INVALID_AGREEMENT_TERMS']);
        expect(res.body.error.message).toMatch(pattern);
      }
      expect((await create({ components: [component({ rate: 101 })] })).status).toBe(400);
      expect((await create({ components: [component({ rate: -1 })] })).status).toBe(400);
      expect((await create({ components: [component({ rate: 1.23456 })] })).status).toBe(400); // > 4 decimals
      expect((await create({ components: [{ label: 'Flat fee', type: 'FIXED_PER_BOOKING', basis: 'FIXED', amount: 1.234, frequency: 'PER_BOOKING', refundTreatment: 'RETAIN' }] })).status).toBe(400);
      expect((await create({ effectiveTo: new Date(Date.now() - 86_400_000).toISOString() })).body.error.code).toBe('INVALID_AGREEMENT_TERMS');
    });

    it('validates scopes: explicit, consistent, and the target must belong to the owner', async () => {
      const otherOwner = await k.dbOwner('OTHER');
      const otherBus = await h.prisma.bus.create({ data: { approvalStatus: 'APPROVED', ownerId: otherOwner.id, registrationNumber: 'MP09OTH01', name: 'Other', busType: 'SLEEPER', isAc: true, seatLayoutId: fx.layout.id } });
      const myBus = await h.prisma.bus.create({ data: { approvalStatus: 'APPROVED', ownerId: owner.id, registrationNumber: 'MP09MY001', name: 'Mine', busType: 'SLEEPER', isAc: true, seatLayoutId: fx.layout.id } });

      expect((await create({ scopeType: 'ROUTE' })).body.error.code).toBe('INVALID_SCOPE');
      expect((await create({ scopeType: 'OWNER', routeId: fx.route.id })).body.error.code).toBe('INVALID_SCOPE');
      expect((await create({ scopeType: 'BUS', routeId: fx.route.id })).body.error.code).toBe('INVALID_SCOPE');
      expect((await create({ scopeType: 'BUS', busId: otherBus.id })).body.error.code).toBe('INVALID_SCOPE'); // another owner's bus
      expect((await create({ scopeType: 'TRIP', tripId: fx.trip.id })).body.error.code).toBe('INVALID_SCOPE'); // platform owner's trip
      expect((await create({ scopeType: 'ROUTE', routeId: '00000000-0000-4000-8000-000000000000' })).body.error.code).toBe('INVALID_SCOPE');

      expect((await create({ scopeType: 'ROUTE', routeId: fx.route.id })).body.data.scope).toEqual({ type: 'ROUTE', routeId: fx.route.id, busId: null, tripId: null });
      expect((await create({ scopeType: 'BUS', busId: myBus.id })).body.data.scope.busId).toBe(myBus.id);
    });

    it('does not invent a default commission anywhere', async () => {
      const keys = (await h.prisma.platformConfiguration.findMany({ select: { key: true } })).map((r) => r.key);
      expect(keys.filter((x) => /commission|suggested|default_fee/.test(x))).toEqual(['commission.require_owner_acceptance']);
      await create({ components: [{ ...component(), rate: undefined }] });
      expect(await h.prisma.agreementComponent.count({ where: { version: { agreement: { ownerId: owner.id } } } })).toBe(0);
    });

    it('is refused for owners that cannot trade and for unknown owners', async () => {
      const inactive = await h.prisma.busOwner.create({ data: { code: 'INACT', legalName: 'I', displayName: 'I', status: 'INACTIVE' } });
      const res = await create({}, admin.token, inactive.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('OWNER_NOT_ELIGIBLE');
      expect((await create({}, admin.token, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    });

    it('requires agreements.create, and an owner user can never create for another owner', async () => {
      const user = await k.staff('BUS_OWNER', 'o@owner.test', owner.id);
      expect((await create({}, user.token)).status).toBe(403); // BUS_OWNER does not hold agreements.create
      const viewer = await k.customPlatformUser('AgrViewer', ['agreements.view']);
      expect((await create({}, viewer.token)).status).toBe(403);
      expect((await create({}, fx.customer.token)).status).toBe(403);

      const role = await h.prisma.role.findUniqueOrThrow({ where: { name: 'BUS_OWNER' } });
      await h.prisma.rolePermission.create({ data: { roleId: role.id, permissionId: (await h.prisma.permission.findUniqueOrThrow({ where: { code: 'agreements.create' } })).id } });
      const other = await k.dbOwner('OTHER-2');
      expect((await create({}, user.token, other.id)).status).toBe(403);
      expect((await create({}, user.token)).status).toBe(201); // own owner is fine (it still needs independent approval)
    });
  });

  // ───────────────────────── Workflow & approval ─────────────────────────

  describe('submission and approval', () => {
    it('submits, then an independent Super Admin approves: version and agreement become ACTIVE', async () => {
      const id = (await create()).body.data.id;
      const sub = await submit(id);
      expect(sub.body.data).toMatchObject({ status: 'PENDING_APPROVAL', submittedByUserId: admin.id });
      expect((await getAgreement(id)).body.data.status).toBe('PENDING_APPROVAL');
      expect((await submit(id)).body.error.code).toBe('INVALID_STATE_TRANSITION'); // not twice

      const ok = await approve(id);
      expect(ok.status).toBe(200);
      expect(ok.body.data).toMatchObject({ status: 'ACTIVE', approvedByUserId: approver.id });
      const a = (await getAgreement(id)).body.data;
      expect(a).toMatchObject({ status: 'ACTIVE', currentVersion: 1 });
      expect((await approve(id)).status).toBe(409);
    });

    it('prevents self-approval (author or submitter) unless explicitly allowed by configuration', async () => {
      const id = (await create()).body.data.id;
      await submit(id);
      const self = await approve(id, 1, admin.token);
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');
      expect((await getAgreement(id)).body.data.status).toBe('PENDING_APPROVAL');

      // Author A, submitter B: B must not approve (B submitted) and A must not approve (A authored).
      const third = await k.staff('SUPER_ADMIN', 'third@test.ipbs.dev');
      const id2 = (await create()).body.data.id; // authored by admin
      await submit(id2, 1, approver.token); // submitted by approver
      expect((await approve(id2, 1, admin.token)).status).toBe(403);
      expect((await approve(id2, 1, approver.token)).status).toBe(403);
      expect((await approve(id2, 1, third.token)).status).toBe(200);

      const id3 = (await create({ name: 'Third', scopeType: 'ROUTE', routeId: fx.route.id })).body.data.id;
      await submit(id3);
      await k.setCfg('security.allow_self_approval', true);
      expect((await approve(id3, 1, admin.token)).status).toBe(200);
    });

    it('only platform users with agreements.approve can approve or reject; owners never can', async () => {
      const id = (await create()).body.data.id;
      await submit(id);
      const user = await k.staff('BUS_OWNER', 'o@owner.test', owner.id);
      const creatorOnly = await k.customPlatformUser('CreatorOnly', ['agreements.view', 'agreements.create']);
      for (const t of [user.token, creatorOnly.token, fx.customer.token]) {
        expect((await approve(id, 1, t)).status).toBe(403);
        expect((await post(`/admin/agreements/${id}/versions/1/reject`, t, { reason: 'no way' })).status).toBe(403);
      }
      // Even an owner user who was (mis)granted the permission is refused by the service.
      const role = await h.prisma.role.findUniqueOrThrow({ where: { name: 'BUS_OWNER' } });
      await h.prisma.rolePermission.create({ data: { roleId: role.id, permissionId: (await h.prisma.permission.findUniqueOrThrow({ where: { code: 'agreements.approve' } })).id } });
      expect((await approve(id, 1, user.token)).status).toBe(403);
      expect((await getAgreement(id)).body.data.status).toBe('PENDING_APPROVAL');
    });

    it('the owner cannot approve the agreement that was drafted for them', async () => {
      const role = await h.prisma.role.findUniqueOrThrow({ where: { name: 'BUS_OWNER' } });
      for (const code of ['agreements.create', 'agreements.approve']) {
        await h.prisma.rolePermission.create({ data: { roleId: role.id, permissionId: (await h.prisma.permission.findUniqueOrThrow({ where: { code } })).id } });
      }
      const user = await k.staff('BUS_OWNER', 'o@owner.test', owner.id);
      const id = (await create({}, user.token)).body.data.id;
      expect((await submit(id, 1, user.token)).status).toBe(200);
      expect((await approve(id, 1, user.token)).body.error.code).toBe('PLATFORM_ONLY');
      expect((await approve(id)).status).toBe(200);
    });

    it('requires the owner to be ACTIVE and honours the owner-acceptance setting', async () => {
      const draftOwner = await k.dbOwner('DRAFTY', 'DRAFT');
      const id0 = (await create({}, admin.token, draftOwner.id)).body.data.id;
      await submit(id0);
      expect((await approve(id0)).body.error.code).toBe('OWNER_NOT_ACTIVE');

      await k.setCfg('commission.require_owner_acceptance', true);
      const id = (await create()).body.data.id;
      await submit(id);
      expect((await approve(id)).body.error.code).toBe('ACCEPTANCE_REQUIRED');

      const user = await k.staff('BUS_OWNER', 'o@owner.test', owner.id);
      const foreign = await k.staff('BUS_OWNER', 'f@owner.test', (await k.dbOwner('FOREIGN')).id);
      expect((await post(`/admin/agreements/${id}/versions/1/accept`, foreign.token)).status).toBe(403);
      const accepted = await post(`/admin/agreements/${id}/versions/1/accept`, user.token);
      expect(accepted.body.data).toMatchObject({ acceptedByUserId: user.id });
      expect(accepted.body.data.acceptedAt).toBeTruthy();
      expect((await post(`/admin/agreements/${id}/versions/1/accept`, user.token)).body.error.code).toBe('ALREADY_ACCEPTED');
      expect((await approve(id)).status).toBe(200);
    });

    it('rejection needs a reason; the draft can be corrected and resubmitted', async () => {
      const id = (await create()).body.data.id;
      await submit(id);
      expect((await post(`/admin/agreements/${id}/versions/1/reject`, approver.token, {})).status).toBe(400);
      const rej = await post(`/admin/agreements/${id}/versions/1/reject`, approver.token, { reason: 'Rate above policy' });
      expect(rej.body.data).toMatchObject({ status: 'REJECTED', rejectedByUserId: approver.id, rejectionReason: 'Rate above policy' });
      expect((await getAgreement(id)).body.data.status).toBe('REJECTED');
      expect((await approve(id)).status).toBe(409);

      const fixed = await patch(`/admin/agreements/${id}/versions/1`, admin.token, { components: [component({ rate: 9 })], reason: 'Lowered as requested' });
      expect(fixed.body.data).toMatchObject({ status: 'DRAFT', rejectionReason: null });
      expect(fixed.body.data.components[0].rate).toBe(9);
      expect((await getAgreement(id)).body.data.status).toBe('DRAFT');
      await submit(id);
      expect((await approve(id)).status).toBe(200);
    });

    it('does not allow backdating unless the platform explicitly switches it on', async () => {
      const id = (await create({ effectiveFrom: daysFromNow(-3) })).body.data.id;
      const res = await submit(id);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('BACKDATING_NOT_ALLOWED');
      await k.setCfg('agreements.allow_backdating', true);
      expect((await submit(id)).status).toBe(200);
    });
  });

  // ───────────────────────── Versioning ─────────────────────────

  describe('versioning keeps history intact', () => {
    it('approved versions are immutable; changes are a new version that closes the old one at its start date', async () => {
      const id = await activeAgreement();
      const locked = await patch(`/admin/agreements/${id}/versions/1`, admin.token, { components: [component({ rate: 99 })] });
      expect(locked.status).toBe(409);
      expect(locked.body.error.code).toBe('VERSION_LOCKED');

      const start = daysFromNow(30);
      const v2 = await post(`/admin/agreements/${id}/versions`, admin.token, termsBody({ effectiveFrom: start, components: [component({ rate: 15 })], reason: 'Renegotiated' }));
      expect(v2.status).toBe(201);
      expect(v2.body.data).toMatchObject({ version: 2, status: 'DRAFT' });
      expect((await post(`/admin/agreements/${id}/versions`, admin.token, termsBody({ effectiveFrom: daysFromNow(60) }))).body.error.code).toBe('OPEN_VERSION_EXISTS');

      await submit(id, 2);
      expect((await approve(id, 2, admin.token)).status).toBe(403); // changes to an active agreement need an independent approver
      expect((await approve(id, 2)).status).toBe(200);

      const a = (await getAgreement(id)).body.data;
      expect(a.currentVersion).toBe(2);
      const [newest, oldest] = a.versions;
      expect(newest).toMatchObject({ version: 2, status: 'ACTIVE', effectiveTo: null });
      expect(oldest.version).toBe(1);
      expect(oldest.status).toBe('ACTIVE');
      expect(new Date(oldest.effectiveTo).getTime()).toBe(new Date(newest.effectiveFrom).getTime()); // closed, not rewritten
      expect(oldest.components[0].rate).toBe(12.5); // historical terms untouched
      expect(newest.components[0].rate).toBe(15);
    });

    it('a new version must start after every earlier approved version', async () => {
      const id = await activeAgreement({ effectiveFrom: daysFromNow(10) });
      await post(`/admin/agreements/${id}/versions`, admin.token, termsBody({ effectiveFrom: daysFromNow(5) }));
      await submit(id, 2);
      const res = await approve(id, 2);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('VERSION_ORDER');
    });

    it('only ACTIVE/EXPIRED agreements get new versions; drafts are edited instead', async () => {
      const id = (await create()).body.data.id;
      const res = await post(`/admin/agreements/${id}/versions`, admin.token, termsBody());
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INVALID_STATE_TRANSITION');
      expect((await patch(`/admin/agreements/${id}/versions/9`, admin.token, { notes: 'x' })).status).toBe(404);
    });

    it('draft edits re-validate the whole version and are audited with before/after', async () => {
      const id = (await create()).body.data.id;
      const bad = await patch(`/admin/agreements/${id}/versions/1`, admin.token, { components: [component({ basis: 'FIXED' })] });
      expect(bad.body.error.code).toBe('INVALID_AGREEMENT_TERMS');
      const ok = await patch(`/admin/agreements/${id}/versions/1`, admin.token, { settlementTerms: { frequency: 'MONTHLY', holdDays: 5, minimumPayout: 500, paymentTermsDays: 15, deductExpenses: true }, notes: 'Monthly settlement agreed', reason: 'Settlement change' });
      expect(ok.body.data.settlementTerms).toMatchObject({ frequency: 'MONTHLY', minimumPayout: 500, deductExpenses: true });
      expect(ok.body.data.components[0].rate).toBe(12.5); // untouched parts are kept
      const log = (await k.audits({ entityType: 'AgreementVersion', action: 'AGREEMENT_VERSION_UPDATED' }))[0];
      expect(log).toMatchObject({ actorUserId: admin.id, reason: 'Settlement change' });
      expect((log.before as any).settlementTerms.frequency).toBe('WEEKLY');
      expect((log.after as any).settlementTerms.frequency).toBe('MONTHLY');
    });
  });

  // ───────────────────────── Conflicts ─────────────────────────

  describe('conflicting agreements', () => {
    it('refuses a second approved agreement for the same owner and scope in an overlapping period', async () => {
      const first = await activeAgreement({ name: 'First' });
      const second = (await create({ name: 'Second' })).body.data.id;
      await submit(second);
      const res = await approve(second);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('AGREEMENT_CONFLICT');
      expect(res.body.error.details.conflicts).toEqual([expect.objectContaining({ agreementId: first, name: 'First', version: 1 })]);
      expect((await getAgreement(second)).body.data.status).toBe('PENDING_APPROVAL');
    });

    it('allows consecutive periods, and different scopes (a route or bus deal on top of the owner-wide one)', async () => {
      await activeAgreement({ name: 'Year one', effectiveTo: daysFromNow(100) });
      const next = await activeAgreement({ name: 'Year two', effectiveFrom: daysFromNow(100) });
      expect((await getAgreement(next)).body.data.status).toBe('ACTIVE');

      const route = await activeAgreement({ name: 'Pune route deal', scopeType: 'ROUTE', routeId: fx.route.id });
      expect((await getAgreement(route)).body.data.scope.type).toBe('ROUTE');
      // The same route again conflicts, a different route does not.
      const dup = (await create({ name: 'Pune route again', scopeType: 'ROUTE', routeId: fx.route.id })).body.data.id;
      await submit(dup);
      expect((await approve(dup)).body.error.code).toBe('AGREEMENT_CONFLICT');
      const bus = await h.prisma.bus.create({ data: { approvalStatus: 'APPROVED', ownerId: owner.id, registrationNumber: 'MP09AAA01', name: 'B1', busType: 'SLEEPER', isAc: true, seatLayoutId: fx.layout.id } });
      expect((await getAgreement(await activeAgreement({ name: 'Bus deal', scopeType: 'BUS', busId: bus.id }))).body.data.status).toBe('ACTIVE');
    });

    it('agreements of different owners never conflict', async () => {
      await activeAgreement();
      const other = await k.dbOwner('OTHER-3');
      const id = await activeAgreement({ name: 'Other owner deal', components: [component({ rate: 20 })] }, other.id);
      expect((await getAgreement(id)).body.data.versions[0].components[0].rate).toBe(20);
    });

    it('two concurrent approvals for the same scope produce exactly one active agreement', async () => {
      const a = (await create({ name: 'Agreement A' })).body.data.id;
      const b = (await create({ name: 'Agreement B' })).body.data.id;
      await submit(a);
      await submit(b);
      const second = await k.staff('SUPER_ADMIN', 'second@test.ipbs.dev');
      const results = await Promise.all([approve(a, 1, approver.token), approve(b, 1, second.token)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await h.prisma.agreementVersion.count({ where: { status: 'ACTIVE', agreement: { ownerId: owner.id } } })).toBe(1);
    });

    it('the database refuses inconsistent scopes, rate ranges and windows even if the API is bypassed', async () => {
      const a = await h.prisma.ownerAgreement.create({ data: { ownerId: owner.id, title: 'DB check' } });
      await expect(h.prisma.$executeRawUnsafe(`UPDATE "OwnerAgreement" SET "scopeType" = 'ROUTE' WHERE id = '${a.id}'`)).rejects.toThrow();
      const v = await h.prisma.agreementVersion.create({ data: { agreementId: a.id, version: 1, effectiveFrom: new Date(), currency: 'INR', changeReason: 'x', settlementTerms: {} } });
      await expect(h.prisma.$executeRawUnsafe(`UPDATE "AgreementVersion" SET "effectiveTo" = "effectiveFrom" WHERE id = '${v.id}'`)).rejects.toThrow();
      await expect(h.prisma.agreementComponent.create({ data: { versionId: v.id, label: 'x', type: 'PERCENTAGE_COMMISSION', basis: 'TICKET_FARE', rate: 150, frequency: 'PER_BOOKING' } })).rejects.toThrow();
      await expect(h.prisma.agreementComponent.create({ data: { versionId: v.id, label: 'y', type: 'FIXED_PER_BOOKING', basis: 'FIXED', amount: 10, minAmount: 20, maxAmount: 5, frequency: 'PER_BOOKING' } })).rejects.toThrow();
    });
  });

  // ───────────────────────── Termination and expiry ─────────────────────────

  describe('termination and expiry', () => {
    it('terminates with a mandatory reason, keeps history, and stops the agreement applying', async () => {
      const id = await activeAgreement();
      const noPerm = await k.customPlatformUser('NoTerminate', ['agreements.view', 'agreements.create', 'agreements.approve']);
      const user = await k.staff('BUS_OWNER', 'o@owner.test', owner.id);
      for (const t of [noPerm.token, user.token, fx.customer.token]) expect((await post(`/admin/agreements/${id}/terminate`, t, { reason: 'because' })).status).toBe(403);
      expect((await post(`/admin/agreements/${id}/terminate`, admin.token, {})).status).toBe(400);

      const res = await post(`/admin/agreements/${id}/terminate`, admin.token, { reason: 'Owner left the platform' });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ status: 'TERMINATED', terminationReason: 'Owner left the platform', terminatedByUserId: admin.id });
      expect(res.body.data.versions[0].components[0].rate).toBe(12.5);
      expect((await k.api.get('/admin/agreements/resolve', admin.token, { ownerId: owner.id, at: daysFromNow(1) })).body.error.code).toBe('NO_ACTIVE_AGREEMENT');
      expect((await post(`/admin/agreements/${id}/terminate`, admin.token, { reason: 'again' })).body.error.code).toBe('INVALID_STATE_TRANSITION');
      expect((await post(`/admin/agreements/${id}/versions`, admin.token, termsBody())).status).toBe(409);
      const log = (await k.audits({ action: 'AGREEMENT_TERMINATED' }))[0];
      expect(log).toMatchObject({ actorUserId: admin.id, reason: 'Owner left the platform', ownerId: owner.id });
    });

    it('a future-dated termination ends the agreement then, not now', async () => {
      const id = await activeAgreement();
      const when = daysFromNow(10);
      await post(`/admin/agreements/${id}/terminate`, admin.token, { reason: 'Scheduled exit', effectiveTo: when });
      expect((await k.api.get('/admin/agreements/resolve', admin.token, { ownerId: owner.id, at: daysFromNow(5) })).status).toBe(200);
      expect((await k.api.get('/admin/agreements/resolve', admin.token, { ownerId: owner.id, at: daysFromNow(11) })).status).toBe(409);
      expect((await post(`/admin/agreements/${await activeAgreement({ name: 'Route deal', scopeType: 'ROUTE', routeId: fx.route.id })}/terminate`, admin.token, { reason: 'past', effectiveTo: daysFromNow(-5) })).status).toBe(400);
    });

    it('the sweeper expires versions and agreements whose end date has passed', async () => {
      const id = await activeAgreement({ effectiveTo: daysFromNow(2) });
      const svc = h.app.get(AgreementsService);
      expect(await svc.sweepExpired(new Date())).toEqual({ versionsExpired: 0, agreementsExpired: 0 });
      expect(await svc.sweepExpired(new Date(Date.now() + 3 * 86_400_000))).toEqual({ versionsExpired: 1, agreementsExpired: 1 });
      const a = (await getAgreement(id)).body.data;
      expect(a.status).toBe('EXPIRED');
      expect(a.versions[0].status).toBe('EXPIRED');
      expect((await k.audits({ action: 'AGREEMENT_EXPIRED' }))[0]).toMatchObject({ actorUserId: null, ownerId: owner.id });
      // An expired agreement can be renewed with a new version.
      expect((await post(`/admin/agreements/${id}/versions`, admin.token, termsBody({ effectiveFrom: daysFromNow(5) }))).status).toBe(201);
    });
  });

  // ───────────────────────── Reading, isolation, documents ─────────────────────────

  describe('listing, owner isolation and documents', () => {
    it('lists with pagination and filters and exposes the reference data', async () => {
      const a = await activeAgreement({ name: 'Alpha deal' });
      await create({ name: 'Beta route deal', scopeType: 'ROUTE', routeId: fx.route.id });
      const all = await k.api.get('/admin/agreements', admin.token, { ownerId: owner.id, pageSize: 1 });
      expect(all.body.meta).toMatchObject({ total: 2, pageSize: 1 });
      expect((await k.api.get('/admin/agreements', admin.token, { ownerId: owner.id, status: 'ACTIVE' })).body.data.map((x: any) => x.id)).toEqual([a]);
      expect((await k.api.get('/admin/agreements', admin.token, { ownerId: owner.id, scopeType: 'ROUTE' })).body.meta.total).toBe(1);
      expect((await k.api.get('/admin/agreements', admin.token, { q: 'alpha' })).body.data[0]).toMatchObject({ name: 'Alpha deal', agreementType: 'PERCENTAGE_COMMISSION', activeVersion: expect.objectContaining({ version: 1 }) });
      expect((await k.api.get('/admin/agreements', admin.token, { ownerId: owner.id, effectiveOn: daysFromNow(1) })).body.meta.total).toBe(1);
      expect((await k.api.get('/admin/agreements', admin.token, { ownerId: owner.id })).body.meta.total).toBe(2);

      const meta = (await k.api.get('/admin/agreements/meta', admin.token)).body.data;
      expect(meta.calculationBases.map((b: any) => b.basis).sort()).toEqual(['BOOKING_TOTAL', 'FIXED', 'NET_OF_DISCOUNT', 'NET_REVENUE', 'PROFIT', 'TICKET_FARE']);
      expect(meta.calculationBases.every((b: any) => b.description.length > 20)).toBe(true);
      expect(meta.resolutionRule).toMatch(/TRIP > BUS > ROUTE > OWNER/);
    });

    it('an owner user sees only their own agreements and cannot reach anyone else’s', async () => {
      const mine = await activeAgreement({ name: 'Mine' });
      const other = await k.dbOwner('OTHER-4');
      const theirs = await activeAgreement({ name: 'Theirs' }, other.id);
      const user = await k.staff('BUS_OWNER', 'o@owner.test', owner.id);
      expect((await k.api.get('/admin/agreements', user.token)).body.data.map((a: any) => a.id)).toEqual([mine]);
      expect((await k.api.get('/admin/agreements', user.token, { ownerId: other.id })).status).toBe(403);
      expect((await getAgreement(mine, user.token)).status).toBe(200);
      for (const path of [`/admin/agreements/${theirs}`, `/admin/agreements/${theirs}/documents`]) expect((await k.api.get(path, user.token)).status).toBe(403);
      expect((await post(`/admin/agreements/${theirs}/versions/1/accept`, user.token)).status).toBe(403);
      expect((await k.api.get('/admin/agreements/resolve', user.token, { ownerId: other.id })).status).toBe(403);
    });

    it('supporting documents: validated upload, isolated authenticated download, audited', async () => {
      const id = (await create()).body.data.id;
      const upload = (token: string, agreementId: string, type = 'SIGNED_AGREEMENT', file = pdf()) =>
        k.api.call('post', `/admin/agreements/${agreementId}/documents`, { token }).field('type', type).attach('file', file, { filename: 'signed.pdf', contentType: 'application/pdf' });
      const up = await upload(admin.token, id);
      expect(up.status).toBe(201);
      expect(up.body.data).toMatchObject({ type: 'SIGNED_AGREEMENT', fileName: 'signed.pdf', mimeType: 'application/pdf' });
      expect(JSON.stringify(up.body)).not.toContain('agreement-documents');
      expect((await upload(admin.token, id, 'MEME')).status).toBe(400);
      await k.setCfg('platform.upload_max_mb', 0.1);
      expect((await upload(admin.token, id, 'ANNEXURE', pdf(150_000))).status).toBe(413);
      expect((await upload(admin.token, id, 'ANNEXURE', Buffer.from('not a pdf'))).status).toBe(400);

      const dl = await k.api.binary(`/admin/agreements/${id}/documents/${up.body.data.id}/download`, admin.token);
      expect(dl.status).toBe(200);
      expect(dl.headers['x-content-type-options']).toBe('nosniff');
      expect((await k.audits({ action: 'AGREEMENT_DOCUMENT_DOWNLOADED' }))).toHaveLength(1);
      const mine = await k.staff('BUS_OWNER', 'o@owner.test', owner.id);
      const foreign = await k.staff('BUS_OWNER', 'f@owner.test', (await k.dbOwner('FOREIGN-2')).id);
      expect((await k.api.binary(`/admin/agreements/${id}/documents/${up.body.data.id}/download`, mine.token)).status).toBe(200);
      expect((await k.api.get(`/admin/agreements/${id}/documents/${up.body.data.id}/download`, foreign.token)).status).toBe(403);
      expect((await upload(mine.token, id)).status).toBe(403); // owners cannot attach documents (agreements.create not granted)
    });
  });

  // ───────────────────────── Audit ─────────────────────────

  describe('audit trail', () => {
    it('records who did what, when and why for every important step', async () => {
      const id = (await create({ reason: 'Initial negotiation' })).body.data.id;
      await submit(id);
      await post(`/admin/agreements/${id}/versions/1/reject`, approver.token, { reason: 'Rate too high' });
      await patch(`/admin/agreements/${id}/versions/1`, admin.token, { components: [component({ rate: 8 })], reason: 'Lowered' });
      await submit(id);
      await approve(id);
      await post(`/admin/agreements/${id}/terminate`, admin.token, { reason: 'End of contract' });

      const logs = await k.audits({ ownerId: owner.id, entityType: { in: ['OwnerAgreement', 'AgreementVersion'] } });
      expect(logs.map((l) => l.action)).toEqual([
        'AGREEMENT_CREATED', 'AGREEMENT_VERSION_SUBMITTED', 'AGREEMENT_VERSION_REJECTED', 'AGREEMENT_VERSION_UPDATED', 'AGREEMENT_VERSION_SUBMITTED', 'AGREEMENT_VERSION_APPROVED', 'AGREEMENT_TERMINATED',
      ]);
      expect(logs.map((l) => l.actorUserId)).toEqual([admin.id, admin.id, approver.id, admin.id, admin.id, approver.id, admin.id]);
      expect(logs.every((l) => l.createdAt instanceof Date && l.actorRole)).toBe(true);
      expect(logs[0].reason).toBe('Initial negotiation');
      expect(logs[2].reason).toBe('Rate too high');
      expect(logs[5].after).toMatchObject({ status: 'ACTIVE', components: [expect.objectContaining({ rate: 8, basis: 'TICKET_FARE' })] });
      expect(logs[6].reason).toBe('End of contract');
    });
  });
});
