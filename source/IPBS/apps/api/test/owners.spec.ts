import { Fixture, Harness, boot, resetAndSeed, TestUser } from './helpers/harness';
import { makeKit, ownerBody, pdf } from './owners.helpers';

describe('Owner management API', () => {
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

  const create = (extra: Record<string, unknown> = {}, token = admin.token) => k.api.post('/admin/owners', token, ownerBody(extra));
  const get = (id: string, token = admin.token, query?: Record<string, string>) => k.api.get(`/admin/owners/${id}`, token, query);
  const post = (path: string, token: string, body: object = {}) => k.api.post(path, token, body);
  const patch = (path: string, token: string, body: object) => k.api.call('patch', path, { token, body });
  const ownerStaff = (ownerId: string, email: string) => k.staff('BUS_OWNER', email, ownerId);

  // ───────────────────────── Registration ─────────────────────────

  describe('registration and validation', () => {
    it('registers an owner as DRAFT with masked tax ids, encrypted storage, history and audit', async () => {
      const res = await create();
      expect(res.status).toBe(201);
      const o = res.body.data;
      expect(o).toMatchObject({ status: 'DRAFT', type: 'BUSINESS', legalName: 'Sharma Travels Pvt Ltd', displayName: 'Sharma Travels', verificationStatus: 'PENDING', taxIdsRevealed: false });
      expect(o.code).toMatch(/^OWN-[A-Z2-9]{6}$/);
      expect(o.pan).toMatch(/^X{6}[0-9]{3}[A-Z]$/);
      expect(o.gstin).toMatch(/^X{11}[0-9A-Z]{4}$/);
      expect(o.internalNotes).toBe('Referred by the Pune office');
      expect(o.bankAccounts).toHaveLength(1);
      expect(o.bankAccounts[0]).toMatchObject({ accountLast4: '9012', isPrimary: true, verificationStatus: 'PENDING' });
      expect(JSON.stringify(res.body)).not.toContain('ABCDE1234F');
      expect(JSON.stringify(res.body)).not.toContain('123456789012');
      expect(JSON.stringify(res.body)).not.toMatch(/panEnc|gstinEnc|accountNumberEnc|storagePath/);

      const row = await h.prisma.busOwner.findUniqueOrThrow({ where: { id: o.id } });
      expect(row.panEnc).toBeTruthy();
      expect(row.panEnc).not.toContain('ABCDE1234F');
      expect(row.createdByUserId).toBe(admin.id);
      const bank = await h.prisma.ownerBankAccount.findFirstOrThrow({ where: { ownerId: o.id } });
      expect(bank.accountNumberEnc).not.toContain('123456789012');

      const history = (await k.api.get(`/admin/owners/${o.id}/history`, admin.token)).body.data;
      expect(history).toEqual([expect.objectContaining({ from: null, to: 'DRAFT', action: 'CREATED', actorName: 'Test Admin' })]);
      const logs = await k.audits({ ownerId: o.id });
      expect(logs.map((l) => l.action)).toEqual(expect.arrayContaining(['OWNER_CREATED', 'OWNER_BANK_ACCOUNT_ADDED']));
      expect(JSON.stringify(logs)).not.toContain('ABCDE1234F');
      expect(JSON.stringify(logs)).not.toContain('123456789012');
      expect(logs.every((l) => l.actorUserId === admin.id)).toBe(true);
    });

    it.each([
      ['bad PAN', { pan: 'ABC123' }],
      ['bad GSTIN', { gstin: '12345' }],
      ['bad mobile', { phone: '12345' }],
      ['bad e-mail', { email: 'not-an-email' }],
      ['bad owner type', { type: 'PARTNERSHIP' }],
      ['bad bank account number', { bankAccount: { accountHolderName: 'A B', bankName: 'SBI', accountNumber: '12ab', ifscOrSwift: 'SBIN0001234' } }],
      ['bad IFSC', { bankAccount: { accountHolderName: 'A B', bankName: 'SBI', accountNumber: '123456789', ifscOrSwift: '!!' } }],
      ['unknown field', { status: 'ACTIVE' }],
      ['missing legal name', { legalName: undefined }],
    ])('rejects %s', async (_label, extra) => {
      const res = await create(extra);
      expect(res.status).toBe(400);
      expect(await h.prisma.busOwner.count({ where: { isPlatformOwned: false } })).toBe(0);
    });

    it('refuses a duplicate owner code and lets an explicit code be used', async () => {
      expect((await create({ code: 'sharma-01' })).body.data.code).toBe('SHARMA-01');
      const dup = await create({ code: 'SHARMA-01' });
      expect(dup.status).toBe(409);
      expect(dup.body.error.code).toBe('OWNER_CODE_EXISTS');
    });

    it('only platform users with owners.create can register owners', async () => {
      const owner = await k.dbOwner('OWN-A');
      const ownerUser = await ownerStaff(owner.id, 'a@owner.test');
      expect((await create({}, ownerUser.token)).status).toBe(403);
      const viewer = await k.customPlatformUser('OwnerViewer', ['owners.view']);
      expect((await create({}, viewer.token)).status).toBe(403);
      expect((await create({}, fx.customer.token)).status).toBe(403);
      expect((await k.api.post('/admin/owners', undefined, ownerBody())).status).toBe(401);
    });
  });

  // ───────────────────────── Listing and reading ─────────────────────────

  describe('listing, search and details', () => {
    it('paginates, filters and searches', async () => {
      await create({ displayName: 'Alpha Travels', legalName: 'Alpha Pvt Ltd', city: 'Indore', code: 'ALPHA-1' });
      await create({ displayName: 'Beta Tours', legalName: 'Beta Pvt Ltd', city: 'Pune', type: 'INDIVIDUAL', code: 'BETA-1' });
      const third = await create({ displayName: 'Gamma Lines', legalName: 'Gamma Pvt Ltd', city: 'Pune', code: 'GAMMA-1' });
      await h.prisma.busOwner.update({ where: { id: third.body.data.id }, data: { status: 'ACTIVE' } });

      const all = await k.api.get('/admin/owners', admin.token, { pageSize: 2 });
      expect(all.status).toBe(200);
      expect(all.body.meta).toMatchObject({ page: 1, pageSize: 2, total: 4 }); // includes the platform owner
      expect(all.body.data).toHaveLength(2);
      expect(JSON.stringify(all.body)).not.toMatch(/pan|gstin|internalNotes|bank/i);

      expect((await k.api.get('/admin/owners', admin.token, { city: 'pune' })).body.meta.total).toBe(2);
      expect((await k.api.get('/admin/owners', admin.token, { type: 'INDIVIDUAL' })).body.data.map((o: any) => o.code)).toEqual(['BETA-1']);
      expect((await k.api.get('/admin/owners', admin.token, { status: 'ACTIVE' })).body.meta.total).toBe(2);
      expect((await k.api.get('/admin/owners', admin.token, { q: 'gamma' })).body.data.map((o: any) => o.code)).toEqual(['GAMMA-1']);
      expect((await k.api.get('/admin/owners', admin.token, { q: 'ravi@sharma.test' })).body.meta.total).toBe(3);
      expect((await k.api.get('/admin/owners', admin.token, { sortBy: 'displayName', order: 'asc', pageSize: 1 })).body.data[0].displayName).toBe('Alpha Travels');
      expect((await k.api.get('/admin/owners', admin.token, { page: 0 })).status).toBe(400);
      expect((await k.api.get('/admin/owners', admin.token, { status: 'NOPE' })).status).toBe(400);
    });

    it('returns full details with contacts, masked bank accounts and document metadata', async () => {
      const o = (await create()).body.data;
      await post(`/admin/owners/${o.id}/contacts`, admin.token, { name: 'Accounts Desk', phone: '9123456780', isPrimary: true });
      await k.uploadDoc(admin.token, o.id, 'IDENTITY_PROOF');
      const d = (await get(o.id)).body.data;
      expect(d.contacts).toHaveLength(1);
      expect(d.documents).toHaveLength(1);
      expect(d.documents[0]).not.toHaveProperty('storagePath');
      expect(d.bankAccounts[0].accountNumber).toBe('XXXXXX9012');
      expect((await get('00000000-0000-4000-8000-000000000000')).status).toBe(404);
      expect((await get('not-a-uuid')).status).toBe(400);
    });
  });

  // ───────────────────────── Sensitive data ─────────────────────────

  describe('tax ids, bank details and documents are protected', () => {
    it('reveals PAN/GSTIN only with owners.kyc.view and audits every reveal', async () => {
      const o = (await create()).body.data;
      const viewer = await k.customPlatformUser('NoKyc', ['owners.view']);
      expect((await get(o.id, viewer.token, { revealTaxIds: 'true' })).status).toBe(403);
      expect((await get(o.id, viewer.token)).body.data.pan).toMatch(/^X+/);

      const kyc = await k.customPlatformUser('KycViewer', ['owners.view', 'owners.kyc.view']);
      const revealed = (await get(o.id, kyc.token, { revealTaxIds: 'true' })).body.data;
      expect(revealed).toMatchObject({ pan: 'ABCDE1234F', gstin: '23ABCDE1234F1Z5', taxIdsRevealed: true });
      expect((await k.audits({ ownerId: o.id, action: 'OWNER_TAX_IDS_REVEALED' })).map((l) => l.actorUserId)).toEqual([kyc.id]);
    });

    it('an owner user never sees internal notes or unmasked tax ids and cannot reveal them', async () => {
      const o = (await create()).body.data;
      const user = await ownerStaff(o.id, 'owner@sharma.test');
      const mine = await get(o.id, user.token);
      expect(mine.status).toBe(200);
      expect(mine.body.data).not.toHaveProperty('internalNotes');
      expect(mine.body.data).not.toHaveProperty('createdByUserId');
      expect(mine.body.data.pan).toMatch(/^X+/);
      expect((await get(o.id, user.token, { revealTaxIds: 'true' })).status).toBe(403);
      expect((await patch(`/admin/owners/${o.id}`, user.token, { internalNotes: 'hello' })).status).toBe(403);
    });

    it('shows bank numbers in full only to platform users with owners.bank.view, and audits it', async () => {
      const o = (await create()).body.data;
      const bankId = o.bankAccounts[0].id;
      const plain = await k.customPlatformUser('NoBank', ['owners.view', 'owners.edit']);
      expect((await k.api.get(`/admin/owners/${o.id}/bank-accounts/${bankId}/reveal`, plain.token)).status).toBe(403);
      const user = await ownerStaff(o.id, 'owner@sharma.test');
      expect((await k.api.get(`/admin/owners/${o.id}/bank-accounts/${bankId}/reveal`, user.token)).status).toBe(403);
      expect((await k.api.get(`/admin/owners/${o.id}/bank-accounts`, user.token)).body.data[0].accountNumber).toBe('XXXXXX9012');

      const res = await k.api.get(`/admin/owners/${o.id}/bank-accounts/${bankId}/reveal`, admin.token);
      expect(res.status).toBe(200);
      expect(res.body.data.accountNumber).toBe('123456789012');
      expect(res.headers['cache-control']).toContain('no-store');
      const logs = await k.audits({ ownerId: o.id, action: 'OWNER_BANK_ACCOUNT_REVEALED' });
      expect(logs).toHaveLength(1);
      expect(JSON.stringify(logs)).not.toContain('123456789012');
    });

    it('documents: validated upload, no storage paths, authenticated owner-isolated audited downloads', async () => {
      const a = (await create()).body.data;
      const b = (await create({ code: 'OTHER-1' })).body.data;
      const upA = await k.uploadDoc(admin.token, a.id, 'IDENTITY_PROOF');
      expect(upA.status).toBe(201);
      expect(upA.body.data).toMatchObject({ type: 'IDENTITY_PROOF', status: 'PENDING', fileName: 'kyc.pdf', mimeType: 'application/pdf' });
      expect(JSON.stringify(upA.body)).not.toContain('owner-documents');
      const docId = upA.body.data.id;

      const dl = await k.api.binary(`/admin/owners/${a.id}/documents/${docId}/download`, admin.token);
      expect(dl.status).toBe(200);
      expect(dl.headers['content-type']).toContain('application/pdf');
      expect(dl.headers['x-content-type-options']).toBe('nosniff');
      expect(dl.headers['cache-control']).toContain('no-store');
      expect(dl.body.subarray(0, 5).toString()).toBe('%PDF-');
      expect((await k.audits({ ownerId: a.id, action: 'OWNER_DOCUMENT_DOWNLOADED' }))).toHaveLength(1);

      const listOnly = await k.customPlatformUser('ListOnly', ['owners.view']);
      expect((await k.api.get(`/admin/owners/${a.id}/documents`, listOnly.token)).status).toBe(200);
      expect((await k.api.get(`/admin/owners/${a.id}/documents/${docId}/download`, listOnly.token)).status).toBe(403);
      const docViewer = await k.customPlatformUser('DocViewer', ['owners.view', 'owners.documents.view']);
      expect((await k.api.binary(`/admin/owners/${a.id}/documents/${docId}/download`, docViewer.token)).status).toBe(200);

      const userA = await ownerStaff(a.id, 'a@owner.test');
      const userB = await ownerStaff(b.id, 'b@owner.test');
      expect((await k.api.binary(`/admin/owners/${a.id}/documents/${docId}/download`, userA.token)).status).toBe(200);
      expect((await k.api.get(`/admin/owners/${a.id}/documents/${docId}/download`, userB.token)).status).toBe(403);
      expect((await k.api.get(`/admin/owners/${b.id}/documents/${docId}/download`, userB.token)).status).toBe(404); // right owner, wrong document
    });

    it('uploads obey the central policy (configured size, types, content) and the configured document types', async () => {
      const o = (await create()).body.data;
      expect((await k.uploadDoc(admin.token, o.id, 'SELFIE')).status).toBe(400); // type not in registration.document_types
      await k.setCfg('platform.upload_max_mb', 0.1);
      const big = await k.uploadDoc(admin.token, o.id, 'IDENTITY_PROOF', pdf(150_000));
      expect(big.status).toBe(413);
      expect(big.body.error.code).toBe('FILE_TOO_LARGE');
      expect((await k.uploadDoc(admin.token, o.id, 'IDENTITY_PROOF', Buffer.from('plain text pretending to be a pdf'))).status).toBe(400);
      expect((await k.api.call('post', `/admin/owners/${o.id}/documents`, { token: admin.token }).field('type', 'IDENTITY_PROOF')).status).toBe(400); // no file
      expect(await h.prisma.ownerDocument.count({ where: { ownerId: o.id } })).toBe(0);
    });

    it('document verification needs owners.verify; owner users cannot verify and cannot delete verified files', async () => {
      const o = (await create()).body.data;
      const user = await ownerStaff(o.id, 'owner@sharma.test');
      const up = await k.uploadDoc(user.token, o.id, 'IDENTITY_PROOF');
      expect(up.status).toBe(201); // owner uploads own document while DRAFT
      const id = up.body.data.id;
      expect((await post(`/admin/owners/${o.id}/documents/${id}/verify`, user.token)).status).toBe(403);
      expect((await post(`/admin/owners/${o.id}/documents/${id}/reject`, admin.token, {})).status).toBe(400); // reason required
      const rejected = await post(`/admin/owners/${o.id}/documents/${id}/reject`, admin.token, { reason: 'Blurred scan' });
      expect(rejected.body.data).toMatchObject({ status: 'REJECTED', rejectionReason: 'Blurred scan' });
      const verified = await post(`/admin/owners/${o.id}/documents/${id}/verify`, admin.token);
      expect(verified.body.data.status).toBe('VERIFIED');
      const del = await k.api.call('delete', `/admin/owners/${o.id}/documents/${id}`, { token: user.token });
      expect(del.status).toBe(409);
      expect(del.body.error.code).toBe('DOCUMENT_VERIFIED');
      expect((await k.api.call('delete', `/admin/owners/${o.id}/documents/${id}`, { token: admin.token })).status).toBe(200);
    });
  });

  // ───────────────────────── Onboarding lifecycle ─────────────────────────

  describe('submission, approval and rejection', () => {
    it('refuses to submit an incomplete profile and lists exactly what is missing', async () => {
      const o = (await create({ pan: undefined, bankAccount: undefined, phone: undefined })).body.data;
      const res = await post(`/admin/owners/${o.id}/submit`, admin.token);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('ONBOARDING_INCOMPLETE');
      expect(res.body.error.details.missing).toEqual(expect.arrayContaining(['profile:pan', 'profile:phone', 'bankAccount', 'document:IDENTITY_PROOF', 'document:BANK_PROOF']));
      expect((await get(o.id)).body.data.status).toBe('DRAFT');
    });

    it('the required fields, bank account and documents are configuration, not code', async () => {
      await k.setCfg('registration.required_profile_fields', ['contactPerson']);
      await k.setCfg('registration.require_bank_account_before_approval', false);
      await k.setCfg('registration.required_document_types', []);
      const o = (await create({ pan: undefined, bankAccount: undefined, phone: undefined })).body.data;
      expect((await post(`/admin/owners/${o.id}/submit`, admin.token)).status).toBe(200);
    });

    it('full flow: documents must be verified, the submitter cannot approve, an independent Super Admin can', async () => {
      const o = (await create()).body.data;
      const docs: string[] = [];
      for (const t of ['IDENTITY_PROOF', 'BANK_PROOF']) docs.push((await k.uploadDoc(admin.token, o.id, t)).body.data.id);
      expect((await post(`/admin/owners/${o.id}/submit`, admin.token)).body.data.status).toBe('PENDING_APPROVAL');
      expect((await get(o.id)).body.data.submittedByUserId).toBe(admin.id);

      // Maker ≠ checker.
      const self = await post(`/admin/owners/${o.id}/approve`, admin.token);
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');

      // Documents not verified yet.
      const early = await post(`/admin/owners/${o.id}/approve`, approver.token);
      expect(early.status).toBe(409);
      expect(early.body.error.code).toBe('DOCUMENTS_NOT_VERIFIED');
      for (const id of docs) await post(`/admin/owners/${o.id}/documents/${id}/verify`, admin.token);

      const ok = await post(`/admin/owners/${o.id}/approve`, approver.token, { note: 'KYC complete' });
      expect(ok.status).toBe(200);
      expect(ok.body.data).toMatchObject({ status: 'ACTIVE', verificationStatus: 'VERIFIED', approvedByUserId: approver.id });
      expect(ok.body.data.approvedAt).toBeTruthy();
      expect(ok.body.data.onboardedAt).toBeTruthy();

      const history = (await k.api.get(`/admin/owners/${o.id}/history`, admin.token)).body.data;
      expect(history.map((x: any) => `${x.from ?? '-'}>${x.to}`)).toEqual(['->DRAFT', 'DRAFT>PENDING_APPROVAL', 'PENDING_APPROVAL>ACTIVE']);
      expect(history[2]).toMatchObject({ action: 'APPROVE', actorName: 'approver', reason: 'KYC complete' });
      const actions = (await k.audits({ ownerId: o.id })).map((l) => l.action);
      expect(actions).toEqual(expect.arrayContaining(['OWNER_SUBMITTED', 'OWNER_APPROVED', 'OWNER_DOCUMENT_VERIFIED']));
    });

    it('self-approval can be switched on explicitly (and only then)', async () => {
      const o = (await create()).body.data;
      for (const t of ['IDENTITY_PROOF', 'BANK_PROOF']) {
        const id = (await k.uploadDoc(admin.token, o.id, t)).body.data.id;
        await post(`/admin/owners/${o.id}/documents/${id}/verify`, admin.token);
      }
      await post(`/admin/owners/${o.id}/submit`, admin.token);
      await k.setCfg('security.allow_self_approval', true);
      expect((await post(`/admin/owners/${o.id}/approve`, admin.token)).status).toBe(200);
    });

    it('only a platform user holding owners.approve can approve or reject; an owner user never can', async () => {
      const id = await k.onboard(admin, approver); // ACTIVE
      const o = (await create({ code: 'PEND-1' })).body.data;
      await k.setCfg('registration.required_document_types', []);
      await post(`/admin/owners/${o.id}/submit`, admin.token);
      const user = await ownerStaff(id, 'owner@sharma.test');
      const noApprove = await k.customPlatformUser('NoApprove', ['owners.view', 'owners.edit', 'owners.verify', 'owners.suspend']);
      for (const t of [user.token, noApprove.token, fx.customer.token]) {
        expect((await post(`/admin/owners/${o.id}/approve`, t)).status).toBe(403);
        expect((await post(`/admin/owners/${o.id}/reject`, t, { reason: 'no' })).status).toBe(403);
      }
      expect((await get(o.id)).body.data.status).toBe('PENDING_APPROVAL');
    });

    it('rejection needs a reason, keeps the owner editable and allows a corrected resubmission', async () => {
      const o = (await create()).body.data;
      await k.setCfg('registration.required_document_types', []);
      await post(`/admin/owners/${o.id}/submit`, admin.token);
      expect((await post(`/admin/owners/${o.id}/reject`, approver.token, {})).status).toBe(400);
      const rej = await post(`/admin/owners/${o.id}/reject`, approver.token, { reason: 'GSTIN does not match the legal name' });
      expect(rej.body.data).toMatchObject({ status: 'REJECTED', rejectionReason: 'GSTIN does not match the legal name', verificationStatus: 'REJECTED' });

      expect((await patch(`/admin/owners/${o.id}`, admin.token, { gstin: '27ABCDE1234F1Z5' })).status).toBe(200); // REJECTED = not yet approved → direct
      const again = await post(`/admin/owners/${o.id}/submit`, admin.token);
      expect(again.body.data).toMatchObject({ status: 'PENDING_APPROVAL', rejectionReason: null });
      expect((await post(`/admin/owners/${o.id}/approve`, approver.token)).body.data.status).toBe('ACTIVE');
      const history = (await k.api.get(`/admin/owners/${o.id}/history`, admin.token)).body.data.map((x: any) => x.to);
      expect(history).toEqual(['DRAFT', 'PENDING_APPROVAL', 'REJECTED', 'PENDING_APPROVAL', 'ACTIVE']);
    });

    it('rejects impossible transitions with INVALID_STATE_TRANSITION', async () => {
      const draft = (await create()).body.data;
      for (const [action, body] of [['approve', {}], ['reject', { reason: 'x y z' }], ['suspend', { reason: 'x y z' }], ['reactivate', { reason: 'x y z' }], ['deactivate', { reason: 'x y z' }]] as const) {
        const res = await post(`/admin/owners/${draft.id}/${action}`, admin.token, body);
        expect([409]).toContain(res.status);
        expect(res.body.error.code).toBe('INVALID_STATE_TRANSITION');
      }
      const active = await k.onboard(admin, approver, { code: 'ACT-1' });
      expect((await post(`/admin/owners/${active}/submit`, admin.token)).body.error.code).toBe('INVALID_STATE_TRANSITION');
    });

    it('an owner user can complete and submit their own profile but not another owner’s', async () => {
      const a = (await create({ code: 'OWN-A', pan: undefined })).body.data;
      const b = (await create({ code: 'OWN-B' })).body.data;
      const userA = await ownerStaff(a.id, 'a@owner.test');
      expect((await patch(`/admin/owners/${a.id}`, userA.token, { pan: 'AAAPA1234A', operatingLocations: ['Indore'] })).status).toBe(200); // DRAFT → direct
      await k.setCfg('registration.required_document_types', []);
      expect((await post(`/admin/owners/${a.id}/submit`, userA.token)).body.data.status).toBe('PENDING_APPROVAL');
      expect((await post(`/admin/owners/${b.id}/submit`, userA.token)).status).toBe(403);
      // While under review the owner cannot edit.
      const locked = await patch(`/admin/owners/${a.id}`, userA.token, { city: 'Bhopal' });
      expect(locked.status).toBe(409);
      expect(locked.body.error.code).toBe('OWNER_LOCKED');
    });
  });

  // ───────────────────────── Suspension ─────────────────────────

  describe('suspension, deactivation and reactivation', () => {
    it('suspends with a reason, blocks the owner’s staff immediately and reactivates', async () => {
      const id = await k.onboard(admin, approver);
      const user = await ownerStaff(id, 'owner@sharma.test');
      expect((await k.api.get('/users/me', user.token)).status).toBe(200);

      expect((await post(`/admin/owners/${id}/suspend`, admin.token, {})).status).toBe(400);
      const sus = await post(`/admin/owners/${id}/suspend`, admin.token, { reason: 'Failed safety inspection' });
      expect(sus.body.data).toMatchObject({ status: 'SUSPENDED', suspensionReason: 'Failed safety inspection' });
      expect(sus.body.data.suspendedAt).toBeTruthy();
      const blocked = await k.api.get('/users/me', user.token);
      expect(blocked.status).toBe(401);
      expect(JSON.stringify(blocked.body)).toContain('OWNER_SUSPENDED');

      const back = await post(`/admin/owners/${id}/reactivate`, admin.token, { reason: 'Inspection passed' });
      expect(back.body.data).toMatchObject({ status: 'ACTIVE', suspendedAt: null, suspensionReason: null });
      expect((await k.api.get('/users/me', user.token)).status).toBe(200);

      const history = (await k.api.get(`/admin/owners/${id}/history`, admin.token)).body.data.map((x: any) => x.to);
      expect(history.slice(-2)).toEqual(['SUSPENDED', 'ACTIVE']);
      const logs = await k.audits({ ownerId: id, action: 'OWNER_SUSPENDED' });
      expect(logs[0]).toMatchObject({ reason: 'Failed safety inspection', actorUserId: admin.id });
    });

    it('deactivated owners are blocked like suspended ones and can be reactivated', async () => {
      const id = await k.onboard(admin, approver);
      const user = await ownerStaff(id, 'owner@sharma.test');
      expect((await post(`/admin/owners/${id}/deactivate`, admin.token, { reason: 'Ceased operations' })).body.data.status).toBe('INACTIVE');
      expect((await k.api.get('/users/me', user.token)).status).toBe(401);
      expect((await post(`/admin/owners/${id}/reactivate`, admin.token, { reason: 'Resumed' })).body.data.status).toBe('ACTIVE');
    });

    it('needs owners.suspend, is platform-only, and never applies to the platform-operated fleet', async () => {
      const id = await k.onboard(admin, approver);
      const user = await ownerStaff(id, 'owner@sharma.test');
      const noSuspend = await k.customPlatformUser('NoSuspend', ['owners.view', 'owners.approve']);
      for (const t of [user.token, noSuspend.token, fx.customer.token]) expect((await post(`/admin/owners/${id}/suspend`, t, { reason: 'because' })).status).toBe(403);
      const platformOwner = await h.prisma.busOwner.findFirstOrThrow({ where: { isPlatformOwned: true } });
      const res = await post(`/admin/owners/${platformOwner.id}/suspend`, admin.token, { reason: 'because' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('PLATFORM_OWNER_PROTECTED');
    });
  });

  // ───────────────────────── Sensitive changes on approved owners ─────────────────────────

  describe('sensitive changes to an approved owner need an independent approver', () => {
    it('stages legal name / PAN changes as a request (202) and applies them only after independent approval', async () => {
      const id = await k.onboard(admin, approver);
      const noReason = await patch(`/admin/owners/${id}`, admin.token, { legalName: 'Sharma Holdings Pvt Ltd' });
      expect(noReason.status).toBe(400);
      expect(noReason.body.error.code).toBe('REASON_REQUIRED');

      const res = await patch(`/admin/owners/${id}`, admin.token, { legalName: 'Sharma Holdings Pvt Ltd', pan: 'ZZZZZ9999Z', city: 'Bhopal', reason: 'Company renamed' });
      expect(res.status).toBe(202);
      expect(res.body.data.owner.city).toBe('Bhopal'); // non-sensitive part applied at once
      expect(res.body.data.owner.legalName).toBe('Sharma Travels Pvt Ltd'); // sensitive part waits
      const change = res.body.data.pendingChange;
      expect(change).toMatchObject({ kind: 'PROFILE_SENSITIVE', status: 'PENDING', requestedByUserId: admin.id });
      expect(JSON.stringify(change)).not.toContain('ZZZZZ9999Z');
      expect(change.summary.pan).toBe('ends with 999Z');
      expect(JSON.stringify(change)).not.toMatch(/payloadEnc/);
      expect((await k.api.get(`/admin/owner-change-requests`, admin.token, { status: 'PENDING' })).body.meta.total).toBe(1);

      const self = await post(`/admin/owner-change-requests/${change.id}/approve`, admin.token);
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');
      expect((await get(id)).body.data.legalName).toBe('Sharma Travels Pvt Ltd');

      const ok = await post(`/admin/owner-change-requests/${change.id}/approve`, approver.token, { note: 'Certificate of incorporation seen' });
      expect(ok.body.data).toMatchObject({ status: 'APPROVED', decidedByUserId: approver.id });
      const after = (await get(id)).body.data;
      expect(after.legalName).toBe('Sharma Holdings Pvt Ltd');
      expect(after.pan).toMatch(/999Z$/);
      expect((await post(`/admin/owner-change-requests/${change.id}/approve`, approver.token)).status).toBe(409); // already decided
      const log = (await k.audits({ ownerId: id, action: 'OWNER_SENSITIVE_FIELDS_CHANGED' }))[0];
      expect(JSON.stringify(log)).not.toContain('ZZZZZ9999Z');
      expect(log.before).toMatchObject({ legalName: 'Sharma Travels Pvt Ltd' });
      expect(log.after).toMatchObject({ legalName: 'Sharma Holdings Pvt Ltd' });
    });

    it('a rejected change leaves the owner untouched; no-op changes create no request', async () => {
      const id = await k.onboard(admin, approver);
      expect((await patch(`/admin/owners/${id}`, admin.token, { legalName: 'Sharma Travels Pvt Ltd', reason: 'same' })).status).toBe(200); // equal to the current value
      expect(await h.prisma.ownerChangeRequest.count()).toBe(0);
      const change = (await patch(`/admin/owners/${id}`, admin.token, { gstin: '27ABCDE1234F1Z5', reason: 'Moved state' })).body.data.pendingChange;
      expect((await post(`/admin/owner-change-requests/${change.id}/reject`, approver.token, {})).status).toBe(400);
      const rej = await post(`/admin/owner-change-requests/${change.id}/reject`, approver.token, { reason: 'No new registration certificate' });
      expect(rej.body.data.status).toBe('REJECTED');
      expect((await get(id, approver.token, { revealTaxIds: 'true' })).body.data.gstin).toBe('23ABCDE1234F1Z5');
    });

    it('an owner user’s own sensitive change is staged too and the owner cannot approve it', async () => {
      const id = await k.onboard(admin, approver);
      const user = await ownerStaff(id, 'owner@sharma.test');
      const res = await patch(`/admin/owners/${id}`, user.token, { pan: 'ZZZZZ9999Z', reason: 'Typo in PAN' });
      expect(res.status).toBe(202);
      const change = res.body.data.pendingChange;
      expect((await post(`/admin/owner-change-requests/${change.id}/approve`, user.token)).status).toBe(403);
      expect((await k.api.get('/admin/owner-change-requests', user.token)).status).toBe(403); // global queue is platform-only
      expect((await k.api.get(`/admin/owners/${id}/change-requests`, user.token)).body.data).toHaveLength(1); // own requests only
      expect((await post(`/admin/owner-change-requests/${change.id}/approve`, approver.token)).body.data.status).toBe('APPROVED');
    });

    it('new bank accounts follow the same rule: direct before approval, staged afterwards, then verified separately', async () => {
      const id = await k.onboard(admin, approver);
      const res = await post(`/admin/owners/${id}/bank-accounts`, admin.token, { accountHolderName: 'Sharma Travels', bankName: 'HDFC Bank', accountNumber: '998877665544', ifscOrSwift: 'HDFC0000123', isPrimary: true, reason: 'New current account' });
      expect(res.status).toBe(202); // accepted, waiting for approval
      expect(res.body.data.status).toBe('PENDING_APPROVAL');
      expect(JSON.stringify(res.body)).not.toContain('998877665544');
      expect((await k.api.get(`/admin/owners/${id}/bank-accounts`, admin.token)).body.data).toHaveLength(1);

      const dup = await post(`/admin/owners/${id}/bank-accounts`, admin.token, { accountHolderName: 'X Y', bankName: 'SBI', accountNumber: '000123456789012'.slice(-12), ifscOrSwift: 'SBIN0001234' });
      expect(dup.status).toBe(409);
      expect(dup.body.error.code).toBe('BANK_ACCOUNT_EXISTS');

      expect((await post(`/admin/owner-change-requests/${res.body.data.changeRequest.id}/approve`, approver.token)).status).toBe(200);
      const banks = (await k.api.get(`/admin/owners/${id}/bank-accounts`, admin.token)).body.data;
      expect(banks).toHaveLength(2);
      expect(banks[0]).toMatchObject({ accountLast4: '5544', isPrimary: true, verificationStatus: 'PENDING', accountNumber: 'XXXXXX5544' });
      expect(banks[1].isPrimary).toBe(false);

      const bankId = banks[0].id;
      const owner = await ownerStaff(id, 'owner@sharma.test');
      expect((await post(`/admin/owners/${id}/bank-accounts/${bankId}/verify`, owner.token)).status).toBe(403);
      expect((await post(`/admin/owners/${id}/bank-accounts/${bankId}/verify`, admin.token)).body.data.verificationStatus).toBe('VERIFIED');
      expect((await post(`/admin/owners/${id}/bank-accounts/${bankId}/deactivate`, admin.token, { reason: 'Account closed' })).body.data).toMatchObject({ isActive: false, isPrimary: false });
    });
  });

  // ───────────────────────── Isolation ─────────────────────────

  describe('owner isolation', () => {
    it('an owner user only ever reaches their own owner, on every endpoint', async () => {
      const a = (await create({ code: 'OWN-A' })).body.data;
      const b = (await create({ code: 'OWN-B' })).body.data;
      const userA = await ownerStaff(a.id, 'a@owner.test');
      const docB = (await k.uploadDoc(admin.token, b.id, 'IDENTITY_PROOF')).body.data.id;
      const bankB = b.bankAccounts[0].id;

      const mine = await k.api.get('/admin/owners', userA.token); // owners.view not granted to BUS_OWNER → platform listing is closed
      expect(mine.status).toBe(403);
      const viewer = await ownerStaff(a.id, 'a2@owner.test');
      const role = await h.prisma.role.findUniqueOrThrow({ where: { name: 'BUS_OWNER' } });
      await h.prisma.rolePermission.create({ data: { roleId: role.id, permissionId: (await h.prisma.permission.findUniqueOrThrow({ where: { code: 'owners.view' } })).id } });
      const list = await k.api.get('/admin/owners', viewer.token);
      expect(list.body.data.map((o: any) => o.id)).toEqual([a.id]);
      expect((await k.api.get('/admin/owners', viewer.token, { q: 'OWN-B' })).body.meta.total).toBe(0);

      const forbidden: Array<[string, string, object?]> = [
        ['get', `/admin/owners/${b.id}`],
        ['patch', `/admin/owners/${b.id}`, { city: 'X City' }],
        ['post', `/admin/owners/${b.id}/submit`, {}],
        ['get', `/admin/owners/${b.id}/history`],
        ['get', `/admin/owners/${b.id}/activity`],
        ['get', `/admin/owners/${b.id}/documents`],
        ['get', `/admin/owners/${b.id}/documents/${docB}/download`],
        ['post', `/admin/owners/${b.id}/contacts`, { name: 'Intruder' }],
        ['get', `/admin/owners/${b.id}/bank-accounts`],
        ['post', `/admin/owners/${b.id}/bank-accounts`, { accountHolderName: 'Mal Lory', bankName: 'SBI', accountNumber: '111122223333', ifscOrSwift: 'SBIN0001234' }],
        ['get', `/admin/owners/${b.id}/bank-accounts/${bankB}/reveal`],
        ['get', `/admin/owners/${b.id}/change-requests`],
      ];
      for (const [method, path, body] of forbidden) {
        const res = await k.api.call(method as 'get', path, { token: userA.token, body });
        expect([403, 404]).toContain(res.status);
      }
      // …and ?ownerId= tricks on the change-request queue do not widen access.
      expect((await k.api.get('/admin/owner-change-requests', userA.token, { ownerId: b.id })).status).toBe(403);
      expect(await h.prisma.ownerContact.count({ where: { ownerId: b.id } })).toBe(0);
    });
  });

  // ───────────────────────── Activity ─────────────────────────

  describe('activity and audit history', () => {
    it('lists every action on the owner with actor, reason and before/after, paginated and filterable', async () => {
      const id = await k.onboard(admin, approver);
      await post(`/admin/owners/${id}/suspend`, admin.token, { reason: 'Audit test' });
      const res = await k.api.get(`/admin/owners/${id}/activity`, admin.token, { pageSize: 5 });
      expect(res.status).toBe(200);
      expect(res.body.meta.total).toBeGreaterThan(8);
      expect(res.body.data).toHaveLength(5);
      expect(res.body.data[0]).toMatchObject({ action: 'OWNER_SUSPENDED', actorName: 'Test Admin', reason: 'Audit test' });
      const approved = await k.api.get(`/admin/owners/${id}/activity`, admin.token, { action: 'OWNER_APPROVED' });
      expect(approved.body.data[0]).toMatchObject({ actorName: 'approver', before: { status: 'PENDING_APPROVAL' }, after: { status: 'ACTIVE' } });
      expect(JSON.stringify(res.body)).not.toContain('ABCDE1234F');

      const user = await ownerStaff(id, 'owner@sharma.test');
      await post(`/admin/owners/${id}/reactivate`, admin.token, { reason: 'Back' });
      expect((await k.api.get(`/admin/owners/${id}/activity`, user.token)).status).toBe(200); // own activity
    });
  });
});
