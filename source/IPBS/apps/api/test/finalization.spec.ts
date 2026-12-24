import { Fixture, Harness, TestUser, boot, createOrder, holdAndBook, mockComplete, resetAndSeed } from './helpers/harness';
import { FinalizationService } from '../src/finance/finalization.service';
import { PostingService } from '../src/finance/posting.service';
import { ProfitShareBilling, completedPeriods } from '../src/finance/profit-share-billing.service';
import { ReconciliationService } from '../src/finance/reconciliation.service';
import { SubscriptionBilling } from '../src/finance/subscription-billing.service';
import { Comp, dayOffset, makeFinanceKit } from './commission.helpers';
import { agreementBody } from './owners.helpers';

const memoTag = (m: string | null) => (m ?? '').split(':')[0].trim();

describe('Financial finalisation & ledger (Phase 1B)', () => {
  let h: Harness;
  let fx: Fixture;
  let f: ReturnType<typeof makeFinanceKit>;
  let admin: TestUser;
  let approver: TestUser;
  const prisma = () => h.prisma;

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
  });

  const ten: Comp[] = [{ label: '10% commission', rate: 10, taxCodes: ['GST'] }];
  const world = async (code: string, comps: Comp[] | null = ten) => {
    const w = await f.ownerWithTrip(code);
    const agreement = comps ? await f.seedAgreement(w.owner.id, comps) : null;
    return { ...w, agreement };
  };
  const customer = () => fx.customer;

  /** Net of a tagged account over a set of transactions, in paise (credit positive). */
  const net = (txns: Array<{ lines: Array<{ account: string; direction: string; amount: unknown; memo: string | null }> }>, account: string, tag: string) =>
    txns.flatMap((t) => t.lines).filter((l) => l.account === account && memoTag(l.memo) === tag).reduce((n, l) => n + (l.direction === 'CREDIT' ? 1 : -1) * Math.round(Number(l.amount) * 100), 0);

  const bookingOf = (id: string) => prisma().booking.findUniqueOrThrow({ where: { id } });
  const refundOf = async (bookingId: string) => {
    for (let i = 0; i < 100; i++) {
      const r = await prisma().refund.findFirst({ where: { bookingId, status: 'PROCESSED' }, orderBy: { createdAt: 'desc' } });
      if (r) return r;
      await new Promise((res) => setTimeout(res, 50));
    }
    throw new Error('no processed refund');
  };
  const adminCancel = (id: string, body: object = {}) => f.k.api.post(`/admin/bookings/${id}/cancel`, admin.token, body);

  // ───────────────────────── Collections ─────────────────────────

  describe('collection posting', () => {
    it('posts a balanced collection using the approved agreement and stores an immutable snapshot', async () => {
      const w = await world('POST-1');
      const { booking, posting } = await f.bookAndPay(w.fx2, customer());
      expect(posting.status).toBe('POSTED');

      const [txn] = await f.txns({ bookingId: booking.id, kind: 'TICKET_COLLECTION' });
      expect(txn).toBeTruthy();
      expect(f.balanced(txn)).toBe(true);
      expect(txn).toMatchObject({ ownerId: w.owner.id, busId: w.bus.id, tripId: w.trip.id, bookingId: booking.id });

      const b = await bookingOf(booking.id);
      const fare = Number(b.baseFare);
      const commission = Math.round(fare * 10) / 100;
      expect(net([txn], 'PLATFORM_REVENUE', 'COMMISSION')).toBe(Math.round(commission * 100));
      expect(net([txn], 'TAX_PAYABLE', 'COMMISSION_TAX')).toBe(Math.round(commission * 18));

      const snap = txn.snapshot as any;
      expect(snap.agreement).toEqual({ agreementId: w.agreement!.id, versionId: w.agreement!.versions[0].id });
      expect(snap.commissionResult.total).toBe(commission);
      expect(snap.commissionResult.snapshot.inputs.bookingTotal).toBe(Number(b.totalAmount));
      expect(snap.commissionResult.snapshot.agreement).toMatchObject({ version: 1, matchedScope: 'OWNER' });
    });

    it('keeps booking, payment and finalisation statuses distinct (visible on the admin booking)', async () => {
      const w = await world('POST-2');
      const { booking } = await f.bookAndPay(w.fx2, customer());
      const res = await f.k.api.get(`/admin/bookings/${booking.id}`, admin.token);
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('CONFIRMED');
      expect(res.body.data.financial.status).toBe('POSTED');
      expect(res.body.data.financial.postings[0]).toMatchObject({ kind: 'COLLECTION', status: 'POSTED' });
    });

    it('reports NONE for a booking that has not been paid', async () => {
      const w = await world('POST-3');
      const b = await holdAndBook(f.k.api, w.fx2, customer(), ['L1']);
      const res = await f.k.api.get(`/admin/bookings/${b.id}`, admin.token);
      expect(res.body.data.financial.status).toBe('NONE');
    });

    it('treats an explicitly approved 0% agreement as valid: posts with no commission lines', async () => {
      const w = await world('ZERO', [{ rate: 0 }]);
      const { booking, posting } = await f.bookAndPay(w.fx2, customer());
      expect(posting.status).toBe('POSTED');
      const [txn] = await f.txns({ bookingId: booking.id, kind: 'TICKET_COLLECTION' });
      expect(net([txn], 'PLATFORM_REVENUE', 'COMMISSION')).toBe(0);
      expect((txn.snapshot as any).commissionResult.lines[0].rateApplied).toBe(0);
    });

    it('uses the platform owner\'s seeded explicit 0% agreement for platform buses', async () => {
      const { posting } = await f.bookAndPay(fx, customer());
      expect(posting.status).toBe('POSTED');
    });

    it('applies the fixed-per-ticket model to a multi-seat booking', async () => {
      const w = await world('FIXED', [{ type: 'FIXED_PER_TICKET', basis: 'FIXED', rate: null, amount: 30, frequency: 'PER_TICKET' }]);
      const { booking } = await f.bookAndPay(w.fx2, customer(), ['L1', 'L2']);
      const [txn] = await f.txns({ bookingId: booking.id, kind: 'TICKET_COLLECTION' });
      expect(net([txn], 'PLATFORM_REVENUE', 'COMMISSION')).toBe(6000);
      expect(f.balanced(txn)).toBe(true);
    });

    it('uses the agreement in force on the confirmation date, not whichever is newest', async () => {
      const w = await world('DATED', null);
      await f.seedAgreement(w.owner.id, [{ rate: 5 }], { from: dayOffset(-30), to: dayOffset(1), title: 'Current' });
      await f.seedAgreement(w.owner.id, [{ rate: 50 }], { from: dayOffset(1), title: 'Future' });
      const { booking } = await f.bookAndPay(w.fx2, customer());
      const [txn] = await f.txns({ bookingId: booking.id, kind: 'TICKET_COLLECTION' });
      expect((txn.snapshot as any).commissionResult.lines[0].rateApplied).toBe(5);
    });
  });

  // ───────────────────────── Failures are recoverable ─────────────────────────

  describe('recoverable finalisation failures', () => {
    it('keeps the payment and booking intact when no approved agreement exists, records the exception, and recovers on retry', async () => {
      const w = await world('MISSING', null);
      const { booking, posting } = await f.bookAndPay(w.fx2, customer());
      expect(posting).toMatchObject({ status: 'FAILED', failureCode: 'NO_ACTIVE_AGREEMENT', attempts: 1 });
      expect(posting.nextRetryAt).not.toBeNull();

      // Payment succeeded and was not repeated; booking is confirmed; nothing was posted – and no silent zero.
      const b = await prisma().booking.findUniqueOrThrow({ where: { id: booking.id }, include: { payments: true } });
      expect(b.status).toBe('CONFIRMED');
      expect(b.payments.map((p) => p.status)).toEqual(['SUCCESS']);
      expect(await f.txns({ bookingId: booking.id })).toHaveLength(0);

      const listed = await f.k.api.get('/admin/finance/postings', admin.token, { status: 'FAILED' });
      expect(listed.status).toBe(200);
      expect(listed.body.data.map((p: { id: string }) => p.id)).toContain(posting.id);
      expect(listed.body.data[0]).toMatchObject({ failureCode: 'NO_ACTIVE_AGREEMENT', pnr: b.pnr });
      expect((await f.k.api.get(`/admin/bookings/${booking.id}`, admin.token)).body.data.financial.status).toBe('FAILED');

      // Super admin approves an agreement; retrying finalises the very same payment exactly once.
      await f.seedAgreement(w.owner.id, ten);
      const retry = await f.k.api.post(`/admin/finance/postings/${posting.id}/retry`, admin.token);
      expect(retry.status).toBe(200);
      expect(retry.body.data.status).toBe('POSTED');
      const again = await f.k.api.post(`/admin/finance/postings/${posting.id}/retry`, admin.token);
      expect(again.body.data.status).toBe('POSTED');
      expect(await f.txns({ bookingId: booking.id, kind: 'TICKET_COLLECTION' })).toHaveLength(1);
      expect((await prisma().payment.findFirstOrThrow({ where: { bookingId: booking.id } })).status).toBe('SUCCESS');
    });

    it('records AGREEMENT_AMBIGUOUS instead of choosing one of two equally specific agreements', async () => {
      const w = await world('AMBIG2', null);
      await f.seedAgreement(w.owner.id, [{ rate: 10 }]);
      await f.seedAgreement(w.owner.id, [{ rate: 11 }]);
      const { posting } = await f.bookAndPay(w.fx2, customer());
      expect(posting).toMatchObject({ status: 'FAILED', failureCode: 'AGREEMENT_AMBIGUOUS' });
    });

    it('backs off exponentially and honours the back-off for scheduled retries but not for manual ones', async () => {
      const w = await world('BACKOFF', null);
      const { booking, posting } = await f.bookAndPay(w.fx2, customer());
      await f.seedAgreement(w.owner.id, ten);
      const svc = h.app.get(FinalizationService);
      // Scheduler path: still inside the back-off window → not retried.
      const scheduled = await svc.finalizeCollection(posting.paymentId!, { respectBackoff: true });
      expect(scheduled.status).toBe('FAILED');
      expect(await f.txns({ bookingId: booking.id })).toHaveLength(0);
      // Back-off elapsed → retried.
      await prisma().financialPosting.update({ where: { id: posting.id }, data: { nextRetryAt: new Date(Date.now() - 1000) } });
      expect((await svc.finalizeCollection(posting.paymentId!, { respectBackoff: true })).status).toBe('POSTED');
    });

    it('does not let a scheduler repair run create entries for the owner while the exception is outstanding', async () => {
      const w = await world('REPAIR', null);
      const { booking } = await f.bookAndPay(w.fx2, customer());
      const r = await h.app.get(ReconciliationService).repair({});
      expect(r.collections).toBe(0);
      expect(await f.txns({ bookingId: booking.id })).toHaveLength(0);
    });
  });

  // ───────────────────────── Idempotency & concurrency ─────────────────────────

  describe('idempotent, concurrency-safe posting', () => {
    it('duplicate payment callbacks and repeated finalisation never duplicate entries', async () => {
      const w = await world('DUP');
      const { booking, posting } = await f.bookAndPay(w.fx2, customer());
      const svc = h.app.get(FinalizationService);
      for (let i = 0; i < 3; i++) expect((await svc.finalizeCollection(posting.paymentId!, { force: true })).status).toBe('POSTED');
      // A second gateway callback for an already confirmed booking is accepted as a no-op.
      const order = await createOrder(f.k.api, customer(), booking.id).catch(() => null);
      if (order) await mockComplete(f.k.api, customer(), order.orderId).catch(() => null);
      await new Promise((r) => setTimeout(r, 300));
      const txns = await f.txns({ bookingId: booking.id, kind: 'TICKET_COLLECTION' });
      expect(txns).toHaveLength(1);
      expect(await prisma().ownerLedger.count({ where: { transactionId: txns[0].id, entryType: 'COMMISSION' } })).toBe(1);
    });

    it('concurrent finalisation of one payment creates exactly one ledger transaction', async () => {
      const w = await world('RACE', null);
      const { booking, posting } = await f.bookAndPay(w.fx2, customer());
      await f.seedAgreement(w.owner.id, ten);
      const svc = h.app.get(FinalizationService);
      const outcomes = await Promise.all(Array.from({ length: 8 }, () => svc.finalizeCollection(posting.paymentId!, { force: true })));
      expect(outcomes.every((o) => o.status === 'POSTED')).toBe(true);
      expect(new Set(outcomes.map((o) => o.transactionId)).size).toBe(1);
      const txns = await f.txns({ bookingId: booking.id, kind: 'TICKET_COLLECTION' });
      expect(txns).toHaveLength(1);
      expect(f.balanced(txns[0])).toBe(true);
    });

    it('simultaneous first callbacks for the same payment all succeed (no unique-key race on the posting record)', async () => {
      const w = await world('RACE3');
      const { booking, posting } = await f.bookAndPay(w.fx2, customer());
      await prisma().financialPosting.delete({ where: { id: posting.id } });
      const svc = h.app.get(FinalizationService);
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => svc.finalizeCollection(posting.paymentId!)));
      expect(results.map((r) => r.status)).toEqual(Array(8).fill('fulfilled'));
      expect(await prisma().financialPosting.count({ where: { paymentId: posting.paymentId!, kind: 'COLLECTION' } })).toBe(1);
      expect(await f.txns({ bookingId: booking.id, kind: 'TICKET_COLLECTION' })).toHaveLength(1);
    });

    it('concurrent posting through the ledger itself is protected by the idempotency key', async () => {
      const w = await world('RACE2', null);
      const { posting } = await f.bookAndPay(w.fx2, customer());
      await f.seedAgreement(w.owner.id, ten);
      const posts = h.app.get(PostingService);
      const results = await Promise.allSettled(Array.from({ length: 6 }, () => posts.postCollection(posting.paymentId!)));
      expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
      expect(await prisma().financialTransaction.count({ where: { paymentId: posting.paymentId!, kind: 'TICKET_COLLECTION' } })).toBe(1);
    });
  });

  // ───────────────────────── Refunds ─────────────────────────

  describe('refunds and reversals', () => {
    const cancelAndWait = async (bookingId: string, refundPercent: number) => {
      const res = await adminCancel(bookingId, { reason: 'test', refundPercent });
      expect(res.status).toBe(201);
      const refund = await refundOf(bookingId);
      return { refund, posting: await f.waitRefund(refund.id) };
    };

    it('a full refund returns the complete commission and its tax through an adjustment entry', async () => {
      const w = await world('REF-FULL');
      const { booking } = await f.bookAndPay(w.fx2, customer());
      const { posting } = await cancelAndWait(booking.id, 100);
      expect(posting.status).toBe('POSTED');
      const txns = await f.txns({ bookingId: booking.id });
      expect(txns.map((t) => t.kind).sort()).toEqual(['REFUND', 'TICKET_COLLECTION']);
      txns.forEach((t) => expect(f.balanced(t)).toBe(true));
      expect(net(txns, 'PLATFORM_REVENUE', 'COMMISSION') + net(txns, 'PLATFORM_REVENUE', 'COMMISSION_REVERSAL')).toBe(0);
      expect(net(txns, 'TAX_PAYABLE', 'COMMISSION_TAX') + net(txns, 'TAX_PAYABLE', 'COMMISSION_TAX_REVERSAL')).toBe(0);
      // The original transaction is untouched.
      expect(txns.find((t) => t.kind === 'TICKET_COLLECTION')!.reversalOfId).toBeNull();
    });

    it('a partial refund returns only the proportional share of the commission', async () => {
      const w = await world('REF-HALF');
      const { booking } = await f.bookAndPay(w.fx2, customer());
      const b = await bookingOf(booking.id);
      const { refund } = await cancelAndWait(booking.id, 50);
      const txns = await f.txns({ bookingId: booking.id });
      const commission = net(txns.filter((t) => t.kind === 'TICKET_COLLECTION'), 'PLATFORM_REVENUE', 'COMMISSION');
      const returned = -net(txns.filter((t) => t.kind === 'REFUND'), 'PLATFORM_REVENUE', 'COMMISSION_REVERSAL');
      const expected = Math.round((commission * Math.round(Number(refund.amount) * 100)) / Math.round(Number(b.totalAmount) * 100));
      expect(returned).toBeGreaterThan(0);
      expect(returned).toBeLessThan(commission);
      expect(Math.abs(returned - expected)).toBeLessThanOrEqual(1);
    });

    it('RETAIN agreements keep the commission on refund; REVERSE_FULL gives all of it back', async () => {
      const keep = await world('REF-KEEP', [{ rate: 10, refundTreatment: 'RETAIN' }]);
      const a = await f.bookAndPay(keep.fx2, customer());
      await cancelAndWait(a.booking.id, 50);
      const tA = await f.txns({ bookingId: a.booking.id });
      expect(net(tA, 'PLATFORM_REVENUE', 'COMMISSION_REVERSAL')).toBe(0);
      expect(net(tA, 'PLATFORM_REVENUE', 'COMMISSION')).toBeGreaterThan(0);

      const full = await world('REF-RFULL', [{ rate: 10, refundTreatment: 'REVERSE_FULL' }]);
      const b = await f.bookAndPay(full.fx2, customer());
      await cancelAndWait(b.booking.id, 10);
      const tB = await f.txns({ bookingId: b.booking.id });
      expect(net(tB, 'PLATFORM_REVENUE', 'COMMISSION') + net(tB, 'PLATFORM_REVENUE', 'COMMISSION_REVERSAL')).toBe(0);
    });

    it('posting the same refund repeatedly or concurrently creates a single reversal', async () => {
      const w = await world('REF-TWICE');
      const { booking } = await f.bookAndPay(w.fx2, customer());
      const { refund } = await cancelAndWait(booking.id, 100);
      const svc = h.app.get(FinalizationService);
      await svc.finalizeRefund(refund.id, { force: true });
      await Promise.all([svc.finalizeRefund(refund.id, { force: true }), svc.finalizeRefund(refund.id, { force: true })]);
      expect(await f.txns({ bookingId: booking.id, kind: 'REFUND' })).toHaveLength(1);
    });

    it('a refund after the agreement changed still reverses under the terms the booking was priced with', async () => {
      const w = await world('REF-HIST');
      const { booking } = await f.bookAndPay(w.fx2, customer());
      const [before] = await f.txns({ bookingId: booking.id, kind: 'TICKET_COLLECTION' });
      const frozen = JSON.stringify(before.snapshot);

      // New terms take over: close the old version and add a 40% agreement.
      await prisma().agreementVersion.updateMany({ where: { agreementId: w.agreement!.id }, data: { effectiveTo: new Date(Date.now() - 1000) } });
      await f.seedAgreement(w.owner.id, [{ rate: 40 }], { from: new Date(Date.now() - 1000), title: 'Renegotiated' });

      await cancelAndWait(booking.id, 100);
      const txns = await f.txns({ bookingId: booking.id });
      expect(net(txns, 'PLATFORM_REVENUE', 'COMMISSION') + net(txns, 'PLATFORM_REVENUE', 'COMMISSION_REVERSAL')).toBe(0);
      const [after] = await f.txns({ bookingId: booking.id, kind: 'TICKET_COLLECTION' });
      expect(JSON.stringify(after.snapshot)).toBe(frozen);
      expect((after.snapshot as any).commissionResult.lines[0].rateApplied).toBe(10);
    });

    it('a new booking after the change uses the new agreement while the old booking keeps its snapshot', async () => {
      const w = await world('HIST2');
      const first = await f.bookAndPay(w.fx2, customer(), ['L1']);
      await prisma().agreementVersion.updateMany({ where: { agreementId: w.agreement!.id }, data: { effectiveTo: new Date(Date.now() - 1000) } });
      await f.seedAgreement(w.owner.id, [{ rate: 40 }], { from: new Date(Date.now() - 1000), title: 'Renegotiated' });
      const second = await f.bookAndPay(w.fx2, customer(), ['L2']);
      const rate = async (id: string) => ((await f.txns({ bookingId: id, kind: 'TICKET_COLLECTION' }))[0].snapshot as any).commissionResult.lines[0].rateApplied;
      expect(await rate(first.booking.id)).toBe(10);
      expect(await rate(second.booking.id)).toBe(40);
    });

    it('reverses a posted transaction through a mirrored REVERSAL entry, once, leaving the original intact', async () => {
      const w = await world('REV');
      const { booking } = await f.bookAndPay(w.fx2, customer());
      const [orig] = await f.txns({ bookingId: booking.id, kind: 'TICKET_COLLECTION' });
      const res = await f.k.api.post(`/admin/finance/transactions/${orig.id}/reverse`, admin.token, { reason: 'Posted in error' });
      expect(res.status).toBe(201);
      const all = await f.txns({ bookingId: booking.id });
      const rev = all.find((t) => t.kind === 'REVERSAL')!;
      expect(rev.reversalOfId).toBe(orig.id);
      expect(f.balanced(rev)).toBe(true);
      // Every account nets to zero after the pair.
      for (const account of ['CUSTOMER_COLLECTIONS', 'OWNER_PAYABLE', 'PLATFORM_REVENUE', 'TAX_PAYABLE']) {
        const total = [orig, rev].flatMap((t) => t.lines).filter((l) => l.account === account).reduce((n, l) => n + (l.direction === 'CREDIT' ? 1 : -1) * Math.round(Number(l.amount) * 100), 0);
        expect(total).toBe(0);
      }
      expect((await f.k.api.post(`/admin/finance/transactions/${orig.id}/reverse`, admin.token, { reason: 'Again please' })).status).toBe(409);
      expect((await f.txns({ id: orig.id }))[0].lines).toHaveLength(orig.lines.length);
    });
  });

  // ───────────────────────── Ledger integrity ─────────────────────────

  describe('ledger integrity', () => {
    it('every transaction balances and each owner ledger running balance equals the sum of its entries', async () => {
      const a = await world('LED-A');
      const b = await world('LED-B', [{ rate: 7, taxCodes: ['GST'] }]);
      const one = await f.bookAndPay(a.fx2, customer(), ['L1']);
      await f.bookAndPay(a.fx2, customer(), ['L2']);
      await f.bookAndPay(b.fx2, customer(), ['L1', 'L2']);
      await adminCancel(one.booking.id, { reason: 'test', refundPercent: 40 });
      await f.waitRefund((await refundOf(one.booking.id)).id);

      for (const t of await f.txns({})) expect(f.balanced(t)).toBe(true);
      for (const o of [a.owner, b.owner]) {
        const rows = await prisma().ownerLedger.findMany({ where: { ownerId: o.id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
        expect(rows.length).toBeGreaterThan(0);
        const total = rows.reduce((n, r) => n + Math.round(Number(r.amount) * 100), 0);
        expect(Math.round(Number(rows[rows.length - 1].balanceAfter) * 100)).toBe(total);
      }
    });

    it('the ledger is append-only at the database level', async () => {
      const w = await world('APPEND');
      const { booking } = await f.bookAndPay(w.fx2, customer());
      const [txn] = await f.txns({ bookingId: booking.id, kind: 'TICKET_COLLECTION' });
      await expect(prisma().financialTransaction.update({ where: { id: txn.id }, data: { description: 'tampered' } })).rejects.toThrow();
      await expect(prisma().financialTransactionLine.deleteMany({ where: { transactionId: txn.id } })).rejects.toThrow();
    });
  });

  // ───────────────────────── Fees: registration, subscription, profit share ─────────────────────────

  describe('registration, subscription and profit-share fees', () => {
    it('bills a registration fee once when the version is approved, never again for later versions', async () => {
      const o = await f.k.dbOwner('REG-FEE');
      const body = agreementBody(o.id, {
        components: [{ label: 'Onboarding fee', type: 'REGISTRATION_FEE', basis: 'FIXED', amount: 10000, frequency: 'ONE_TIME', refundTreatment: 'RETAIN', taxCodes: ['GST'] }],
      });
      const created = await f.k.api.post('/admin/agreements', admin.token, body);
      expect(created.status).toBe(201);
      const id = created.body.data.id as string;
      await f.k.api.post(`/admin/agreements/${id}/versions/1/submit`, admin.token, {});
      expect((await f.k.api.post(`/admin/agreements/${id}/versions/1/approve`, approver.token, {})).status).toBe(200);
      const wait = async (n: number) => {
        for (let i = 0; i < 100; i++) {
          const rows = await prisma().financialTransaction.findMany({ where: { ownerId: o.id, kind: 'REGISTRATION_FEE' }, include: { lines: true } });
          if (rows.length >= n) return rows;
          await new Promise((r) => setTimeout(r, 50));
        }
        return prisma().financialTransaction.findMany({ where: { ownerId: o.id, kind: 'REGISTRATION_FEE' }, include: { lines: true } });
      };
      const [fee] = await wait(1);
      expect(fee).toBeTruthy();
      expect(f.balanced(fee)).toBe(true);
      expect(net([fee], 'PLATFORM_REVENUE', 'REGISTRATION_FEE')).toBe(1000000);
      expect(net([fee], 'TAX_PAYABLE', 'FEE_TAX')).toBe(180000);

      // New version of the same agreement carrying the same fee: no second charge.
      const next = await f.k.api.post(`/admin/agreements/${id}/versions`, admin.token, { ...body, effectiveFrom: new Date(Date.now() + 60_000).toISOString(), reason: 'Renewal' });
      if (next.status === 201) {
        await f.k.api.post(`/admin/agreements/${id}/versions/2/submit`, admin.token, {});
        await f.k.api.post(`/admin/agreements/${id}/versions/2/approve`, approver.token, {});
      }
      await new Promise((r) => setTimeout(r, 400));
      expect(await prisma().financialTransaction.count({ where: { ownerId: o.id, kind: 'REGISTRATION_FEE' } })).toBe(1);
      // Posting it again by hand is idempotent too.
      const ag = await prisma().ownerAgreement.findUniqueOrThrow({ where: { id }, include: { versions: true } });
      await h.app.get(PostingService).postRegistrationFees(id, ag.versions[0].id, o.id);
      expect(await prisma().financialTransaction.count({ where: { ownerId: o.id, kind: 'REGISTRATION_FEE' } })).toBe(1);
    });

    it('bills a subscription once per period, in advance, and never as per-booking commission', async () => {
      const w = await world('SUB', [{ label: 'Monthly platform fee', type: 'MONTHLY_SUBSCRIPTION', basis: 'FIXED', rate: null, amount: 2500, frequency: 'MONTHLY', refundTreatment: 'RETAIN', taxCodes: ['GST'] }]);
      const billing = h.app.get(SubscriptionBilling);
      await billing.run();
      await billing.run();
      const fees = await f.txns({ ownerId: w.owner.id, kind: 'SUBSCRIPTION_FEE' });
      expect(fees).toHaveLength(1);
      expect(net(fees, 'PLATFORM_REVENUE', 'SUBSCRIPTION_FEE')).toBe(250000);
      // A booking under this agreement posts with no per-booking commission at all.
      const { booking } = await f.bookAndPay(w.fx2, customer());
      const [txn] = await f.txns({ bookingId: booking.id, kind: 'TICKET_COLLECTION' });
      expect(net([txn], 'PLATFORM_REVENUE', 'COMMISSION')).toBe(0);
      expect((txn.snapshot as any).commissionResult.snapshot.excludedComponents).toHaveLength(1);
    });

    describe('profit share', () => {
      const profit: Comp[] = [{ label: 'Profit split', type: 'PROFIT_SHARE', basis: 'PROFIT', rate: 20, frequency: 'MONTHLY', refundTreatment: 'RETAIN', taxCodes: ['GST'] }];
      const lastMonth = () => {
        const today = new Date().toISOString().slice(0, 10);
        const p = completedPeriods('MONTHLY', today, 1)[0];
        return { label: p.label, day: new Date(`${p.start}T00:00:00.000Z`.replace('00:00:00', '12:00:00')) };
      };
      const category = (kind: 'EXPENSE' | 'INCOME') => prisma().expenseCategory.create({ data: { code: `${kind}-${Math.random().toString(36).slice(2, 6)}`, name: kind, kind } });
      const expense = async (ownerId: string, kind: 'EXPENSE' | 'INCOME', amount: number, status: 'APPROVED' | 'SUBMITTED' | 'DRAFT') => {
        const c = await category(kind);
        return prisma().expense.create({ data: { ownerId, categoryId: c.id, amount, currency: 'INR', incurredOn: lastMonth().day, status } });
      };
      const run = () => h.app.get(ProfitShareBilling).run(new Date(), { force: true });
      const posting = (ownerId: string) => prisma().financialPosting.findFirst({ where: { ownerId, kind: 'PROFIT_SHARE' } });

      it('refuses to calculate while the period still has undecided expenses, then charges once they are approved', async () => {
        const w = await world('PS-PENDING', profit);
        await expense(w.owner.id, 'INCOME', 10000, 'APPROVED');
        const pending = await expense(w.owner.id, 'EXPENSE', 4000, 'SUBMITTED');
        expect((await run()).blocked).toBe(1);
        expect(await posting(w.owner.id)).toMatchObject({ status: 'FAILED', failureCode: 'PROFIT_EXPENSES_PENDING' });
        expect(await f.txns({ ownerId: w.owner.id, kind: 'PLATFORM_COMMISSION' })).toHaveLength(0);

        await prisma().expense.update({ where: { id: pending.id }, data: { status: 'APPROVED' } });
        expect((await run()).posted).toBe(1);
        const [txn] = await f.txns({ ownerId: w.owner.id, kind: 'PLATFORM_COMMISSION' });
        expect(f.balanced(txn)).toBe(true);
        expect(net([txn], 'PLATFORM_REVENUE', 'PROFIT_SHARE')).toBe(120000); // 20% × (10 000 − 4 000)
        expect(net([txn], 'TAX_PAYABLE', 'FEE_TAX')).toBe(21600);
        expect((txn.snapshot as any).inputs).toMatchObject({ approvedIncome: 10000, approvedExpenses: 4000, profit: 6000 });

        await run();
        expect(await f.txns({ ownerId: w.owner.id, kind: 'PLATFORM_COMMISSION' })).toHaveLength(1);
      });

      it('charges nothing for a loss and records why', async () => {
        const w = await world('PS-LOSS', profit);
        await expense(w.owner.id, 'EXPENSE', 5000, 'APPROVED');
        await run();
        expect(await posting(w.owner.id)).toMatchObject({ status: 'NOT_APPLICABLE' });
        expect(await f.txns({ ownerId: w.owner.id, kind: 'PLATFORM_COMMISSION' })).toHaveLength(0);
      });

      it('an explicit 0% profit share is valid and charges nothing', async () => {
        const w = await world('PS-ZERO', [{ ...profit[0], rate: 0 }]);
        await expense(w.owner.id, 'INCOME', 9000, 'APPROVED');
        await run();
        expect(await posting(w.owner.id)).toMatchObject({ status: 'NOT_APPLICABLE' });
      });

      it('never charges for a period that has not closed yet', async () => {
        const w = await world('PS-OPEN', profit);
        const c = await category('INCOME');
        await prisma().expense.create({ data: { ownerId: w.owner.id, categoryId: c.id, amount: 5000, currency: 'INR', incurredOn: new Date(), status: 'APPROVED' } });
        const before = await f.txns({ ownerId: w.owner.id, kind: 'PLATFORM_COMMISSION' });
        await run();
        const after = await f.txns({ ownerId: w.owner.id, kind: 'PLATFORM_COMMISSION' });
        expect(after.length).toBe(before.length);
        const rows = await prisma().financialPosting.findMany({ where: { ownerId: w.owner.id, kind: 'PROFIT_SHARE', status: 'POSTED' } });
        const thisMonth = new Date().toISOString().slice(0, 7);
        expect(rows.every((r) => !r.sourceKey.endsWith(thisMonth))).toBe(true);
      });
    });
  });

  // ───────────────────────── Owner isolation ─────────────────────────

  describe('cross-owner financial access', () => {
    it('owners see only their own postings and cannot request another owner\'s', async () => {
      const a = await world('ISO-A');
      const b = await world('ISO-B');
      const ua = await f.k.staff('BUS_OWNER', 'iso-a@test.ipbs.dev', a.owner.id);
      const pa = await f.bookAndPay(a.fx2, customer());
      const pb = await f.bookAndPay(b.fx2, customer());

      const mine = await f.k.api.get('/admin/finance/postings', ua.token);
      expect(mine.status).toBe(200);
      const ids = mine.body.data.map((p: { bookingId: string }) => p.bookingId);
      expect(ids).toContain(pa.booking.id);
      expect(ids).not.toContain(pb.booking.id);
      expect((await f.k.api.get('/admin/finance/postings', ua.token, { ownerId: b.owner.id })).status).toBe(403);
      expect((await f.k.api.get(`/admin/finance/owners/${b.owner.id}/ledger`, ua.token)).status).toBe(403);
      expect((await f.k.api.get(`/admin/finance/owners/${b.owner.id}/statement`, ua.token, { from: '2020-01-01', to: '2030-01-01' })).status).toBe(403);
    });

    it('owner users cannot retry postings or release legacy records, and the legacy report is scoped to them', async () => {
      const a = await world('ISO-C', null);
      const b = await world('ISO-D', null);
      const ua = await f.k.staff('BUS_OWNER', 'iso-c@test.ipbs.dev', a.owner.id);
      const pb = await f.bookAndPay(b.fx2, customer());
      expect((await f.k.api.post(`/admin/finance/postings/${pb.posting.id}/retry`, ua.token)).status).toBe(403);
      expect((await f.k.api.post('/admin/finance/legacy/release', ua.token, { ownerId: a.owner.id })).status).toBe(403);
      expect((await f.k.api.get('/admin/finance/reconciliation/legacy', ua.token, { ownerId: b.owner.id })).status).toBe(403);
    });

    it('customers cannot reach any finance endpoint', async () => {
      expect((await f.k.api.get('/admin/finance/postings', fx.customer.token)).status).toBe(403);
      expect((await f.k.api.get('/admin/finance/reconciliation/legacy', fx.customer.token)).status).toBe(403);
    });
  });

  // ───────────────────────── Legacy records ─────────────────────────

  describe('legacy (pre-finalisation) records', () => {
    /** The state the migration leaves behind: a paid booking whose posting is marked LEGACY and has no ledger entry. */
    const legacyBooking = async (w: Awaited<ReturnType<typeof world>>, seats: Array<'L1' | 'L2'> = ['L1']) => {
      // The historical payment was never priced, so the agreement is made inapplicable while it is created and restored afterwards.
      if (w.agreement) await prisma().agreementVersion.updateMany({ where: { agreementId: w.agreement.id }, data: { status: 'DRAFT' } });
      const out = await f.bookAndPay(w.fx2, customer(), seats);
      await prisma().financialPosting.update({ where: { id: out.posting.id }, data: { status: 'LEGACY', failureCode: null, failureMessage: null, nextRetryAt: null, transactionId: null } });
      if (w.agreement) await prisma().agreementVersion.updateMany({ where: { agreementId: w.agreement.id }, data: { status: 'ACTIVE' } });
      return out;
    };

    it('(precondition) a LEGACY marker with no agreement leaves no ledger entry', async () => {
      const w = await world('LEG-0', null);
      const l = await legacyBooking(w);
      expect(await f.txns({ bookingId: l.booking.id })).toHaveLength(0);
    });

    it('is never posted by the scheduled reconciliation repair, even when an approved agreement exists', async () => {
      const w = await world('LEG-1', null);
      const l = await legacyBooking(w);
      await f.seedAgreement(w.owner.id, ten);
      const recon = h.app.get(ReconciliationService);
      expect((await recon.unposted()).collections.map((c) => c.paymentId)).not.toContain(l.posting.paymentId);
      const r = await recon.repair({}, { force: true });
      expect(r.collections).toBe(0);
      expect(await f.txns({ bookingId: l.booking.id })).toHaveLength(0);
      expect((await prisma().financialPosting.findUniqueOrThrow({ where: { id: l.posting.id } })).status).toBe('LEGACY');
      expect((await h.app.get(ReconciliationService).report({})).summary.legacyExcluded).toBeDefined();
    });

    it('a retry of a LEGACY posting does not release it', async () => {
      const w = await world('LEG-2', ten);
      const l = await legacyBooking(w);
      const res = await f.k.api.post(`/admin/finance/postings/${l.posting.id}/retry`, admin.token);
      expect(res.body.data.status).toBe('LEGACY');
      expect(await f.txns({ bookingId: l.booking.id })).toHaveLength(0);
    });

    it('a refund of a legacy payment stays LEGACY instead of back-posting its collection', async () => {
      const w = await world('LEG-3', ten);
      const l = await legacyBooking(w);
      expect((await adminCancel(l.booking.id, { reason: 'test', refundPercent: 100 })).status).toBe(201);
      const refund = await refundOf(l.booking.id);
      const rp = await f.waitRefund(refund.id);
      expect(rp.status).toBe('LEGACY');
      expect(await f.txns({ bookingId: l.booking.id })).toHaveLength(0);
    });

    it('the dry-run report simulates the agreements and writes nothing', async () => {
      const ok = await world('LEG-OK', ten);
      const missing = await world('LEG-MISSING', null);
      await legacyBooking(ok);
      await legacyBooking(missing);
      const before = { txns: await prisma().financialTransaction.count(), postings: await prisma().financialPosting.findMany({ select: { id: true, status: true, attempts: true }, orderBy: { id: 'asc' } }) };

      const res = await f.k.api.get('/admin/finance/reconciliation/legacy', admin.token);
      expect(res.status).toBe(200);
      const report = res.body.data;
      expect(report.dryRun).toBe(true);
      expect(report.totals).toMatchObject({ legacyCollections: 2, truncated: false });
      const rowOk = report.owners.find((o: { ownerId: string }) => o.ownerId === ok.owner.id);
      const rowMissing = report.owners.find((o: { ownerId: string }) => o.ownerId === missing.owner.id);
      expect(rowOk).toMatchObject({ payments: 1, wouldPostCleanly: 1, blockedByReason: {} });
      expect(rowOk.expectedCommission).toBeGreaterThan(0);
      expect(rowMissing).toMatchObject({ wouldPostCleanly: 0, blockedByReason: { NO_ACTIVE_AGREEMENT: 1 }, expectedCommission: 0 });

      const after = { txns: await prisma().financialTransaction.count(), postings: await prisma().financialPosting.findMany({ select: { id: true, status: true, attempts: true }, orderBy: { id: 'asc' } }) };
      expect(after).toEqual(before);
    });

    describe('controlled release', () => {
      const release = (body: object, token = admin.token) => f.k.api.post('/admin/finance/legacy/release', token, body);

      it('defaults to a dry run that changes nothing', async () => {
        const w = await world('REL-DRY', ten);
        const l = await legacyBooking(w);
        const res = await release({ ownerId: w.owner.id });
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ dryRun: true, selected: 1 });
        expect(await f.txns({ bookingId: l.booking.id })).toHaveLength(0);
      });

      it('needs explicit confirmation and a reason before posting anything', async () => {
        const w = await world('REL-CONF', ten);
        const l = await legacyBooking(w);
        const noConfirm = await release({ ownerId: w.owner.id, dryRun: false, reason: 'Approved backdated agreement' });
        expect(noConfirm.status).toBe(400);
        expect(noConfirm.body.error?.code ?? noConfirm.body.code).toBe('CONFIRMATION_REQUIRED');
        expect((await release({ ownerId: w.owner.id, dryRun: false, confirm: true })).status).toBe(400);
        expect((await release({ ownerId: w.owner.id, dryRun: false, confirm: true, reason: 'short' })).status).toBe(400);
        expect(await f.txns({ bookingId: l.booking.id })).toHaveLength(0);
      });

      it('posts one owner\'s records on a confirmed run, audits it and is repeatable without duplicates', async () => {
        const w = await world('REL-GO', ten);
        const other = await world('REL-OTHER', ten);
        const l = await legacyBooking(w);
        const o = await legacyBooking(other);
        const res = await release({ ownerId: w.owner.id, dryRun: false, confirm: true, reason: 'Backdated agreement approved by finance' });
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ dryRun: false, selected: 1, posted: 1, failed: 0 });
        const txns = await f.txns({ bookingId: l.booking.id });
        expect(txns).toHaveLength(1);
        expect(f.balanced(txns[0])).toBe(true);
        expect((await prisma().financialPosting.findUniqueOrThrow({ where: { id: l.posting.id } })).status).toBe('POSTED');
        // The other owner was not touched.
        expect(await f.txns({ bookingId: o.booking.id })).toHaveLength(0);
        expect((await prisma().financialPosting.findUniqueOrThrow({ where: { id: o.posting.id } })).status).toBe('LEGACY');

        const audit = await f.k.audits({ action: 'FINANCE_LEGACY_RELEASED' });
        expect(audit).toHaveLength(1);
        expect(audit[0]).toMatchObject({ ownerId: w.owner.id, reason: 'Backdated agreement approved by finance' });

        const again = await release({ ownerId: w.owner.id, dryRun: false, confirm: true, reason: 'Second pass for the same owner' });
        expect(again.body.data).toMatchObject({ selected: 0, posted: 0 });
        expect(await f.txns({ bookingId: l.booking.id })).toHaveLength(1);
      });

      it('does not invent an agreement: records without terms fail with the reason and stay unposted', async () => {
        const w = await world('REL-NONE', null);
        const l = await legacyBooking(w);
        const res = await release({ ownerId: w.owner.id, dryRun: false, confirm: true, reason: 'Attempt without agreement' });
        expect(res.body.data).toMatchObject({ selected: 1, posted: 0, failed: 1 });
        expect(res.body.data.failures[0].code).toBe('NO_ACTIVE_AGREEMENT');
        expect(await f.txns({ bookingId: l.booking.id })).toHaveLength(0);
      });

      it('also posts the refunds of released payments, reversing under the same snapshot', async () => {
        const w = await world('REL-REF', ten);
        const l = await legacyBooking(w);
        await adminCancel(l.booking.id, { reason: 'test', refundPercent: 100 });
        await f.waitRefund((await refundOf(l.booking.id)).id);
        const res = await release({ ownerId: w.owner.id, dryRun: false, confirm: true, reason: 'Release with refunds' });
        expect(res.body.data).toMatchObject({ posted: 1, refundsPosted: 1 });
        const txns = await f.txns({ bookingId: l.booking.id });
        expect(txns.map((t) => t.kind).sort()).toEqual(['REFUND', 'TICKET_COLLECTION']);
        expect(net(txns, 'PLATFORM_REVENUE', 'COMMISSION') + net(txns, 'PLATFORM_REVENUE', 'COMMISSION_REVERSAL')).toBe(0);
      });
    });
  });
});
