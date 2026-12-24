import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { SHA256 } from '../../common/utils';
import { Env } from '../../config/env';
import { HealthResult, IntegrationType } from '../integration.types';
import { MockPaymentSimulator, PaymentGateway, ProviderEvent, RemotePayment } from './interfaces';

export const safeEqual = (a: string, b: string): boolean => {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};

/** Local-development gateway: orders and payments are simulated, signatures use a server-private secret. */
@Injectable()
export class MockPaymentGateway implements PaymentGateway, MockPaymentSimulator {
  readonly type = IntegrationType.PAYMENT;
  readonly key = 'mock';
  readonly label = 'Mock payments (development only)';

  constructor(private readonly config: ConfigService<Env, true>) {}

  requiredEnv() {
    return [];
  }

  /** Derived private secret so clients can never forge a signature. */
  private sign(orderId: string, paymentId: string): string {
    const secret = SHA256(`ipbs-mock-payments:${this.config.get('JWT_REFRESH_SECRET', { infer: true })}`);
    return createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
  }

  async createOrder() {
    return { orderId: `order_mock_${randomBytes(9).toString('hex')}` };
  }

  verifySignature(orderId: string, paymentId: string, signature: string) {
    return safeEqual(this.sign(orderId, paymentId), signature);
  }

  async fetchPayment(): Promise<RemotePayment | null> {
    return null;
  }

  async fetchOrderPayments() {
    return null;
  }

  async fetchRefund() {
    return null;
  }

  async refund(): Promise<{ refundId: string; status?: 'PROCESSED' | 'PENDING' }> {
    return { refundId: `rfnd_mock_${randomBytes(8).toString('hex')}`, status: 'PROCESSED' };
  }

  mode() {
    return 'mock' as const;
  }

  readonly webhookSignatureHeader = 'x-mock-signature';

  /** Separate derived secret: a mock webhook can only be produced by code that holds the server's own secrets. */
  private webhookSecret(): string {
    return SHA256(`ipbs-mock-webhooks:${this.config.get('JWT_REFRESH_SECRET', { infer: true })}`);
  }

  webhookEnabled() {
    return true;
  }

  verifyWebhook(rawBody: Buffer, signature: string) {
    return safeEqual(createHmac('sha256', this.webhookSecret()).update(rawBody).digest('hex'), signature);
  }

  parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): ProviderEvent {
    const body = JSON.parse(rawBody.toString('utf8')) as { id?: string; event?: string; order_id?: string; payment_id?: string; refund_id?: string; amount?: number; reason?: string };
    const eventId = headers['x-mock-event-id'] ?? body.id;
    if (!eventId) throw new Error('Webhook has no event id');
    const type = body.event ?? 'unknown';
    const kind = ({ 'payment.captured': 'PAYMENT_CAPTURED', 'payment.failed': 'PAYMENT_FAILED', 'refund.processed': 'REFUND_PROCESSED', 'refund.failed': 'REFUND_FAILED' } as const)[type as 'payment.captured'] ?? 'IGNORED';
    return { eventId, kind, type, providerOrderId: body.order_id, providerPaymentId: body.payment_id, providerRefundId: body.refund_id, amountPaise: body.amount, failureReason: body.reason };
  }

  simulateWebhook(event: { id?: string; event: string; orderId?: string; paymentId?: string; refundId?: string; amountPaise?: number; reason?: string }) {
    const id = event.id ?? `evt_mock_${randomBytes(8).toString('hex')}`;
    const body = Buffer.from(JSON.stringify({ id, event: event.event, order_id: event.orderId, payment_id: event.paymentId, refund_id: event.refundId, amount: event.amountPaise, reason: event.reason }));
    const signature = createHmac('sha256', this.webhookSecret()).update(body).digest('hex');
    return { body, headers: { 'x-mock-signature': signature, 'x-mock-event-id': id } };
  }

  publicConfig() {
    return { keyId: null };
  }

  simulateCheckout(orderId: string) {
    const paymentId = `pay_mock_${randomBytes(9).toString('hex')}`;
    return { paymentId, signature: this.sign(orderId, paymentId) };
  }

  async healthCheck(): Promise<HealthResult> {
    return { ok: true, status: 'OK', message: 'Mock gateway is always available (not for production use).' };
  }
}
