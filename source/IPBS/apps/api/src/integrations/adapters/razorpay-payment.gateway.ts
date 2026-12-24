import { Injectable } from '@nestjs/common';
import { createHash, createHmac } from 'node:crypto';
import Razorpay from 'razorpay';
import { missingEnv, readEnv } from '../env';
import { HealthResult, IntegrationType } from '../integration.types';
import { PaymentGateway, ProviderEvent, RemotePayment, RemoteRefund } from './interfaces';
import { safeEqual } from './mock-payment.gateway';

/** Razorpay adapter. Credentials: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET (+ RAZORPAY_WEBHOOK_SECRET for webhooks). */
@Injectable()
export class RazorpayPaymentGateway implements PaymentGateway {
  readonly type = IntegrationType.PAYMENT;
  readonly key = 'razorpay';
  readonly label = 'Razorpay';

  private client?: Razorpay;
  private clientFingerprint = '';

  requiredEnv() {
    return ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET'];
  }

  optionalEnv() {
    return ['RAZORPAY_WEBHOOK_SECRET'];
  }

  private sdk(): Razorpay {
    const id = readEnv('RAZORPAY_KEY_ID');
    const secret = readEnv('RAZORPAY_KEY_SECRET');
    const fingerprint = `${id}:${secret.length}`;
    if (!this.client || this.clientFingerprint !== fingerprint) {
      this.client = new Razorpay({ key_id: id, key_secret: secret });
      this.clientFingerprint = fingerprint;
    }
    return this.client;
  }

  async createOrder(input: { amountPaise: number; currency: string; receipt: string; notes?: Record<string, string> }) {
    const order = await this.sdk().orders.create({
      amount: input.amountPaise,
      currency: input.currency,
      receipt: input.receipt,
      notes: input.notes,
    });
    return { orderId: order.id };
  }

  verifySignature(orderId: string, paymentId: string, signature: string) {
    const expected = createHmac('sha256', readEnv('RAZORPAY_KEY_SECRET')).update(`${orderId}|${paymentId}`).digest('hex');
    return safeEqual(expected, signature);
  }

  async fetchPayment(paymentId: string): Promise<RemotePayment> {
    const remote = await this.sdk().payments.fetch(paymentId);
    return {
      id: remote.id,
      orderId: remote.order_id,
      amountPaise: Number(remote.amount),
      status: remote.status,
      raw: JSON.parse(JSON.stringify(remote)),
    };
  }

  async refund(input: { providerPaymentId: string | null; amountPaise: number; reason: string }) {
    if (!input.providerPaymentId) throw new Error('Payment has no gateway payment id to refund');
    const res = await this.sdk().payments.refund(input.providerPaymentId, { amount: input.amountPaise, notes: { reason: input.reason } });
    return { refundId: res.id, status: res.status === 'processed' ? ('PROCESSED' as const) : ('PENDING' as const) };
  }

  /** Test keys (rzp_test_…) are Razorpay's sandbox; only rzp_live_… keys move real money. */
  mode() {
    return readEnv('RAZORPAY_KEY_ID').startsWith('rzp_live_') ? ('live' as const) : ('sandbox' as const);
  }

  async fetchOrderPayments(orderId: string): Promise<RemotePayment[]> {
    const res = await this.sdk().orders.fetchPayments(orderId);
    return (res.items ?? []).map((p) => ({ id: p.id, orderId: p.order_id, amountPaise: Number(p.amount), status: p.status, raw: JSON.parse(JSON.stringify(p)) }));
  }

  async fetchRefund(providerRefundId: string, providerPaymentId: string | null): Promise<RemoteRefund> {
    if (!providerPaymentId) throw new Error('Payment has no gateway payment id');
    const r = await this.sdk().payments.fetchRefund(providerPaymentId, providerRefundId);
    return { id: r.id, paymentId: r.payment_id ?? providerPaymentId, amountPaise: Number(r.amount), status: r.status === 'processed' ? 'PROCESSED' : r.status === 'failed' ? 'FAILED' : 'PENDING' };
  }

  readonly webhookSignatureHeader = 'x-razorpay-signature';

  parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): ProviderEvent {
    const event = JSON.parse(rawBody.toString('utf8')) as { event?: string; payload?: { payment?: { entity?: Record<string, unknown> }; refund?: { entity?: Record<string, unknown> } } };
    // Razorpay re-sends an event with the same id; fall back to a content hash so replays still dedupe.
    const eventId = headers['x-razorpay-event-id'] ?? `sha256:${createHash('sha256').update(rawBody).digest('hex')}`;
    const type = event.event ?? 'unknown';
    const pay = event.payload?.payment?.entity as { id?: string; order_id?: string; amount?: number; error_description?: string } | undefined;
    const ref = event.payload?.refund?.entity as { id?: string; payment_id?: string; amount?: number } | undefined;
    const kind = ({ 'payment.captured': 'PAYMENT_CAPTURED', 'payment.failed': 'PAYMENT_FAILED', 'refund.processed': 'REFUND_PROCESSED', 'refund.failed': 'REFUND_FAILED' } as const)[type as 'payment.captured'] ?? 'IGNORED';
    return {
      eventId, kind, type,
      providerOrderId: pay?.order_id, providerPaymentId: pay?.id ?? ref?.payment_id,
      providerRefundId: ref?.id, amountPaise: Number(pay?.amount ?? ref?.amount) || undefined, failureReason: pay?.error_description,
    };
  }

  webhookEnabled() {
    return !!readEnv('RAZORPAY_WEBHOOK_SECRET');
  }

  verifyWebhook(rawBody: Buffer, signature: string) {
    const secret = readEnv('RAZORPAY_WEBHOOK_SECRET');
    if (!secret) return false;
    return safeEqual(createHmac('sha256', secret).update(rawBody).digest('hex'), signature);
  }

  publicConfig() {
    return { keyId: readEnv('RAZORPAY_KEY_ID') || null };
  }

  async healthCheck(): Promise<HealthResult> {
    const missing = missingEnv(this.requiredEnv());
    if (missing.length) {
      return { ok: false, status: 'NOT_CONFIGURED', message: 'Required environment variables are missing.', missingEnv: missing };
    }
    const started = Date.now();
    try {
      await Promise.race([
        this.sdk().orders.all({ count: 1 }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
      ]);
      return { ok: true, status: 'OK', message: 'Razorpay credentials accepted.', latencyMs: Date.now() - started };
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode;
      return {
        ok: false,
        status: 'FAILED',
        message: code ? `Razorpay rejected the request (HTTP ${code}).` : 'Could not reach Razorpay.',
        latencyMs: Date.now() - started,
      };
    }
  }
}
