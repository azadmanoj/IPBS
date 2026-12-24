import request from 'supertest';
import { IntegrationRegistry } from '../src/integrations/integration.registry';
import { isLiveBlocked } from '../src/integrations/integration.registry';
import { MockPaymentGateway } from '../src/integrations/adapters/mock-payment.gateway';
import { MockPaymentSimulator } from '../src/integrations/adapters/interfaces';
import { PaymentOpsService } from '../src/payments/payment-ops.service';
import { RefundsService } from '../src/payments/refunds.service';
import { API, Fixture, Harness, TestUser, boot, createOrder, holdAndBook, mockComplete, resetAndSeed } from './helpers/harness';
import { makeFinanceKit } from './commission.helpers';

/** Phase 5 – payment callbacks, delayed confirmation, refunds with a cap, approval and ledger reversal. */
describe('Payments, callbacks and refunds (Phase 5)', () => {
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
  afterEach(() => jest.restoreAllMocks());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    f = makeFinanceKit(h, fx);
    f.k.engine().invalidateAll();
    ({ admin, approver } = await f.k.baseUsers(fx));
    await f.k.setCfg('tax.rules', [{ code: 'GST', name: 'GST', percent: 18, appliesTo: 'FARE' }]);
  });

  const world = async (code: string) => {
    const w = await f.ownerWithTrip(code);
    await f.seedAgreement(w.owner.id, [{ label: '10% commission', rate: 10, taxCodes: ['GST'] }]);
    return w;
  };
  const customer = () => fx.customer;
  const simulator = () => h.app.get(IntegrationRegistry).paymentGatewayByKey('mock') as unknown as MockPaymentSimulator;
  const deliver = (w: { body: Buffer; headers: Record<string, string> }, provider = 'mock') =>
    request(h.baseUrl).post(`${API}/payments/webhook/${provider}`).set(w.headers).set('Content-Type', 'application/json').send(w.body.toString('utf8')); // a string is sent as-is (a Buffer would be JSON-encoded)

  /** A booking whose seats are held and whose payment order exists, but which the customer's browser never confirmed. */
  const pendingBooking = async (code: string) => {
    const w = await world(code);
    const booking = await holdAndBook(f.k.api, w.fx2, customer(), ['L1']);
    const order = await createOrder(f.k.api, customer(), booking.id);
    const payment = await prisma().payment.findUniqueOrThrow({ where: { providerOrderId: order.orderId } });
    return { w, booking, order, payment };
  };
  const paidBooking = async (code: string, seats: Array<'L1' | 'L2'> = ['L1']) => {
    const w = await world(code);
    const { booking } = await f.bookAndPay(w.fx2, customer(), seats);
    const payment = await prisma().payment.findFirstOrThrow({ where: { bookingId: booking.id, status: 'SUCCESS' } });
    return { w, booking, payment };
  };
  const statusOf = async (bookingId: string) => (await prisma().booking.findUniqueOrThrow({ where: { id: bookingId } })).status;
  const requestRefund = (user: TestUser, bookingId: string, amount: number, reason = 'Goodwill – bus was late') => f.k.api.post('/admin/refund-requests', user.token, { bookingId, amount, reason });
  const waitRefundTxn = async (refundId: string) => {
    await f.waitRefund(refundId);
    return f.txns({ refundId, kind: 'REFUND' });
  };

  // ───────────────────────── Provider callbacks ─────────────────────────

  describe('webhooks', () => {
    it('rejects unsigned and wrongly signed callbacks and records nothing', async () => {
      const { order } = await pendingBooking('WH-1');
      const w = simulator().simulateWebhook({ event: 'payment.captured', orderId: order.orderId, paymentId: 'pay_x', amountPaise: order.amount });
      expect((await request(h.baseUrl).post(`${API}/payments/webhook/mock`).set('Content-Type', 'application/json').send(w.body.toString('utf8'))).status).toBe(400);
      expect((await deliver({ body: w.body, headers: { ...w.headers, 'x-mock-signature': 'deadbeef' } })).status).toBe(400);
      const tampered = Buffer.from(w.body.toString().replace(String(order.amount), '1'));
      expect((await deliver({ body: tampered, headers: w.headers })).status).toBe(400);
      expect(await prisma().paymentWebhookEvent.count()).toBe(0);
      expect((await deliver(w, 'unknown')).status).toBe(404);
    });

    it('marks the booking paid from a verified callback alone, and a replay changes nothing', async () => {
      const { booking, order, payment } = await pendingBooking('WH-2');
      const w = simulator().simulateWebhook({ event: 'payment.captured', orderId: order.orderId, paymentId: 'pay_cb_1', amountPaise: order.amount });

      const first = await deliver(w);
      expect(first.status).toBe(200);
      expect(first.body.data).toMatchObject({ received: true, duplicate: false, outcome: 'PROCESSED' });
      expect(await statusOf(booking.id)).toBe('CONFIRMED');
      const confirmedAt = (await prisma().booking.findUniqueOrThrow({ where: { id: booking.id } })).confirmedAt;
      await f.waitCollection(booking.id);

      const replay = await deliver(w);
      expect(replay.body.data).toMatchObject({ received: true, duplicate: true });
      expect((await prisma().booking.findUniqueOrThrow({ where: { id: booking.id } })).confirmedAt).toEqual(confirmedAt);
      expect(await prisma().paymentWebhookEvent.count()).toBe(1);
      expect(await prisma().financialTransaction.count({ where: { bookingId: booking.id, kind: 'TICKET_COLLECTION' } })).toBe(1);
      expect(await prisma().payment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({ status: 'SUCCESS', providerPaymentId: 'pay_cb_1' });
    });

    it('processes concurrent redeliveries of one event exactly once', async () => {
      const { booking, order } = await pendingBooking('WH-3');
      const w = simulator().simulateWebhook({ event: 'payment.captured', orderId: order.orderId, paymentId: 'pay_cb_2', amountPaise: order.amount });
      const results = await Promise.all(Array.from({ length: 6 }, () => deliver(w)));
      expect(results.every((r) => r.status === 200)).toBe(true);
      expect(results.filter((r) => r.body.data.duplicate === false)).toHaveLength(1);
      expect(await prisma().paymentWebhookEvent.count()).toBe(1);
      await f.waitCollection(booking.id);
      expect(await prisma().financialTransaction.count({ where: { bookingId: booking.id, kind: 'TICKET_COLLECTION' } })).toBe(1);
    });

    it('does not confirm when the captured amount differs from the server-side amount, and flags it for reconciliation', async () => {
      const { booking, order } = await pendingBooking('WH-4');
      const w = simulator().simulateWebhook({ event: 'payment.captured', orderId: order.orderId, paymentId: 'pay_cb_3', amountPaise: order.amount - 100 });
      const res = await deliver(w);
      expect(res.body.data.outcome).toBe('IGNORED');
      expect(await statusOf(booking.id)).toBe('PENDING');
      const ev = await prisma().paymentWebhookEvent.findFirstOrThrow();
      expect(ev.error).toMatch(/^AMOUNT_MISMATCH/);

      const scan = await f.k.api.post('/admin/reconciliation/scan', admin.token, {});
      expect(scan.status).toBe(200);
      expect(await prisma().reconciliationException.count({ where: { kind: 'WEBHOOK_AMOUNT_MISMATCH' } })).toBe(1);
    });

    it('a failed-payment callback fails a CREATED payment but never downgrades a successful one; the customer can retry', async () => {
      const { booking, order, payment } = await pendingBooking('WH-5');
      await deliver(simulator().simulateWebhook({ event: 'payment.failed', orderId: order.orderId, reason: 'Card declined' }));
      expect((await prisma().payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('FAILED');
      // retry: a fresh order is issued for the same booking and can be paid
      const retry = await createOrder(f.k.api, customer(), booking.id);
      expect(retry.orderId).not.toBe(order.orderId);
      expect((await mockComplete(f.k.api, customer(), retry.orderId)).status).toBe(200);
      expect(await statusOf(booking.id)).toBe('CONFIRMED');
      // a late "failed" callback for the paid order must not undo anything
      await deliver(simulator().simulateWebhook({ event: 'payment.failed', orderId: retry.orderId }));
      expect((await prisma().payment.findUniqueOrThrow({ where: { providerOrderId: retry.orderId } })).status).toBe('SUCCESS');
    });

    it('a client verify and a callback for the same payment converge on one confirmation', async () => {
      const { booking, order } = await pendingBooking('WH-6');
      const [a, b] = await Promise.all([
        mockComplete(f.k.api, customer(), order.orderId),
        deliver(simulator().simulateWebhook({ event: 'payment.captured', orderId: order.orderId, paymentId: 'pay_cb_4', amountPaise: order.amount })),
      ]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      expect(await statusOf(booking.id)).toBe('CONFIRMED');
      await f.waitCollection(booking.id);
      expect(await prisma().financialTransaction.count({ where: { bookingId: booking.id, kind: 'TICKET_COLLECTION' } })).toBe(1);
    });

    it('a frontend verification with a forged signature never marks a booking paid', async () => {
      const { booking, order } = await pendingBooking('WH-7');
      const res = await f.k.api.post('/payments/verify', customer().token, { razorpayOrderId: order.orderId, razorpayPaymentId: 'pay_fake', razorpaySignature: 'forged' });
      expect(res.status).toBe(400);
      expect(await statusOf(booking.id)).toBe('PENDING');
    });
  });

  // ───────────────────────── Delayed confirmation ─────────────────────────

  describe('delayed confirmation', () => {
    it('re-checks with the gateway and confirms a payment that was captured after the customer gave up', async () => {
      const { booking, order, payment } = await pendingBooking('DC-1');
      const remote = [{ id: 'pay_late_1', orderId: order.orderId, amountPaise: order.amount, status: 'captured', raw: { source: 'gateway' } }];
      jest.spyOn(MockPaymentGateway.prototype, 'fetchOrderPayments').mockResolvedValue(remote as never);
      const res = await f.k.api.post(`/admin/payments/${payment.id}/recheck`, admin.token, {});
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ checked: true, outcome: 'CONFIRMED', bookingStatus: 'CONFIRMED' });
      expect(await statusOf(booking.id)).toBe('CONFIRMED');
      await f.waitCollection(booking.id);
      // already confirmed: nothing to re-check, nothing duplicated
      expect((await f.k.api.post(`/admin/payments/${payment.id}/recheck`, admin.token, {})).body.data.outcome).toBe('NOT_CHECKABLE');
      expect(await prisma().financialTransaction.count({ where: { bookingId: booking.id, kind: 'TICKET_COLLECTION' } })).toBe(1);
    });

    it('does not confirm when the gateway holds a different amount', async () => {
      const { booking, order, payment } = await pendingBooking('DC-2');
      jest.spyOn(MockPaymentGateway.prototype, 'fetchOrderPayments').mockResolvedValue([{ id: 'pay_x', orderId: order.orderId, amountPaise: order.amount - 1, status: 'captured', raw: {} }] as never);
      const res = await f.k.api.post(`/admin/payments/${payment.id}/recheck`, admin.token, {});
      expect(res.body.data.outcome).toBe('AMOUNT_MISMATCH');
      expect(await statusOf(booking.id)).toBe('PENDING');
    });

    it('the sweep only looks at payments older than the configured delay and confirms the captured ones', async () => {
      const { booking, order, payment } = await pendingBooking('DC-3');
      const spy = jest.spyOn(MockPaymentGateway.prototype, 'fetchOrderPayments').mockResolvedValue([{ id: 'pay_late_2', orderId: order.orderId, amountPaise: order.amount, status: 'captured', raw: {} }] as never);
      const ops = h.app.get(PaymentOpsService);
      expect(await ops.sweep()).toMatchObject({ payments: 0 }); // too young: the customer may still be paying
      expect(spy).not.toHaveBeenCalled();
      await prisma().payment.update({ where: { id: payment.id }, data: { createdAt: new Date(Date.now() - 30 * 60_000) } });
      expect(await ops.sweep()).toMatchObject({ payments: 1, confirmed: 1 });
      expect(await statusOf(booking.id)).toBe('CONFIRMED');
    });

    it('late money for seats that were released is refunded in full, never lost', async () => {
      const { booking, order, payment } = await pendingBooking('DC-4');
      await prisma().booking.update({ where: { id: booking.id }, data: { status: 'EXPIRED' } });
      await prisma().tripSeat.updateMany({ where: { bookingId: booking.id }, data: { status: 'AVAILABLE', bookingId: null, lockExpiresAt: null, lockedByUserId: null } });
      jest.spyOn(MockPaymentGateway.prototype, 'fetchOrderPayments').mockResolvedValue([{ id: 'pay_late_3', orderId: order.orderId, amountPaise: order.amount, status: 'captured', raw: {} }] as never);
      // another customer took the seat meanwhile
      const other = await f.k.staff('CUSTOMER', 'other.customer@test.ipbs.dev');
      const seat = await prisma().tripSeat.findFirstOrThrow({ where: { tripId: booking.id ? (await prisma().booking.findUniqueOrThrow({ where: { id: booking.id } })).tripId : '', seatNumber: 'L1' } });
      await prisma().tripSeat.update({ where: { id: seat.id }, data: { status: 'BOOKED', lockedByUserId: other.id } });

      const res = await f.k.api.post(`/admin/payments/${payment.id}/recheck`, admin.token, {});
      expect(res.body.data).toMatchObject({ outcome: 'CONFIRMED', bookingStatus: 'REFUND_INITIATED' });
      const refund = await prisma().refund.findFirstOrThrow({ where: { paymentId: payment.id } });
      expect(refund).toMatchObject({ status: 'PROCESSED' });
      expect(Number(refund.amount)).toBe(Number(payment.amount));
    });
  });

  // ───────────────────────── Refunds ─────────────────────────

  describe('refund requests', () => {
    it('partial refunds need an independent approver, are capped at what was paid and reverse the ledger', async () => {
      const { w, booking, payment } = await paidBooking('RF-1');
      const total = Number(payment.amount);
      const part = Math.round(total * 0.3 * 100) / 100;

      const req = await requestRefund(admin, booking.id, part);
      expect(req.status).toBe(201);
      expect(req.body.data).toMatchObject({ status: 'PENDING_APPROVAL', amount: part });
      expect(await prisma().refund.count({ where: { paymentId: payment.id } })).toBe(0); // nothing moves before approval

      const self = await f.k.api.post(`/admin/refund-requests/${req.body.data.id}/approve`, admin.token, {});
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');

      const ok = await f.k.api.post(`/admin/refund-requests/${req.body.data.id}/approve`, approver.token, { note: 'Approved' });
      expect(ok.status).toBe(200);
      expect(ok.body.data).toMatchObject({ status: 'PROCESSED', refundStatus: 'PROCESSED' });
      const refund = await prisma().refund.findUniqueOrThrow({ where: { id: ok.body.data.refundId } });
      expect(Number(refund.amount)).toBe(part);
      expect((await prisma().payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('SUCCESS'); // partial: not REFUNDED

      const [txn] = await waitRefundTxn(refund.id);
      expect(f.balanced(txn)).toBe(true);
      // the original collection stays untouched (immutable) – the reversal is a separate transaction
      expect(await prisma().financialTransaction.count({ where: { bookingId: booking.id, kind: 'TICKET_COLLECTION' } })).toBe(1);
      expect(txn.ownerId).toBe(w.owner.id);

      // cap: what is left can be refunded, one paisa more cannot
      const left = Math.round((total - part) * 100) / 100;
      const tooMuch = await requestRefund(admin, booking.id, left + 0.01);
      expect(tooMuch.status).toBe(422);
      expect(tooMuch.body.error.code).toBe('REFUND_EXCEEDS_REFUNDABLE');
      const rest = await requestRefund(admin, booking.id, left);
      expect(rest.status).toBe(201);
      expect((await f.k.api.post(`/admin/refund-requests/${rest.body.data.id}/approve`, approver.token, {})).status).toBe(200);
      expect((await prisma().payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('REFUNDED');
      expect((await requestRefund(admin, booking.id, 0.01)).status).toBe(422);
    });

    it('pending requests reserve the refundable amount, and a rejected request frees it', async () => {
      const { booking, payment } = await paidBooking('RF-2');
      const total = Number(payment.amount);
      const a = await requestRefund(admin, booking.id, total);
      expect(a.status).toBe(201);
      expect((await requestRefund(admin, booking.id, 1)).status).toBe(422);
      const rej = await f.k.api.post(`/admin/refund-requests/${a.body.data.id}/reject`, approver.token, { note: 'Not eligible' });
      expect(rej.status).toBe(200);
      expect(rej.body.data.status).toBe('REJECTED');
      expect((await requestRefund(admin, booking.id, 1)).status).toBe(201);
      // a decided request cannot be decided again
      expect((await f.k.api.post(`/admin/refund-requests/${a.body.data.id}/approve`, approver.token, {})).status).toBe(409);
    });

    it('concurrent refunds can never add up to more than the payment', async () => {
      const { payment } = await paidBooking('RF-3');
      const refunds = h.app.get(RefundsService);
      const half = Math.round(toPaise(payment.amount) * 0.6);
      const results = await Promise.allSettled([
        refunds.issue({ paymentId: payment.id, amountPaise: half, reason: 'A', key: 'race:a' }),
        refunds.issue({ paymentId: payment.id, amountPaise: half, reason: 'B', key: 'race:b' }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.getResponse().code).toBe('REFUND_EXCEEDS_REFUNDABLE');
      // the same key twice is the same refund
      const winner = results[0].status === 'fulfilled' ? 'race:a' : 'race:b';
      const again = await refunds.issue({ paymentId: payment.id, amountPaise: half, reason: 'again', key: winner });
      expect(again?.idempotencyKey).toBe(winner);
      expect(await prisma().refund.count({ where: { paymentId: payment.id } })).toBe(1);
    });

    it('an automatic cancellation refund after a goodwill refund is clamped to what is left', async () => {
      const { booking, payment } = await paidBooking('RF-4');
      const total = Number(payment.amount);
      const req = await requestRefund(admin, booking.id, 100);
      await f.k.api.post(`/admin/refund-requests/${req.body.data.id}/approve`, approver.token, {});
      const cancel = await f.k.api.post(`/bookings/${booking.id}/cancel`, customer().token, { reason: 'Change of plan' });
      expect([200, 201]).toContain(cancel.status);
      const refunds = await prisma().refund.findMany({ where: { paymentId: payment.id, status: { in: ['PENDING', 'PROCESSED'] } } });
      const sum = refunds.reduce((n, r) => n + Math.round(Number(r.amount) * 100), 0);
      expect(sum).toBeLessThanOrEqual(Math.round(total * 100));
    });

    it('a gateway that settles refunds later: PENDING until the callback, then reversed in the ledger exactly once', async () => {
      const { booking, payment } = await paidBooking('RF-5');
      jest.spyOn(MockPaymentGateway.prototype, 'refund').mockResolvedValueOnce({ refundId: 'rfnd_async_1', status: 'PENDING' });
      const req = await requestRefund(admin, booking.id, 100);
      const ok = await f.k.api.post(`/admin/refund-requests/${req.body.data.id}/approve`, approver.token, {});
      expect(ok.body.data).toMatchObject({ status: 'PROCESSED', refundStatus: 'PENDING' });
      const refundId = ok.body.data.refundId as string;
      expect(await prisma().financialTransaction.count({ where: { refundId } })).toBe(0);

      const cb = simulator().simulateWebhook({ event: 'refund.processed', refundId: 'rfnd_async_1' });
      expect((await deliver(cb)).body.data.outcome).toBe('PROCESSED');
      expect((await prisma().refund.findUniqueOrThrow({ where: { id: refundId } })).status).toBe('PROCESSED');
      const [txn] = await waitRefundTxn(refundId);
      expect(f.balanced(txn)).toBe(true);
      expect((await deliver(cb)).body.data.duplicate).toBe(true);
      expect(await prisma().financialTransaction.count({ where: { refundId, kind: 'REFUND' } })).toBe(1);
      expect((await prisma().payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('SUCCESS');
    });

    it('a failed gateway refund frees the cap and can be retried; a retry that exceeds the cap is refused', async () => {
      const { booking, payment } = await paidBooking('RF-6');
      jest.spyOn(MockPaymentGateway.prototype, 'refund').mockResolvedValueOnce({ refundId: 'rfnd_async_2', status: 'PENDING' });
      const req = await requestRefund(admin, booking.id, 100);
      const ok = await f.k.api.post(`/admin/refund-requests/${req.body.data.id}/approve`, approver.token, {});
      const refundId = ok.body.data.refundId as string;
      await deliver(simulator().simulateWebhook({ event: 'refund.failed', refundId: 'rfnd_async_2', reason: 'Bank rejected' }));
      expect(await prisma().refund.findUniqueOrThrow({ where: { id: refundId } })).toMatchObject({ status: 'FAILED' });
      expect(await prisma().financialTransaction.count({ where: { refundId } })).toBe(0);
      // the customer is still owed this – it is reported
      await f.k.api.post('/admin/reconciliation/scan', admin.token, {});
      expect(await prisma().reconciliationException.count({ where: { kind: 'REFUND_FAILED', refundId } })).toBe(1);

      // someone else takes almost all of the payment meanwhile → the retry would exceed the cap
      const all = Number(payment.amount);
      const big = await requestRefund(admin, booking.id, Math.round((all - 50) * 100) / 100);
      expect((await f.k.api.post(`/admin/refund-requests/${big.body.data.id}/approve`, approver.token, {})).status).toBe(200);
      const blocked = await f.k.api.post(`/admin/refunds/${refundId}/retry`, admin.token, {});
      expect(blocked.status).toBe(422);
      expect(blocked.body.error.code).toBe('REFUND_EXCEEDS_REFUNDABLE');
    });

    it('a failed refund is retried successfully when the cap allows', async () => {
      const { booking } = await paidBooking('RF-7');
      jest.spyOn(MockPaymentGateway.prototype, 'refund').mockRejectedValueOnce(new Error('gateway timeout'));
      const req = await requestRefund(admin, booking.id, 100);
      const ok = await f.k.api.post(`/admin/refund-requests/${req.body.data.id}/approve`, approver.token, {});
      expect(ok.body.data).toMatchObject({ status: 'FAILED', refundStatus: 'FAILED' });
      const retry = await f.k.api.post(`/admin/refund-requests/${req.body.data.id}/retry`, admin.token, {});
      expect(retry.status).toBe(200);
      expect(retry.body.data).toMatchObject({ status: 'PROCESSED', refundStatus: 'PROCESSED' });
      await waitRefundTxn(ok.body.data.refundId);
    });

    it('counter-paid refunds stay owed until staff settle them', async () => {
      const w = await world('RF-8');
      const booking = await holdAndBook(f.k.api, w.fx2, customer(), ['L1']);
      const b = await prisma().booking.findUniqueOrThrow({ where: { id: booking.id } });
      await prisma().booking.update({ where: { id: b.id }, data: { status: 'CONFIRMED', confirmedAt: new Date(), amountPaid: b.totalAmount } });
      await prisma().payment.create({ data: { bookingId: b.id, provider: 'offline', providerOrderId: `offline_${b.id}`, amount: b.totalAmount, status: 'SUCCESS', paidAt: new Date(), method: 'CASH' } });
      const req = await requestRefund(admin, b.id, 100);
      const ok = await f.k.api.post(`/admin/refund-requests/${req.body.data.id}/approve`, approver.token, {});
      expect(ok.body.data.refundStatus).toBe('PENDING');
      const refundId = ok.body.data.refundId as string;
      expect((await f.k.api.post(`/admin/refunds/${refundId}/settle-manual`, admin.token, { reference: 'RCPT-1001' })).status).toBe(200);
      expect((await prisma().refund.findUniqueOrThrow({ where: { id: refundId } })).status).toBe('PROCESSED');
    });
  });

  // ───────────────────────── Isolation & access ─────────────────────────

  describe('owner isolation and permissions', () => {
    it('an owner sees and requests refunds only for their own bookings and cannot approve', async () => {
      const A = await paidBooking('ISO-A');
      const B = await paidBooking('ISO-B');
      const ownerA = await f.k.staff('BUS_OWNER', 'owner.a@test.ipbs.dev', A.w.owner.id);
      const ownerB = await f.k.staff('BUS_OWNER', 'owner.b@test.ipbs.dev', B.w.owner.id);

      expect((await requestRefund(ownerB, A.booking.id, 50)).status).toBe(404);
      const own = await requestRefund(ownerA, A.booking.id, 50);
      expect(own.status).toBe(201);
      expect((await f.k.api.post(`/admin/refund-requests/${own.body.data.id}/approve`, ownerA.token, {})).status).toBe(403); // no refunds.approve

      expect((await f.k.api.get(`/admin/refund-requests/${own.body.data.id}`, ownerB.token)).status).toBe(404);
      const listB = await f.k.api.get('/admin/refund-requests', ownerB.token);
      expect(listB.body.data).toHaveLength(0);
      expect((await f.k.api.get('/admin/refund-requests', ownerB.token, { ownerId: A.w.owner.id })).status).toBe(403);

      const payA = await f.k.api.get('/admin/payments', ownerA.token);
      expect(payA.body.data.map((p: { pnr: string }) => p.pnr)).toEqual([A.booking.pnr]);
      expect((await f.k.api.get(`/admin/payments/${A.payment.id}`, ownerB.token)).status).toBe(404);
      expect((await f.k.api.post(`/admin/payments/${A.payment.id}/recheck`, ownerA.token, {})).status).toBe(403); // payments.manage is platform finance
      expect((await f.k.api.get('/admin/payments/webhook-events', ownerA.token)).status).toBe(403);
    });

    it('payment details never expose gateway payloads or signatures', async () => {
      const { payment } = await paidBooking('ISO-C');
      await prisma().payment.update({ where: { id: payment.id }, data: { rawPayload: { card: { last4: '4242' }, vpa: 'x@upi' }, signature: 'sig-secret' } });
      const res = await f.k.api.get(`/admin/payments/${payment.id}`, admin.token);
      expect(res.status).toBe(200);
      const text = JSON.stringify(res.body);
      expect(text).not.toMatch(/4242|x@upi|sig-secret|rawPayload|signature/);
    });
  });

  describe('live payments gate', () => {
    it('refuses live-mode gateways unless PAYMENTS_LIVE_ENABLED is set; sandbox and mock are unaffected', () => {
      const live = { mode: () => 'live' };
      const sandbox = { mode: () => 'sandbox' };
      delete process.env.PAYMENTS_LIVE_ENABLED;
      expect(isLiveBlocked('PAYMENT' as never, live)).toBe(true);
      expect(isLiveBlocked('PAYMENT' as never, sandbox)).toBe(false);
      expect(isLiveBlocked('PAYMENT' as never, simulator())).toBe(false);
      process.env.PAYMENTS_LIVE_ENABLED = 'true';
      expect(isLiveBlocked('PAYMENT' as never, live)).toBe(false);
      delete process.env.PAYMENTS_LIVE_ENABLED;
    });
  });
});

const toPaise = (v: unknown) => Math.round(Number(v) * 100);
