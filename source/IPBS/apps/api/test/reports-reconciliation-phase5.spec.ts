import { Fixture, Harness, TestUser, boot, createOrder, holdAndBook, resetAndSeed } from './helpers/harness';
import { makeFinanceKit } from './commission.helpers';

/** Phase 5 – financial reports with exports, reconciliation exceptions and the controlled adjustment workflow. */
describe('Financial reports and reconciliation (Phase 5)', () => {
  let h: Harness;
  let fx: Fixture;
  let f: ReturnType<typeof makeFinanceKit>;
  let admin: TestUser;
  let approver: TestUser;
  const prisma = () => h.prisma;
  const api = () => f.k.api;
  const ymd = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    h = await boot();
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    f = makeFinanceKit(h, fx);
    f.k.engine().invalidateAll();
    ({ admin, approver } = await f.k.baseUsers(fx));
    await f.k.setCfg('tax.rules', [{ code: 'GST', name: 'GST', percent: 18, appliesTo: 'FARE' }]);
    await f.k.setCfg('settlement.hold_days', 0);
  });

  const owner = async (code: string, seats: Array<'L1' | 'L2'> = ['L1']) => {
    const w = await f.ownerWithTrip(code);
    await f.seedAgreement(w.owner.id, [{ label: '10% commission', rate: 10, taxCodes: ['GST'] }]);
    await prisma().ownerBankAccount.create({
      data: { ownerId: w.owner.id, accountHolderName: `${code} Travels`, bankName: 'Test Bank', accountNumberEnc: 'enc', accountLast4: '6789', isPrimary: true, ifscOrSwift: 'TEST0001234', verificationStatus: 'VERIFIED' },
    });
    const { booking } = await f.bookAndPay(w.fx2, fx.customer, seats);
    const payment = await prisma().payment.findFirstOrThrow({ where: { bookingId: booking.id, status: 'SUCCESS' } });
    return { ...w, booking, payment };
  };
  const report = (token: string, name: string, query: Record<string, string> = {}) => api().get(`/admin/reports/financial/${name}`, token, { from: ymd(-2), to: ymd(1), ...query });
  const scan = (body: object = {}) => api().post('/admin/reconciliation/scan', admin.token, body);
  const exceptions = (where: Record<string, unknown> = {}) => prisma().reconciliationException.findMany({ where, orderBy: { firstSeenAt: 'asc' } });

  // ───────────────────────── Reports ─────────────────────────

  describe('reports', () => {
    it('revenue, commission, payables, refunds and occupancy come from the stored records', async () => {
      const A = await owner('RP-A', ['L1', 'L2']);
      const B = await owner('RP-B');
      const total = Number((await prisma().booking.findUniqueOrThrow({ where: { id: A.booking.id } })).totalAmount);

      const trends = await report(admin.token, 'revenue-trends', { ownerId: A.owner.id });
      expect(trends.status).toBe(200);
      expect(trends.body.data).toEqual([expect.objectContaining({ bookings: 1, seatsSold: 2, cancellations: 0, grossRevenue: total, refunds: 0, netRevenue: total })]);
      const all = await report(admin.token, 'revenue-trends');
      expect(all.body.data.reduce((n: number, r: { bookings: number }) => n + r.bookings, 0)).toBe(2);

      const commission = await report(admin.token, 'commission', { ownerId: A.owner.id });
      const row = commission.body.data[0];
      expect(row.ownerCode).toBe(A.owner.code);
      expect(row.commission).toBeGreaterThan(0);
      expect(row.platformEarnings).toBeCloseTo(row.commission + row.otherFees, 2);
      expect(row.taxOnCommission).toBeGreaterThan(0);

      const payables = await report(admin.token, 'owner-payables');
      const ledgerSum = async (ownerId: string) => Number((await prisma().ownerLedger.aggregate({ where: { ownerId }, _sum: { amount: true } }))._sum.amount ?? 0);
      for (const w of [A, B]) {
        const p = payables.body.data.find((r: { ownerCode: string }) => r.ownerCode === w.owner.code);
        expect(p.balance).toBeCloseTo(await ledgerSum(w.owner.id), 2);
        expect(p.held + p.eligible + p.pendingApproval + p.approvedPayable).toBeCloseTo(p.balance, 2);
      }

      const occ = await report(admin.token, 'occupancy', { ownerId: A.owner.id, from: ymd(0), to: ymd(10) });
      expect(occ.body.data[0]).toMatchObject({ seatsBooked: 2 });
      const byRoute = await report(admin.token, 'occupancy', { groupBy: 'route', from: ymd(0), to: ymd(10) });
      expect(byRoute.body.data[0].seatsBooked).toBe(3);
    });

    it('refunds and cancellations are reported on their own dates', async () => {
      const A = await owner('RP-C', ['L1', 'L2']);
      const req = await api().post('/admin/refund-requests', admin.token, { bookingId: A.booking.id, amount: 100, reason: 'Goodwill refund' });
      await api().post(`/admin/refund-requests/${req.body.data.id}/approve`, approver.token, {});
      const cancel = await api().post(`/admin/bookings/${A.booking.id}/cancel`, admin.token, {});
      expect([200, 201]).toContain(cancel.status);

      const summary = await report(admin.token, 'refunds', { ownerId: A.owner.id });
      const sum = summary.body.data.reduce((n: number, r: { processed: number }) => n + r.processed, 0);
      const refunds = await prisma().refund.findMany({ where: { bookingId: A.booking.id, status: 'PROCESSED' } });
      expect(sum).toBeCloseTo(refunds.reduce((n, r) => n + Number(r.amount), 0), 2);
      expect(summary.body.data.reduce((n: number, r: { cancellations: number }) => n + r.cancellations, 0)).toBe(1);

      const details = await report(admin.token, 'refund-details', { ownerId: A.owner.id });
      expect(details.body.data.map((r: { source: string }) => r.source).sort()).toEqual(expect.arrayContaining(['AUTOMATIC', 'REFUND_REQUEST']));
      const trends = await report(admin.token, 'revenue-trends', { ownerId: A.owner.id });
      expect(trends.body.data[0].netRevenue).toBeCloseTo(trends.body.data[0].grossRevenue - sum, 2);
    });

    it('filters by owner, route and bus', async () => {
      const A = await owner('RP-D');
      const B = await owner('RP-E');
      const onlyA = await report(admin.token, 'revenue-trends', { busId: A.bus.id });
      expect(onlyA.body.data.reduce((n: number, r: { bookings: number }) => n + r.bookings, 0)).toBe(1);
      const noRoute = await report(admin.token, 'revenue-trends', { routeId: '00000000-0000-4000-8000-000000000000' });
      expect(noRoute.body.data).toEqual([]);
      const commissionB = await report(admin.token, 'commission', { ownerId: B.owner.id, busId: B.bus.id });
      expect(commissionB.body.data.map((r: { ownerCode: string }) => r.ownerCode)).toEqual([B.owner.code]);
      const wrongBus = await report(admin.token, 'commission', { ownerId: B.owner.id, busId: A.bus.id });
      expect(wrongBus.body.data).toEqual([]);
    });

    it('settlement history lists settlements with their payout reference', async () => {
      const A = await owner('RP-F');
      const s = await api().post('/admin/finance/settlements', admin.token, { ownerId: A.owner.id, periodStart: ymd(-3), periodEnd: ymd(1) });
      const id = s.body.data.id as string;
      await api().post(`/admin/finance/settlements/${id}/submit`, admin.token, {});
      await api().post(`/admin/finance/settlements/${id}/approve`, approver.token, {});
      const p = await api().post(`/admin/finance/settlements/${id}/payouts`, admin.token, { method: 'IMPS' });
      await api().post(`/admin/finance/settlements/payouts/${p.body.data.id}/confirm`, approver.token, { reference: 'UTR-RP-F-1' });
      const res = await report(admin.token, 'settlements', { ownerId: A.owner.id });
      expect(res.body.data[0]).toMatchObject({ status: 'PAID', paymentReference: 'UTR-RP-F-1', payoutMethod: 'IMPS', netPayable: s.body.data.netPayable });
    });

    it('exports CSV and Excel with the same rows, and only to users who may export', async () => {
      const A = await owner('RP-G');
      const json = await report(admin.token, 'commission', { ownerId: A.owner.id });
      const csv = await api().binary(`/admin/reports/financial/commission?ownerId=${A.owner.id}&from=${ymd(-2)}&to=${ymd(1)}&format=csv`, admin.token);
      expect(csv.status).toBe(200);
      const lines = csv.body.toString('utf8').trim().split('\n');
      expect(lines[0]).toBe(Object.keys(json.body.data[0]).join(','));
      expect(lines).toHaveLength(json.body.data.length + 1);
      const xlsx = await api().binary(`/admin/reports/financial/commission?ownerId=${A.owner.id}&format=xlsx`, admin.token);
      expect(xlsx.status).toBe(200);
      expect(xlsx.body.subarray(0, 2).toString()).toBe('PK');

      const viewer = await f.k.customPlatformUser('FinViewer', ['reports.financial']);
      expect((await report(viewer.token, 'commission')).status).toBe(200);
      expect((await api().binary('/admin/reports/financial/commission?format=csv', viewer.token)).status).toBe(403);
      expect((await api().binary('/admin/reports/financial/commission?format=xlsx', viewer.token)).status).toBe(403);
      const nobody = await f.k.customPlatformUser('NoReports', ['dashboard.view']);
      expect((await report(nobody.token, 'commission')).status).toBe(403);
      expect((await report(nobody.token, 'owner-payables')).status).toBe(403);
    });

    it('owners get exactly their own figures from every report and export', async () => {
      const A = await owner('RP-H');
      const B = await owner('RP-I');
      const ownerA = await f.k.staff('BUS_OWNER', 'owner.rph@test.ipbs.dev', A.owner.id);
      for (const name of ['revenue-trends', 'commission', 'owner-payables', 'refunds', 'refund-details', 'occupancy', 'expenses-pnl', 'settlements']) {
        const own = await report(ownerA.token, name, { from: ymd(-2), to: ymd(10) });
        expect(own.status).toBe(200);
        const text = JSON.stringify(own.body.data);
        expect(text).not.toContain(B.owner.code);
        expect(text).not.toContain(B.owner.displayName);
        expect((await report(ownerA.token, name, { ownerId: B.owner.id })).status).toBe(403);
      }
      const payables = await report(ownerA.token, 'owner-payables');
      expect(payables.body.data.map((r: { ownerCode: string }) => r.ownerCode)).toEqual([A.owner.code]);
      const csv = await api().binary('/admin/reports/financial/commission?format=csv', ownerA.token);
      expect(csv.status).toBe(200);
      expect(csv.body.toString('utf8')).not.toContain(B.owner.code);
      expect((await api().binary(`/admin/reports/financial/commission?format=csv&ownerId=${B.owner.id}`, ownerA.token)).status).toBe(403);
    });
  });

  // ───────────────────────── Reconciliation ─────────────────────────

  describe('reconciliation exceptions', () => {
    it('a clean owner has no exceptions, and the scan is repeatable', async () => {
      const A = await owner('RC-A');
      const first = await scan({ ownerId: A.owner.id });
      expect(first.status).toBe(200);
      expect(first.body.data).toMatchObject({ detected: 0, opened: 0 });
      expect(await exceptions({ ownerId: A.owner.id })).toHaveLength(0);
    });

    it('flags missing, duplicate and inconsistent records and clears them once they agree again', async () => {
      const A = await owner('RC-B');
      const B = await owner('RC-C');

      // 1. a payment that was started and never completed or failed
      const stale = await holdAndBook(api(), B.fx2, fx.customer, ['L2']);
      const order = await createOrder(api(), fx.customer, stale.id);
      await prisma().payment.update({ where: { providerOrderId: order.orderId }, data: { createdAt: new Date(Date.now() - 100 * 3_600_000) } });
      // 2. money received, booking never confirmed, nothing refunded
      const lost = await holdAndBook(api(), B.fx2, fx.customer, ['L3']);
      const lostBooking = await prisma().booking.findUniqueOrThrow({ where: { id: lost.id } });
      await prisma().payment.create({ data: { bookingId: lost.id, provider: 'mock', providerOrderId: 'order_lost_1', providerPaymentId: 'pay_lost_1', amount: lostBooking.totalAmount, status: 'SUCCESS', paidAt: new Date() } });
      // 3. a second successful payment for an already paid booking, not refunded
      await prisma().payment.create({ data: { bookingId: A.booking.id, provider: 'mock', providerOrderId: 'order_dup_1', providerPaymentId: 'pay_dup_1', amount: A.payment.amount, status: 'SUCCESS', paidAt: new Date() } });
      // 4. a settlement marked paid with no payout record
      const settlement = await prisma().ownerSettlement.create({
        data: { ownerId: A.owner.id, periodStart: new Date(Date.now() - 86_400_000), periodEnd: new Date(), currency: 'INR', grossCollections: 0, commission: 0, taxes: 0, refunds: 0, expensesDeducted: 0, adjustments: 0, netPayable: 10, status: 'PAID', frequency: 'WEEKLY', idempotencyKey: 'rc-fake-1' },
      });

      const res = await scan();
      expect(res.status).toBe(200);
      const kinds = (await exceptions()).map((e) => e.kind);
      expect(kinds).toEqual(expect.arrayContaining(['PAYMENT_NEVER_CONFIRMED', 'PAID_BOOKING_NOT_CONFIRMED', 'DUPLICATE_PAYMENT', 'SETTLEMENT_PAID_WITHOUT_PAYOUT', 'SETTLEMENT_TOTAL_MISMATCH']));
      expect((await exceptions({ kind: 'DUPLICATE_PAYMENT' }))[0]).toMatchObject({ bookingId: A.booking.id, ownerId: A.owner.id, severity: 'HIGH' });
      expect(Number((await exceptions({ kind: 'DUPLICATE_PAYMENT' }))[0].expectedAmount)).toBe(Number(A.payment.amount));

      // the same problems scanned again are not duplicated
      const before = await prisma().reconciliationException.count();
      expect((await scan()).body.data.opened).toBe(0);
      expect(await prisma().reconciliationException.count()).toBe(before);

      // listing is owner-isolated, filterable and summarised
      const list = await api().get('/admin/reconciliation/exceptions', admin.token, { kind: 'DUPLICATE_PAYMENT', status: 'OPEN' });
      expect(list.body.data).toHaveLength(1);
      expect(list.body.meta.summary.OPEN).toBeGreaterThan(3);

      // refunding the duplicate payment makes the records agree: the exception clears itself
      const { RefundsService } = await import('../src/payments/refunds.service');
      await h.app.get(RefundsService).issue({ paymentId: (await prisma().payment.findFirstOrThrow({ where: { providerOrderId: 'order_dup_1' } })).id, amountPaise: Math.round(Number(A.payment.amount) * 100), reason: 'Duplicate payment', key: 'rc:dup' });
      await scan();
      const dup = (await exceptions({ kind: 'DUPLICATE_PAYMENT' }))[0];
      expect(dup).toMatchObject({ status: 'RESOLVED', autoResolved: true });
      void settlement;
    });

    it('missing ledger postings are found, repaired idempotently and the exception clears', async () => {
      const w = await f.ownerWithTrip('RC-D');
      await f.seedAgreement(w.owner.id, [{ label: '10% commission', rate: 10 }]);
      const booking = await holdAndBook(api(), w.fx2, fx.customer, ['L1']);
      const b = await prisma().booking.findUniqueOrThrow({ where: { id: booking.id } });
      // confirmed and paid, but the event that posts it was lost
      await prisma().booking.update({ where: { id: b.id }, data: { status: 'CONFIRMED', confirmedAt: new Date(), amountPaid: b.totalAmount } });
      const payment = await prisma().payment.create({ data: { bookingId: b.id, provider: 'mock', providerOrderId: 'order_np_1', providerPaymentId: 'pay_np_1', amount: b.totalAmount, status: 'SUCCESS', paidAt: new Date(Date.now() - 600_000) } });

      await scan({ ownerId: w.owner.id });
      const ex = await exceptions({ kind: 'PAYMENT_NOT_POSTED' });
      expect(ex).toHaveLength(1);
      expect(ex[0]).toMatchObject({ paymentId: payment.id, ownerId: w.owner.id });

      const repair = await api().post('/admin/reconciliation/repair', admin.token, { ownerId: w.owner.id });
      expect(repair.status).toBe(200);
      expect(repair.body.data.repaired.collections).toBe(1);
      expect(await prisma().financialTransaction.count({ where: { bookingId: b.id, kind: 'TICKET_COLLECTION' } })).toBe(1);
      expect((await exceptions({ kind: 'PAYMENT_NOT_POSTED' }))[0]).toMatchObject({ status: 'RESOLVED', autoResolved: true });
      // running repair again changes nothing
      const again = await api().post('/admin/reconciliation/repair', admin.token, { ownerId: w.owner.id });
      expect(again.body.data.repaired.collections).toBe(0);
      expect(await prisma().financialTransaction.count({ where: { bookingId: b.id, kind: 'TICKET_COLLECTION' } })).toBe(1);
    });

    it('summarises pre-finalisation (LEGACY) bookings in one exception per owner instead of flooding the list', async () => {
      const w = await f.ownerWithTrip('RC-F');
      await f.seedAgreement(w.owner.id, [{ label: '10% commission', rate: 10 }]);
      for (const [i, seat] of (['L1', 'L2'] as const).entries()) {
        const booking = await holdAndBook(api(), w.fx2, fx.customer, [seat]);
        const b = await prisma().booking.findUniqueOrThrow({ where: { id: booking.id } });
        await prisma().booking.update({ where: { id: b.id }, data: { status: 'CONFIRMED', confirmedAt: new Date() } });
        const payment = await prisma().payment.create({ data: { bookingId: b.id, provider: 'mock', providerOrderId: `order_legacy_${i}`, providerPaymentId: `pay_legacy_${i}`, amount: b.totalAmount, status: 'SUCCESS', paidAt: new Date(Date.now() - 600_000) } });
        await prisma().financialPosting.create({ data: { sourceKey: `payment:${payment.id}:collection`, kind: 'COLLECTION', status: 'LEGACY', ownerId: w.owner.id, bookingId: b.id, paymentId: payment.id } });
      }
      await scan({ ownerId: w.owner.id });
      const rows = await exceptions({ ownerId: w.owner.id });
      expect(rows.map((r) => r.kind)).toEqual(['LEGACY_UNPOSTED_COLLECTIONS']);
      expect(rows[0]).toMatchObject({ severity: 'LOW', details: { bookings: 2 } });
      expect(await prisma().financialTransaction.count({ where: { ownerId: w.owner.id } })).toBe(0); // nothing was posted automatically
    });

    it('compares recent payments with the gateway when asked', async () => {
      const A = await owner('RC-E');
      const { MockPaymentGateway } = await import('../src/integrations/adapters/mock-payment.gateway');
      const spy = jest.spyOn(MockPaymentGateway.prototype, 'fetchPayment').mockResolvedValue({ id: 'pay', orderId: A.payment.providerOrderId, amountPaise: 1, status: 'captured', raw: {} });
      await scan({ ownerId: A.owner.id });
      expect(await exceptions({ kind: 'PAYMENT_PROVIDER_MISMATCH' })).toHaveLength(0); // not asked
      await scan({ ownerId: A.owner.id, provider: true });
      const [ex] = await exceptions({ kind: 'PAYMENT_PROVIDER_MISMATCH' });
      expect(ex).toMatchObject({ paymentId: A.payment.id, severity: 'HIGH' });
      spy.mockRestore();
    });
  });

  // ───────────────────────── Controlled adjustments ─────────────────────────

  describe('adjustment workflow', () => {
    const duplicateException = async (A: Awaited<ReturnType<typeof owner>>) => {
      await prisma().payment.create({ data: { bookingId: A.booking.id, provider: 'mock', providerOrderId: `order_dup_${Math.random().toString(36).slice(2, 8)}`, amount: A.payment.amount, status: 'SUCCESS', paidAt: new Date() } });
      await scan({ ownerId: A.owner.id });
      return (await exceptions({ kind: 'DUPLICATE_PAYMENT' }))[0];
    };
    const ownerBalance = async (ownerId: string) => Math.round(Number((await prisma().ownerLedger.aggregate({ where: { ownerId }, _sum: { amount: true } }))._sum.amount ?? 0) * 100);

    it('direct adjustments are disabled; a request needs an independent approver and posts a balanced adjustment', async () => {
      const A = await owner('AD-A');
      const ex = await duplicateException(A);
      expect((await api().post('/admin/finance/adjustments', admin.token, { ownerId: A.owner.id, direction: 'CREDIT_OWNER', amount: 10, reason: 'Direct attempt for testing' })).body.error.code).toBe('DIRECT_ADJUSTMENT_DISABLED');

      const req = await api().post('/admin/reconciliation/adjustment-requests', admin.token, { exceptionId: ex.id, direction: 'DEBIT_OWNER', amount: 25.5, reason: 'Customer double-charged; recover from owner' });
      expect(req.status).toBe(201);
      expect(req.body.data).toMatchObject({ status: 'PENDING_APPROVAL', ownerId: A.owner.id, bookingId: A.booking.id });
      expect((await exceptions({ id: ex.id }))[0].status).toBe('ADJUSTMENT_PENDING');
      const before = await ownerBalance(A.owner.id);
      expect(await prisma().financialTransaction.count({ where: { kind: 'ADJUSTMENT' } })).toBe(0); // nothing posted yet

      const self = await api().post(`/admin/reconciliation/adjustment-requests/${req.body.data.id}/approve`, admin.token, {});
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');

      const ok = await api().post(`/admin/reconciliation/adjustment-requests/${req.body.data.id}/approve`, approver.token, { note: 'Verified with gateway' });
      expect(ok.status).toBe(200);
      expect(ok.body.data).toMatchObject({ status: 'POSTED' });
      const [txn] = await f.txns({ kind: 'ADJUSTMENT', ownerId: A.owner.id });
      expect(f.balanced(txn)).toBe(true);
      expect(await ownerBalance(A.owner.id)).toBe(before - 2550);
      expect(ok.body.data.transactionId).toBe(txn.id);
      expect((await exceptions({ id: ex.id }))[0]).toMatchObject({ status: 'RESOLVED' });
      // a decided request cannot be decided again; approving twice posts once
      expect((await api().post(`/admin/reconciliation/adjustment-requests/${req.body.data.id}/approve`, approver.token, {})).status).toBe(409);
      expect(await prisma().financialTransaction.count({ where: { kind: 'ADJUSTMENT', ownerId: A.owner.id } })).toBe(1);
    });

    it('concurrent approvals post the adjustment once', async () => {
      const A = await owner('AD-B');
      const req = await api().post('/admin/reconciliation/adjustment-requests', admin.token, { ownerId: A.owner.id, direction: 'CREDIT_OWNER', amount: 40, reason: 'Goodwill credit agreed with owner' });
      const results = await Promise.all(Array.from({ length: 4 }, () => api().post(`/admin/reconciliation/adjustment-requests/${req.body.data.id}/approve`, approver.token, {})));
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(await prisma().financialTransaction.count({ where: { kind: 'ADJUSTMENT', ownerId: A.owner.id } })).toBe(1);
    });

    it('a rejected request reopens the exception and posts nothing', async () => {
      const A = await owner('AD-C');
      const ex = await duplicateException(A);
      const req = await api().post('/admin/reconciliation/adjustment-requests', admin.token, { exceptionId: ex.id, direction: 'CREDIT_OWNER', amount: 5, reason: 'Probably the wrong thing to do' });
      const rej = await api().post(`/admin/reconciliation/adjustment-requests/${req.body.data.id}/reject`, approver.token, { note: 'Refund the customer instead' });
      expect(rej.body.data.status).toBe('REJECTED');
      expect((await exceptions({ id: ex.id }))[0].status).toBe('OPEN');
      expect(await prisma().financialTransaction.count({ where: { kind: 'ADJUSTMENT' } })).toBe(0);
    });

    it('an adjustment needs an owner, a reason and a sensible amount; owners cannot use the workflow', async () => {
      const A = await owner('AD-D');
      expect((await api().post('/admin/reconciliation/adjustment-requests', admin.token, { direction: 'CREDIT_OWNER', amount: 5, reason: 'No owner given at all' })).status).toBe(422);
      expect((await api().post('/admin/reconciliation/adjustment-requests', admin.token, { ownerId: A.owner.id, direction: 'CREDIT_OWNER', amount: 0, reason: 'Zero amount is meaningless' })).status).toBe(400);
      expect((await api().post('/admin/reconciliation/adjustment-requests', admin.token, { ownerId: A.owner.id, direction: 'CREDIT_OWNER', amount: 5, reason: 'short' })).status).toBe(400);
      const ownerA = await f.k.staff('BUS_OWNER', 'owner.ada@test.ipbs.dev', A.owner.id);
      for (const [method, path] of [['get', '/admin/reconciliation/exceptions'], ['get', '/admin/reconciliation/adjustment-requests'], ['post', '/admin/reconciliation/scan'], ['post', '/admin/reconciliation/repair']] as const) {
        expect((await api().call(method, path, { token: ownerA.token, body: {} })).status).toBe(403);
      }
      expect((await api().post('/admin/reconciliation/adjustment-requests', ownerA.token, { ownerId: A.owner.id, direction: 'CREDIT_OWNER', amount: 5, reason: 'Owner crediting themselves' })).status).toBe(403);
    });

    it('waiving an exception needs the approval permission and a documented reason', async () => {
      const A = await owner('AD-E');
      const ex = await duplicateException(A);
      const viewer = await f.k.customPlatformUser('ReconViewer', ['reconciliation.view', 'reconciliation.manage']);
      expect((await api().post(`/admin/reconciliation/exceptions/${ex.id}/waive`, viewer.token, { note: 'Accepted by finance after review' })).status).toBe(403);
      expect((await api().post(`/admin/reconciliation/exceptions/${ex.id}/waive`, admin.token, { note: 'short' })).status).toBe(400);
      const ok = await api().post(`/admin/reconciliation/exceptions/${ex.id}/waive`, admin.token, { note: 'Accepted by finance after review' });
      expect(ok.status).toBe(200);
      expect(ok.body.data).toMatchObject({ status: 'WAIVED', resolutionNote: 'Accepted by finance after review' });
      // a waived exception stays waived when the scan sees it again
      await scan({ ownerId: A.owner.id });
      expect((await exceptions({ id: ex.id }))[0].status).toBe('WAIVED');
      expect((await f.k.audits({ entityId: ex.id })).map((a) => a.action)).toContain('RECONCILIATION_EXCEPTION_WAIVED');
    });

    it('exports exceptions only with reports.export', async () => {
      const A = await owner('AD-F');
      await duplicateException(A);
      const csv = await api().binary('/admin/reconciliation/exceptions?format=csv', admin.token);
      expect(csv.status).toBe(200);
      expect(csv.body.toString('utf8')).toContain('DUPLICATE_PAYMENT');
      const viewer = await f.k.customPlatformUser('ReconOnly', ['reconciliation.view']);
      expect((await api().get('/admin/reconciliation/exceptions', viewer.token)).status).toBe(200);
      expect((await api().binary('/admin/reconciliation/exceptions?format=xlsx', viewer.token)).status).toBe(403);
    });
  });
});
