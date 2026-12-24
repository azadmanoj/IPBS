import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { ForbiddenException, PayloadTooLargeException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { UploadPolicyService } from '../src/common/uploads/upload-policy';
import { DocumentStorageService } from '../src/owners/document-storage.service';
import { PlatformBootstrap } from '../src/platform/bootstrap/platform.bootstrap';
import { ConfigEngine } from '../src/platform/config/config.engine';
import { allowSelfApproval, Api, boot, createOrder, Fixture, Harness, holdAndBook, mintToken, pay, resetAndSeed, TestUser } from './helpers/harness';

/**
 * Phase 0 regression tests: configured currency, ticket content from backend data, pricing-rule authorization,
 * independent approvers, and centrally configured upload limits.
 */
describe('Phase 0 hardening', () => {
  let h: Harness;
  let api: Api;
  let fx: Fixture;
  let engine: ConfigEngine;

  beforeAll(async () => {
    h = await boot();
    api = new Api(h.baseUrl);
    engine = h.app.get(ConfigEngine);
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    engine.invalidateAll();
  });

  /** Test setup only: writes the active GLOBAL value directly and drops the read cache. */
  const setCfg = async (key: string, value: unknown) => {
    const res = await h.prisma.platformConfiguration.updateMany({ where: { key, scopeType: 'GLOBAL' }, data: { value: value as never } });
    if (res.count !== 1) throw new Error(`${key} is not seeded`);
    engine.invalidateAll();
  };

  const makeStaff = async (roleName: string, email: string, ownerId: string | null = null): Promise<TestUser> => {
    const role = await h.prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    const user = await h.prisma.user.create({
      data: { name: email.split('@')[0], email, passwordHash: await bcrypt.hash('Passw0rd1', 4), roleId: role.id, ...(ownerId ? { ownerStaff: { create: { ownerId, roleId: role.id } } } : {}) },
    });
    return { id: user.id, name: user.name, email, password: 'Passw0rd1', token: mintToken(user, roleName) };
  };

  const makeOwner = async (code: string) => {
    const owner = await h.prisma.busOwner.create({ data: { code, legalName: code, displayName: code, status: 'ACTIVE' } });
    return owner;
  };

  // ───────────────────────── 1. Currency ─────────────────────────

  describe('currency comes from configuration', () => {
    it('payment orders and payment rows use the booking currency (no hardcoded INR)', async () => {
      await setCfg('financial.currency', 'USD');
      const booking = await holdAndBook(api, fx, fx.customer, ['L1']);
      const order = await createOrder(api, fx.customer, booking.id);
      expect(order.currency).toBe('USD');
      const row = await h.prisma.payment.findFirstOrThrow({ where: { bookingId: booking.id } });
      expect(row.currency).toBe('USD');
      expect((await h.prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).currency).toBe('USD');
    });

    it('a configured currency also drives coupon error messages', async () => {
      await setCfg('financial.currency', 'EUR');
      await h.prisma.coupon.create({ data: { code: 'BIGMIN', description: 'x', discountType: 'PERCENT', value: 5, minAmount: 999999 } });
      const res = await api.post('/bookings/quote', fx.customer.token, { tripId: fx.trip.id, seatIds: [fx.seats.L1], couponCode: 'BIGMIN' });
      expect(res.status).toBe(400);
      const expected = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'EUR' }).format(999999);
      expect(res.body.error.message).toContain(expected);
      expect(res.body.error.message).not.toContain('₹');
    });
  });

  // ───────────────────────── 2. Ticket PDF ─────────────────────────

  /** Extracts the text drawn by pdfkit (Flate-compressed content streams with hex/literal strings). */
  const pdfText = (pdf: Buffer): string => {
    const raw = pdf.toString('latin1');
    const lines: string[] = [];
    for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
      let content: string;
      try {
        content = inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
      } catch {
        continue;
      }
      for (const op of content.matchAll(/\[([^\]]*)\]\s*TJ|<([0-9a-fA-F]+)>\s*Tj|\(((?:\\.|[^\\)])*)\)\s*Tj/g)) {
        if (op[1] !== undefined) lines.push([...op[1].matchAll(/<([0-9a-fA-F]+)>|\(((?:\\.|[^\\)])*)\)/g)].map((p) => (p[1] ? Buffer.from(p[1], 'hex').toString('latin1') : p[2])).join(''));
        else if (op[2]) lines.push(Buffer.from(op[2], 'hex').toString('latin1'));
        else lines.push(op[3]);
      }
    }
    return lines.join('\n').replace(/\u00a0/g, ' ');
  };

  const ticketFor = async (bookingId: string) => {
    const res = await api.binary(`/bookings/${bookingId}/ticket`, fx.customer.token);
    expect(res.status).toBe(200);
    return pdfText(res.body);
  };

  describe('ticket PDF', () => {
    it('prints the configured refund policy, tax lines, brand, support contact and boarding advice', async () => {
      await setCfg('cancellation.refund_slabs', [{ minHoursBeforeDeparture: 48, refundPercent: 80 }, { minHoursBeforeDeparture: 0, refundPercent: 0 }]);
      await setCfg('tax.rules', [{ code: 'VAT', name: 'VAT', percent: 12, appliesTo: 'FARE' }]);
      await setCfg('business.display_name', 'Acme Coaches');
      await setCfg('business.support_email', 'help@acme.test');
      await setCfg('business.support_phone', '+1 555 0100');
      await setCfg('booking.reporting_minutes_before_boarding', 30);
      const booking = await holdAndBook(api, fx, fx.customer, ['L1']);
      await pay(api, fx.customer, booking.id);

      const text = await ticketFor(booking.id);
      expect(text).toContain('VAT (12%)');
      expect(text).toContain('48+ hours before departure: 80% refund');
      expect(text).toContain('less than 48 hours before departure: no refund');
      expect(text).toContain('at least 30 minutes before the boarding time');
      expect(text).toContain('help@acme.test');
      expect(text).toContain('+1 555 0100');
      expect(text).toContain('Acme Coaches');
      expect(text).toContain('Total fare');
      expect(text).toContain('Amount paid');
      for (const stale of ['GST', '90%', 'Rs.', 'Indore Pune Bus Service', 'demo contact', '00000 00000']) expect(text).not.toContain(stale);
      expect(text).not.toContain('Balance due');
    });

    it('amounts use the booking currency code and a booking without a price snapshot shows a plain "Taxes" total', async () => {
      await setCfg('financial.currency', 'USD');
      const booking = await holdAndBook(api, fx, fx.customer, ['L1']);
      await pay(api, fx.customer, booking.id);
      await h.prisma.bookingPriceSnapshot.deleteMany({ where: { bookingId: booking.id } });

      const text = await ticketFor(booking.id);
      expect(text).toMatch(/USD\s?[\d,]+\.\d\d/);
      expect(text).not.toContain('Rs.');
      expect(text).toContain('Taxes');
      expect(text).not.toContain('GST');
    });

    it('omits the boarding advice when it is configured off and describes support-only cancellation', async () => {
      await setCfg('booking.reporting_minutes_before_boarding', 0);
      await setCfg('cancellation.allow_customer_request', false);
      const booking = await holdAndBook(api, fx, fx.customer, ['L1']);
      await pay(api, fx.customer, booking.id);
      const text = await ticketFor(booking.id);
      expect(text).not.toContain('Reach the boarding point');
      expect(text).toContain('handled by customer support');
    });

    it('exposes the per-tax breakdown stored with the booking through the API', async () => {
      await setCfg('tax.rules', [{ code: 'GST', name: 'GST', percent: 5, appliesTo: 'FARE' }, { code: 'CESS', name: 'Cess', percent: 1, appliesTo: 'FARE' }]);
      const booking = await holdAndBook(api, fx, fx.customer, ['L1']);
      const detail = await api.get(`/bookings/${booking.id}`, fx.customer.token);
      expect(detail.body.data.fare.taxBreakdown.map((t: any) => t.code)).toEqual(['GST', 'CESS']);
    });
  });

  // ───────────────────────── 3. Pricing-rule authorization ─────────────────────────

  const ruleBody = (extra: Record<string, unknown> = {}) => ({
    name: 'Weekend', scopeType: 'GLOBAL', reason: 'seasonal demand',
    conditions: [{ field: 'IS_WEEKEND', operator: 'EQ', value: true }],
    actions: [{ type: 'ADD_PERCENT', value: 10 }],
    ...extra,
  });

  describe('pricing rule write authorization', () => {
    it('pricing.view alone never allows writes (platform or owner users)', async () => {
      const viewer = await h.prisma.role.create({ data: { name: 'PRICING_VIEWER', scope: 'PLATFORM', isSystem: false } });
      await h.prisma.rolePermission.create({ data: { roleId: viewer.id, permissionId: (await h.prisma.permission.findUniqueOrThrow({ where: { code: 'pricing.view' } })).id } });
      const staff = await h.prisma.user.create({ data: { name: 'Viewer', email: 'viewer@test.ipbs.dev', passwordHash: await bcrypt.hash('Passw0rd1', 4), roleId: viewer.id } });
      const token = mintToken(staff, 'PRICING_VIEWER');

      expect((await api.get('/admin/pricing-rules', token)).status).toBe(200);
      expect((await api.post('/admin/pricing-rules', token, ruleBody())).status).toBe(403);
      const rule = (await api.post('/admin/pricing-rules', fx.admin.token, ruleBody())).body.data;
      expect((await api.call('patch', `/admin/pricing-rules/${rule.id}`, { token, body: { name: 'Hacked', reason: 'x' } })).status).toBe(403);
      expect((await api.call('delete', `/admin/pricing-rules/${rule.id}`, { token, body: { reason: 'x' } })).status).toBe(403);
      expect((await api.post(`/admin/pricing-rules/${rule.id}/deactivate`, token, { reason: 'x' })).status).toBe(403);
    });

    it('owner users need pricing.owner.manage AND the owner-rule setting; rules stay pending', async () => {
      const owner = await makeOwner('OWN1');
      const ownerStaff = await makeStaff('BUS_OWNER', 'owner1@test.ipbs.dev', owner.id);
      await setCfg('pricing.owners_can_manage_rules', false);

      // Setting off → refused even though the role has the permission.
      const off = await api.post('/admin/pricing-rules', ownerStaff.token, ruleBody({ scopeType: 'OWNER', scopeId: owner.id }));
      expect(off.status).toBe(403);
      expect(JSON.stringify(off.body)).toContain('OWNER_RULE_MANAGEMENT_DISABLED');

      // Setting on, permission present → allowed but pending.
      await setCfg('pricing.owners_can_manage_rules', true);
      const on = await api.post('/admin/pricing-rules', ownerStaff.token, ruleBody({ scopeType: 'OWNER', scopeId: owner.id }));
      expect(on.status).toBe(201);
      expect(on.body.data.status).toBe('PENDING');

      // Permission revoked from the role → refused again although the setting is on.
      const bo = await h.prisma.role.findUniqueOrThrow({ where: { name: 'BUS_OWNER' } });
      const perm = await h.prisma.permission.findUniqueOrThrow({ where: { code: 'pricing.owner.manage' } });
      await h.prisma.rolePermission.deleteMany({ where: { roleId: bo.id, permissionId: perm.id } });
      const revoked = await api.post('/admin/pricing-rules', ownerStaff.token, ruleBody({ scopeType: 'OWNER', scopeId: owner.id }));
      expect(revoked.status).toBe(403);
    });

    it('a custom owner role with only pricing.view cannot write even when owners may manage rules', async () => {
      const owner = await makeOwner('OWN2');
      await setCfg('pricing.owners_can_manage_rules', true);
      const role = await h.prisma.role.create({ data: { name: 'OWNER_PRICING_VIEWER', scope: 'OWNER', isSystem: false } });
      await h.prisma.rolePermission.create({ data: { roleId: role.id, permissionId: (await h.prisma.permission.findUniqueOrThrow({ where: { code: 'pricing.view' } })).id } });
      const user = await h.prisma.user.create({ data: { name: 'View', email: 'ov@test.ipbs.dev', passwordHash: await bcrypt.hash('Passw0rd1', 4), roleId: role.id, ownerStaff: { create: { ownerId: owner.id, roleId: role.id } } } });
      const token = mintToken(user, role.name);
      expect((await api.get('/admin/pricing-rules', token)).status).toBe(200);
      expect((await api.post('/admin/pricing-rules', token, ruleBody({ scopeType: 'OWNER', scopeId: owner.id }))).status).toBe(403);
    });

    it('bootstrap grants a newly introduced permission to the system roles that define it, once, without undoing admin edits', async () => {
      const bo = await h.prisma.role.findUniqueOrThrow({ where: { name: 'BUS_OWNER' } });
      const perm = await h.prisma.permission.findUniqueOrThrow({ where: { code: 'pricing.owner.manage' } });
      const trips = await h.prisma.permission.findUniqueOrThrow({ where: { code: 'trips.manage' } });
      // Simulate an existing deployment: the permission did not exist yet, and an admin removed another grant.
      await h.prisma.rolePermission.deleteMany({ where: { roleId: bo.id, permissionId: { in: [perm.id, trips.id] } } });
      await h.prisma.permission.delete({ where: { id: perm.id } });

      const run = () => new PlatformBootstrap(h.prisma as never, { get: () => undefined } as never).run();
      await run();
      const codes = async () => (await h.prisma.rolePermission.findMany({ where: { roleId: bo.id }, include: { permission: true } })).map((r) => r.permission.code);
      expect(await codes()).toContain('pricing.owner.manage'); // granted because it is newly introduced
      expect(await codes()).not.toContain('trips.manage'); // admin's removal respected

      const grant = await h.prisma.rolePermission.findFirstOrThrow({ where: { roleId: bo.id, permission: { code: 'pricing.owner.manage' } } });
      await h.prisma.rolePermission.delete({ where: { id: grant.id } });
      await run();
      expect(await codes()).not.toContain('pricing.owner.manage'); // a later admin revocation is not undone
    });
  });

  // ───────────────────────── 4. Independent approver ─────────────────────────

  describe('independent approval is the default', () => {
    it('seeds security.allow_self_approval as off', async () => {
      expect(await engine.get('security.allow_self_approval')).toBe(false);
    });

    it('fails closed: a missing setting means an independent approver is required', async () => {
      await h.prisma.platformConfiguration.deleteMany({ where: { key: 'security.allow_self_approval' } });
      engine.invalidateAll();
      expect(await engine.isSelfApprovalAllowed()).toBe(false);
      await expect(engine.assertIndependentApprover('u1', 'u1', 'change')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(engine.assertIndependentApprover('u1', 'u2', 'change')).resolves.toBeUndefined();
      await expect(engine.assertIndependentApprover(null, 'u1', 'change')).resolves.toBeUndefined();
    });

    it('allows self-approval only when the setting is explicitly switched on', async () => {
      await allowSelfApproval(h, true);
      await expect(engine.assertIndependentApprover('u1', 'u1', 'change')).resolves.toBeUndefined();
      await allowSelfApproval(h, false);
      await expect(engine.assertIndependentApprover('u1', 'u1', 'change')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('sensitive configuration: the proposer cannot approve, a second admin can', async () => {
      const row = await h.prisma.platformConfiguration.findFirstOrThrow({ where: { key: 'pricing.convenience_fee', scopeType: 'GLOBAL' } });
      const proposed = await api.call('patch', `/admin/config/${row.id}`, { token: fx.admin.token, body: { key: 'pricing.convenience_fee', scopeType: 'GLOBAL', value: { mode: 'FIXED', value: 55, perSeat: false }, reason: 'fee' } });
      expect(proposed.body.data.status).toBe('PENDING');
      const pending = (await api.get('/admin/config/approvals', fx.admin.token)).body.data[0];
      const self = await api.post(`/admin/config/versions/${pending.id}/approve`, fx.admin.token, {});
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');
      const second = await makeStaff('SUPER_ADMIN', 'second@test.ipbs.dev');
      expect((await api.post(`/admin/config/versions/${pending.id}/approve`, second.token, {})).status).toBe(201);
      expect(await engine.get('pricing.convenience_fee')).toMatchObject({ value: 55 });
    });

    it('platform pricing rules are created pending; "already approved" is refused; an independent approver makes them live', async () => {
      const refused = await api.post('/admin/pricing-rules', fx.admin.token, ruleBody({ status: 'APPROVED' }));
      expect(refused.status).toBe(403);
      expect(JSON.stringify(refused.body)).toContain('SELF_APPROVAL_FORBIDDEN');

      const created = await api.post('/admin/pricing-rules', fx.admin.token, ruleBody({ conditions: [], actions: [{ type: 'ADD_AMOUNT', value: 100 }] }));
      expect(created.status).toBe(201);
      expect(created.body.data.status).toBe('PENDING');
      const quote = () => api.post('/bookings/quote', fx.customer.token, { tripId: fx.trip.id, seatIds: [fx.seats.L1] });
      expect((await quote()).body.data.baseFare).toBe(800); // not live yet

      expect((await api.post(`/admin/pricing-rules/${created.body.data.id}/approve`, fx.admin.token, { reason: 'mine' })).status).toBe(403);
      const second = await makeStaff('SUPER_ADMIN', 'second@test.ipbs.dev');
      const ok = await api.post(`/admin/pricing-rules/${created.body.data.id}/approve`, second.token, { reason: 'reviewed' });
      expect(ok.body.data).toMatchObject({ status: 'APPROVED', approvedByUserId: second.id });
      expect((await quote()).body.data.baseFare).toBe(900);
    });

    it('changing a live rule re-submits it and the editor cannot approve their own edit; renaming does not', async () => {
      const second = await makeStaff('SUPER_ADMIN', 'second@test.ipbs.dev');
      const rule = (await api.post('/admin/pricing-rules', fx.admin.token, ruleBody({ conditions: [], actions: [{ type: 'ADD_AMOUNT', value: 100 }] }))).body.data;
      await api.post(`/admin/pricing-rules/${rule.id}/approve`, second.token, { reason: 'ok' });

      const rename = await api.call('patch', `/admin/pricing-rules/${rule.id}`, { token: fx.admin.token, body: { name: 'Renamed', reason: 'typo' } });
      expect(rename.body.data.status).toBe('APPROVED');

      // The second admin changes what the rule does: that creates version 2 (PENDING, second admin is its proposer); version 1 stays live.
      const edit = await api.call('patch', `/admin/pricing-rules/${rule.id}`, { token: second.token, body: { actions: [{ type: 'ADD_AMOUNT', value: 500 }], reason: 'bigger' } });
      expect(edit.body.data).toMatchObject({ status: 'PENDING', version: 2, supersedesId: rule.id });
      expect((await api.get(`/admin/pricing-rules/${rule.id}`, fx.admin.token)).body.data.status).toBe('APPROVED');
      expect((await api.post(`/admin/pricing-rules/${edit.body.data.id}/approve`, second.token, { reason: 'self' })).status).toBe(403);
      expect((await api.post(`/admin/pricing-rules/${edit.body.data.id}/approve`, fx.admin.token, { reason: 'fine' })).body.data.status).toBe('APPROVED');
    });

    it('expenses: the creator cannot approve their own submitted expense by default', async () => {
      const categories = (await api.get('/admin/finance/expense-categories', fx.admin.token)).body.data as Array<{ id: string; code: string }>;
      const fuel = categories.find((c) => c.code === 'FUEL')!;
      const created = await api.post('/admin/finance/expenses', fx.admin.token, { ownerId: fx.bus.ownerId, categoryId: fuel.id, amount: 100, incurredOn: new Date().toISOString().slice(0, 10), submit: true });
      expect(created.status).toBe(201);
      const id = created.body.data.id;
      const self = await api.post(`/admin/finance/expenses/${id}/approve`, fx.admin.token, {});
      expect(self.status).toBe(403);
      expect(JSON.stringify(self.body)).toContain('SELF_APPROVAL_FORBIDDEN');
      const second = await makeStaff('SUPER_ADMIN', 'second@test.ipbs.dev');
      expect([200, 201]).toContain((await api.post(`/admin/finance/expenses/${id}/approve`, second.token, {})).status);
    });
  });

  // ───────────────────────── 5. Upload limits ─────────────────────────

  describe('upload limits are centrally configured', () => {
    const pdf = (bytes: number) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(Math.max(0, bytes - 9), 0x20)]);
    const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    const created: string[] = [];

    const upload = (file: Buffer, name = 'doc.pdf') =>
      api.call('post', `/admin/buses/${fx.bus.id}/documents`, { token: fx.admin.token }).field('type', 'INSURANCE').attach('file', file, { filename: name });

    afterEach(async () => {
      for (const id of created.splice(0)) await api.call('delete', `/admin/buses/${fx.bus.id}/documents/${id}`, { token: fx.admin.token }); // removes the stored file too
    });

    const track = (res: { status: number; body: any }) => {
      if (res.status === 201) created.push(res.body.data.id);
      return res;
    };

    it('uses platform.upload_max_mb for vehicle documents and reports the configured limit', async () => {
      await setCfg('platform.upload_max_mb', 0.1); // ≈ 104 KB
      const big = await upload(pdf(150_000));
      expect(big.status).toBe(413);
      expect(big.body.error.code).toBe('FILE_TOO_LARGE');
      expect(big.body.error.message).toContain('0.1 MB');
      expect(track(await upload(pdf(50_000))).status).toBe(201);
    });

    it('the default (5 MB) applies when nothing was changed', async () => {
      expect(await engine.get('platform.upload_max_mb')).toBe(5);
      expect((await upload(pdf(5 * 1024 * 1024 + 10))).status).toBe(413);
      expect(track(await upload(pdf(200_000))).status).toBe(201);
    });

    it('only the configured file types are accepted, verified by content', async () => {
      expect(track(await upload(png(), 'scan.png')).status).toBe(201);
      await setCfg('platform.upload_allowed_types', ['application/pdf']);
      const res = await upload(png(), 'scan.png');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('UNSUPPORTED_FILE');
      expect(res.body.error.message).toContain('PDF');
      const disguised = await upload(Buffer.from('not really a pdf'), 'evil.pdf');
      expect(disguised.status).toBe(400);
    });

    it('the configured maximum can never exceed the server ceiling, and files above it are refused whatever the setting', async () => {
      const tooHigh = await api.post('/admin/config', fx.admin.token, { key: 'platform.upload_max_mb', scopeType: 'GLOBAL', value: 50, reason: 'x' });
      expect(tooHigh.status).toBe(400);
      expect(JSON.stringify(tooHigh.body)).toContain('INVALID_CONFIG_VALUE');
      await setCfg('platform.upload_max_mb', 10);
      expect((await upload(pdf(11 * 1024 * 1024))).status).toBe(413);
    });

    it('owner document storage shares the same policy', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'ipbs-storage-'));
      try {
        const storage = new DocumentStorageService({ get: () => dir } as never, h.app.get(UploadPolicyService));
        await setCfg('platform.upload_max_mb', 0.1);
        const file = (buffer: Buffer) => ({ buffer, size: buffer.length, mimetype: 'application/pdf' });
        await expect(storage.save('owner-1', file(pdf(150_000)))).rejects.toBeInstanceOf(PayloadTooLargeException);
        const saved = await storage.save('owner-1', file(pdf(10_000)));
        expect(saved.storagePath).toMatch(/^owner-1\/[0-9a-f]{48}\.pdf$/);
        await storage.remove(saved.storagePath);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
