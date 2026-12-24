import { BadRequestException, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { toPaise } from '../common/utils';
import { ProviderEvent } from '../integrations/adapters/interfaces';
import { IntegrationRegistry } from '../integrations/integration.registry';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentsService } from './payments.service';
import { RefundsService } from './refunds.service';

/** A delivery that was claimed but never finished (process crashed) can be taken over after this long. */
const STALE_CLAIM_MS = 2 * 60_000;

interface Outcome {
  status: 'PROCESSED' | 'IGNORED';
  note?: string;
  paymentId?: string;
  refundId?: string;
}

/**
 * Provider callbacks (webhooks), for every gateway adapter.
 *  1. The signature is verified over the raw body before anything is read from it; unverified bodies are rejected and not stored.
 *  2. Each event is stored once under (provider, eventId). Redeliveries and replays are acknowledged without being processed again;
 *     a delivery that failed is retried by the provider and processed on the next attempt.
 *  3. A booking is only ever marked paid from here (or from the signed client verification with a gateway round trip) – never from
 *     an unverified frontend call – and only when the amount matches what the server asked the customer to pay.
 */
@Injectable()
export class PaymentWebhooksService {
  private readonly logger = new Logger(PaymentWebhooksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: IntegrationRegistry,
    private readonly payments: PaymentsService,
    private readonly refunds: RefundsService,
  ) {}

  async handle(provider: string, rawBody: Buffer | undefined, headers: Record<string, string | undefined>) {
    let gateway;
    try {
      gateway = this.registry.paymentGatewayByKey(provider);
    } catch {
      throw new NotFoundException();
    }
    if (!gateway.webhookEnabled() || !(await this.registry.isProviderEnabled('PAYMENT', provider))) throw new NotFoundException();
    const signature = headers[gateway.webhookSignatureHeader];
    if (!rawBody || !signature) throw new BadRequestException('Missing webhook payload or signature');
    if (!gateway.verifyWebhook(rawBody, signature)) throw new BadRequestException('Invalid webhook signature');

    let event: ProviderEvent;
    try {
      event = gateway.parseWebhook(rawBody, headers);
    } catch {
      throw new BadRequestException('Unreadable webhook payload');
    }

    const claim = await this.claim(provider, event, rawBody);
    if (!claim) return { received: true, duplicate: true };

    try {
      const outcome = await this.process(provider, event);
      await this.prisma.paymentWebhookEvent.update({
        where: { id: claim },
        data: { status: outcome.status, error: outcome.note ?? null, processedAt: new Date(), paymentId: outcome.paymentId, refundId: outcome.refundId },
      });
      return { received: true, duplicate: false, outcome: outcome.status };
    } catch (err) {
      this.logger.error(`Webhook ${provider}/${event.eventId} failed: ${(err as Error).message}`);
      await this.prisma.paymentWebhookEvent.update({ where: { id: claim }, data: { status: 'FAILED', error: (err as Error).message.slice(0, 300) } });
      // 5xx makes the provider redeliver the same event, which is then processed again.
      throw new InternalServerErrorException('Webhook processing failed; it will be retried.');
    }
  }

  /** Returns the event row id when this delivery should be processed, or null when it is a duplicate. */
  private async claim(provider: string, event: ProviderEvent, rawBody: Buffer): Promise<string | null> {
    const payloadHash = createHash('sha256').update(rawBody).digest('hex');
    try {
      const row = await this.prisma.paymentWebhookEvent.create({ data: { provider, eventId: event.eventId, eventType: event.type, payloadHash } });
      return row.id;
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== 'P2002') throw e;
    }
    const existing = await this.prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { provider_eventId: { provider, eventId: event.eventId } } });
    // Only failed (or abandoned) deliveries are processed again; the atomic update lets exactly one concurrent redelivery win.
    const won = await this.prisma.paymentWebhookEvent.updateMany({
      where: { id: existing.id, OR: [{ status: 'FAILED' }, { status: 'RECEIVED', receivedAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) } }] },
      data: { status: 'RECEIVED', attempts: { increment: 1 }, receivedAt: new Date(), error: null },
    });
    return won.count ? existing.id : null;
  }

  private async process(provider: string, event: ProviderEvent): Promise<Outcome> {
    switch (event.kind) {
      case 'PAYMENT_CAPTURED': return this.captured(provider, event);
      case 'PAYMENT_FAILED': return this.failed(event);
      case 'REFUND_PROCESSED':
      case 'REFUND_FAILED': return this.refundEvent(event);
      default: return { status: 'IGNORED', note: `Event ${event.type} is not used.` };
    }
  }

  private async captured(provider: string, e: ProviderEvent): Promise<Outcome> {
    if (!e.providerOrderId || !e.providerPaymentId) return { status: 'IGNORED', note: 'No order or payment id in the event.' };
    const payment = await this.prisma.payment.findUnique({ where: { providerOrderId: e.providerOrderId } });
    if (!payment) return { status: 'IGNORED', note: 'Unknown order.' };
    if (payment.provider !== provider) return { status: 'IGNORED', note: 'Order belongs to a different provider.', paymentId: payment.id };
    // The captured amount must equal what the server asked for; anything else is left for reconciliation, never auto-confirmed.
    if (e.amountPaise !== toPaise(payment.amount)) return { status: 'IGNORED', note: `AMOUNT_MISMATCH: captured ${e.amountPaise}, expected ${toPaise(payment.amount)} paise.`, paymentId: payment.id };
    if (payment.status === 'SUCCESS' && payment.providerPaymentId === e.providerPaymentId) return { status: 'IGNORED', note: 'Payment was already confirmed.', paymentId: payment.id };
    await this.payments.confirm(payment.id, e.providerPaymentId, null, { source: 'webhook', eventId: e.eventId } as Prisma.InputJsonValue);
    return { status: 'PROCESSED', paymentId: payment.id };
  }

  private async failed(e: ProviderEvent): Promise<Outcome> {
    if (!e.providerOrderId) return { status: 'IGNORED', note: 'No order id in the event.' };
    const payment = await this.prisma.payment.findUnique({ where: { providerOrderId: e.providerOrderId } });
    if (!payment) return { status: 'IGNORED', note: 'Unknown order.' };
    // A payment that already succeeded is never downgraded (markFailed only moves CREATED → FAILED).
    await this.payments.markFailed(e.providerOrderId, e.failureReason ?? 'Payment failed');
    return { status: 'PROCESSED', paymentId: payment.id };
  }

  private async refundEvent(e: ProviderEvent): Promise<Outcome> {
    if (!e.providerRefundId) return { status: 'IGNORED', note: 'No refund id in the event.' };
    const refund = await this.prisma.refund.findUnique({ where: { providerRefundId: e.providerRefundId } });
    if (!refund) return { status: 'IGNORED', note: 'Unknown refund.' };
    const r = await this.refunds.applyProviderOutcome(refund.id, e.kind === 'REFUND_PROCESSED' ? 'PROCESSED' : 'FAILED', { providerRefundId: e.providerRefundId, reason: e.failureReason });
    return { status: r.changed ? 'PROCESSED' : 'IGNORED', note: r.conflict ?? (r.changed ? undefined : 'Refund already in that state.'), refundId: refund.id, paymentId: refund.paymentId };
  }
}
