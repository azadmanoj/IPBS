import { PostingService } from '../src/finance/posting.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { IntegrationRegistry } from '../src/integrations/integration.registry';
import { Fixture, Harness, TestUser, boot, holdAndBook, resetAndSeed } from './helpers/harness';
import { makeFinanceKit } from './commission.helpers';

/** Phase 6 – regressions for defects found during the audit (counter-refund recovery, payment allocation, provider failure handling). */
describe('Phase 6 regressions', () => {
  let h: Harness;
  let fx: Fixture;
  let f: ReturnType<typeof makeFinanceKit>;
  let admin: TestUser;
  const prisma = () => h.prisma;

  beforeAll(async () => {
    h = await boot();
  });
  afterAll(() => h.close());
  afterEach(() => jest.restoreAllMocks());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    f = makeFinanceKit(h, fx);
    f.k.engine().invalidateAll();
    ({ admin } = await f.k.baseUsers(fx));
  });

  /** A counter-paid, confirmed booking with a refund row in the requested state. */
  const counterRefund = async (code: string, status: 'PENDING' | 'FAILED', amount: number) => {
    const w = await f.ownerWithTrip(code);
    await f.seedAgreement(w.owner.id, [{ label: '10% commission', rate: 10 }]);
    const booking = await holdAndBook(f.k.api, w.fx2, fx.customer, ['L1']);
    const b = await prisma().booking.findUniqueOrThrow({ where: { id: booking.id } });
    await prisma().booking.update({ where: { id: b.id }, data: { status: 'CONFIRMED', confirmedAt: new Date(), amountPaid: b.totalAmount } });
    const payment = await prisma().payment.create({ data: { bookingId: b.id, provider: 'offline', providerOrderId: `offline_${b.id}`, amount: b.totalAmount, status: 'SUCCESS', paidAt: new Date(), method: 'CASH' } });
    const refund = await prisma().refund.create({ data: { bookingId: b.id, paymentId: payment.id, amount, status, reason: 'Counter refund', failureReason: status === 'FAILED' ? 'legacy failure' : null } as never });
    return { b, payment, refund };
  };

  describe('settling a failed counter refund', () => {
    it('settles a FAILED counter refund once, posts the reversal and clears the failure reason', async () => {
      const { refund } = await counterRefund('P6R-1', 'FAILED', 100);
      const res = await f.k.api.post(`/admin/refunds/${refund.id}/settle-manual`, admin.token, { reference: 'Cash receipt 7' });
      expect(res.status).toBe(200);
      const after = await prisma().refund.findUniqueOrThrow({ where: { id: refund.id } });
      expect(after).toMatchObject({ status: 'PROCESSED', failureReason: null });
      await f.waitRefund(refund.id);
      const txns = await f.txns({ refundId: refund.id, kind: 'REFUND' });
      expect(txns).toHaveLength(1);
      expect((await f.k.api.post(`/admin/refunds/${refund.id}/settle-manual`, admin.token, { reference: 'Cash receipt 7' })).body.error.code).toBe('REFUND_NOT_PENDING');
    });

    it('simultaneous settle attempts succeed exactly once', async () => {
      const { refund } = await counterRefund('P6R-2', 'FAILED', 100);
      const results = await Promise.all(Array.from({ length: 5 }, () => f.k.api.post(`/admin/refunds/${refund.id}/settle-manual`, admin.token, { reference: 'Cash receipt 8' })));
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.filter((r) => r.status !== 200).every((r) => r.status === 409)).toBe(true);
      expect(await prisma().refund.count({ where: { id: refund.id, status: 'PROCESSED' } })).toBe(1);
    });

    it('refuses a FAILED refund that other refunds already cover (never refunds more than was paid)', async () => {
      const { b, payment, refund } = await counterRefund('P6R-3', 'FAILED', 100);
      await prisma().refund.create({ data: { bookingId: b.id, paymentId: payment.id, amount: payment.amount, status: 'PROCESSED', reason: 'Full refund', processedAt: new Date() } as never });
      const res = await f.k.api.post(`/admin/refunds/${refund.id}/settle-manual`, admin.token, { reference: 'Cash receipt 9' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('REFUND_EXCEEDS_REFUNDABLE');
      expect((await prisma().refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe('FAILED');
    });

    it('still refuses refunds that are already PROCESSED', async () => {
      const { refund } = await counterRefund('P6R-4', 'PENDING', 50);
      await prisma().refund.update({ where: { id: refund.id }, data: { status: 'PROCESSED', processedAt: new Date() } });
      expect((await f.k.api.post(`/admin/refunds/${refund.id}/settle-manual`, admin.token, { reference: 'Cash receipt 10' })).body.error.code).toBe('REFUND_NOT_PENDING');
    });
  });

  describe('payment allocation (shared by posting and reconciliation)', () => {
    const pay = (id: string, amount: number, paidAt: number, status = 'SUCCESS') => ({ id, amount: { toNumber: () => amount, toString: () => String(amount) }, status, paidAt: new Date(paidAt), createdAt: new Date(paidAt) });

    it('allocates the earliest payments up to the booking total and skips duplicates and unpaid rows', async () => {
      const payments = [pay('c', 500, 3000), pay('a', 500, 1000), pay('b', 500, 2000, 'FAILED')] as never[];
      const out = PostingService.allocate({ totalAmount: { toNumber: () => 500, toString: () => '500' } as never, payments });
      expect(out.map((o) => o.payment.id)).toEqual(['a']);
      expect(out[0].first).toBe(true);
    });
  });

  describe('provider failure handling', () => {
    it('a failing e-mail, SMS or WhatsApp provider never throws into the business flow', async () => {
      const registry = h.app.get(IntegrationRegistry);
      const boom = { send: async () => { throw new Error('provider down'); } };
      jest.spyOn(registry, 'resolve').mockResolvedValue({ adapter: boom, isFallback: false, provider: null } as never);
      const notifications = h.app.get(NotificationsService);
      await expect(notifications.sendEmail('a@b.test', 's', 'b')).resolves.toBe(false);
      await expect(notifications.sendSms('9000000000', 'b')).resolves.toBe(false);
      await expect(notifications.sendWhatsApp('9000000000', 'b')).resolves.toBe(false);
    });

    it('the reconciliation summary reports its detail cap so a truncated list is never mistaken for a complete one', async () => {
      const res = await f.k.api.get('/admin/finance/reconciliation', admin.token);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ truncated: false, detailLimit: 200 });
    });
  });
});
