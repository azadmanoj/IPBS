import { IntegrationAdapter, IntegrationType } from '../integration.types';

// ───────────────────────── Payment ─────────────────────────

export interface RemotePayment {
  id: string;
  orderId: string;
  amountPaise: number;
  status: string;
  raw: unknown;
}

/** Provider-neutral callback event; every adapter maps its own webhook format onto this. */
export interface ProviderEvent {
  /** Unique per delivery-independent event (providers retry the same event with the same id). */
  eventId: string;
  kind: 'PAYMENT_CAPTURED' | 'PAYMENT_FAILED' | 'REFUND_PROCESSED' | 'REFUND_FAILED' | 'IGNORED';
  type: string;
  providerOrderId?: string;
  providerPaymentId?: string;
  providerRefundId?: string;
  amountPaise?: number;
  failureReason?: string;
}

export interface RemoteRefund {
  id: string;
  paymentId: string | null;
  amountPaise: number;
  status: 'PROCESSED' | 'PENDING' | 'FAILED';
}

export type PaymentMode = 'mock' | 'sandbox' | 'live';

export interface PaymentGateway extends IntegrationAdapter {
  readonly type: typeof IntegrationType.PAYMENT;
  createOrder(input: { amountPaise: number; currency: string; receipt: string; notes?: Record<string, string> }): Promise<{ orderId: string }>;
  /** Constant-time check of the client-side payment signature. */
  verifySignature(orderId: string, paymentId: string, signature: string): boolean;
  /** Server-side confirmation with the gateway. `null` when the gateway has no remote record (mock). */
  fetchPayment(paymentId: string): Promise<RemotePayment | null>;
  /** Gateways that settle refunds later answer `PENDING`; the final state arrives by webhook or `fetchRefund`. */
  refund(input: { providerPaymentId: string | null; amountPaise: number; reason: string }): Promise<{ refundId: string; status?: 'PROCESSED' | 'PENDING' }>;
  /** Sandbox keys and the mock never move real money; only `live` does. Live is refused unless explicitly enabled (PAYMENTS_LIVE_ENABLED). */
  mode(): PaymentMode;
  /** True when the gateway can receive webhooks and a webhook secret is available. */
  webhookEnabled(): boolean;
  /** Name of the HTTP header that carries the webhook signature. */
  readonly webhookSignatureHeader: string;
  verifyWebhook(rawBody: Buffer, signature: string): boolean;
  /** Maps a signature-verified callback body onto the neutral event shape. */
  parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): ProviderEvent;
  /** Every payment the gateway holds for an order (delayed-confirmation check). `null` when the gateway keeps no remote record (mock). */
  fetchOrderPayments(orderId: string): Promise<RemotePayment[] | null>;
  /** Current state of a refund at the gateway. `null` when the gateway keeps no remote record. */
  fetchRefund(providerRefundId: string, providerPaymentId: string | null): Promise<RemoteRefund | null>;
  /** Public, non-secret values safe to hand to browsers (e.g. the key id). */
  publicConfig(): { keyId: string | null };
}

/** Local simulation helpers exposed only by the mock gateway. */
export interface MockPaymentSimulator {
  simulateCheckout(orderId: string): { paymentId: string; signature: string };
  /** A correctly signed provider callback, as the gateway would deliver it. */
  simulateWebhook(event: { id?: string; event: string; orderId?: string; paymentId?: string; refundId?: string; amountPaise?: number; reason?: string }): { body: Buffer; headers: Record<string, string> };
}

export const isMockSimulator = (gw: unknown): gw is PaymentGateway & MockPaymentSimulator =>
  typeof (gw as Partial<MockPaymentSimulator>)?.simulateCheckout === 'function';

// ───────────────────────── Messaging ─────────────────────────

export interface MessageResult {
  accepted: boolean;
  providerMessageId?: string;
}

export interface SmsProvider extends IntegrationAdapter {
  readonly type: typeof IntegrationType.SMS;
  send(msg: { to: string; body: string; ownerId?: string | null; settings?: Record<string, unknown> | null }): Promise<MessageResult>;
}

export interface EmailProvider extends IntegrationAdapter {
  readonly type: typeof IntegrationType.EMAIL;
  send(msg: { to: string; subject: string; text: string; html?: string; ownerId?: string | null; settings?: Record<string, unknown> | null }): Promise<MessageResult>;
}

export interface WhatsAppProvider extends IntegrationAdapter {
  readonly type: typeof IntegrationType.WHATSAPP;
  send(msg: { to: string; body: string; templateCode?: string; ownerId?: string | null; settings?: Record<string, unknown> | null }): Promise<MessageResult>;
}

// ───────────────────────── Maps / GPS ─────────────────────────

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface MapsProvider extends IntegrationAdapter {
  readonly type: typeof IntegrationType.MAPS;
  geocode(address: string): Promise<(GeoPoint & { formattedAddress: string }) | null>;
  reverseGeocode(point: GeoPoint): Promise<{ formattedAddress: string } | null>;
  distance(from: GeoPoint, to: GeoPoint): Promise<{ distanceKm: number; durationMinutes: number }>;
}

export interface VehicleLocation extends GeoPoint {
  busId: string;
  speedKph: number;
  heading: number;
  recordedAt: string;
}

export interface GpsProvider extends IntegrationAdapter {
  readonly type: typeof IntegrationType.GPS;
  getVehicleLocation(busId: string): Promise<VehicleLocation | null>;
}

// ───────────────────────── Accounting / invoice / analytics ─────────────────────────

export interface LedgerExportRow {
  transactionId: string;
  occurredAt: Date;
  kind: string;
  description: string;
  ownerId: string | null;
  bookingId: string | null;
  account: string;
  direction: string;
  amount: number;
  currency: string;
}

export interface AccountingExport {
  filename: string;
  contentType: string;
  content: string;
  summary: { transactions: number; lines: number; totalDebit: number; totalCredit: number };
}

export interface AccountingProvider extends IntegrationAdapter {
  readonly type: typeof IntegrationType.ACCOUNTING;
  exportTransactions(rows: LedgerExportRow[]): Promise<AccountingExport>;
}

export interface InvoiceData {
  invoiceNumber: string;
  issuedAt: Date;
  businessName: string;
  ownerName: string;
  pnr: string;
  status: string;
  customerName: string;
  customerEmail: string;
  route: string;
  departure: string;
  boarding: string;
  dropping: string;
  busName: string;
  passengers: Array<{ name: string; seat: string; fare: number }>;
  currency: string;
  baseFare: number;
  taxes: number;
  convenienceFee: number;
  discount: number;
  total: number;
  amountPaid: number;
  paymentReference: string | null;
}

export interface InvoiceProvider extends IntegrationAdapter {
  readonly type: typeof IntegrationType.INVOICE;
  generate(data: InvoiceData): Promise<{ filename: string; contentType: string; content: Buffer }>;
}

export interface AnalyticsProvider extends IntegrationAdapter {
  readonly type: typeof IntegrationType.ANALYTICS;
  track(event: { name: string; properties?: Record<string, unknown>; ownerId?: string | null; userId?: string | null }): Promise<void>;
}

export type AnyAdapter =
  | PaymentGateway
  | SmsProvider
  | EmailProvider
  | WhatsAppProvider
  | MapsProvider
  | GpsProvider
  | AccountingProvider
  | InvoiceProvider
  | AnalyticsProvider;
