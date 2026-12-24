import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import PDFDocument from 'pdfkit';
import { toCsv } from '../../common/utils';
import { HealthResult, IntegrationType } from '../integration.types';
import {
  AccountingExport,
  AccountingProvider,
  AnalyticsProvider,
  GeoPoint,
  GpsProvider,
  InvoiceData,
  InvoiceProvider,
  LedgerExportRow,
  MapsProvider,
} from './interfaces';
import { Outbox } from './outbox';

const ok = (message: string) => async (): Promise<HealthResult> => ({ ok: true, status: 'OK', message });

/** Deterministic number in [0, 1) derived from a string. */
const unit = (seed: string, salt: string) => createHash('sha256').update(`${salt}:${seed}`).digest().readUInt32BE(0) / 2 ** 32;
const round = (n: number, dp = 6) => Math.round(n * 10 ** dp) / 10 ** dp;

@Injectable()
export class MockMapsProvider implements MapsProvider {
  readonly type = IntegrationType.MAPS;
  readonly key = 'mock';
  readonly label = 'Mock maps (deterministic)';
  requiredEnv() { return []; }
  healthCheck = ok('Mock maps provider returns deterministic data.');

  async geocode(address: string) {
    const text = address.trim();
    if (!text) return null;
    return {
      lat: round(18 + unit(text, 'lat') * 5),
      lng: round(73 + unit(text, 'lng') * 4),
      formattedAddress: text,
    };
  }

  async reverseGeocode(point: GeoPoint) {
    return { formattedAddress: `Mock address near ${point.lat.toFixed(4)}, ${point.lng.toFixed(4)}` };
  }

  async distance(from: GeoPoint, to: GeoPoint) {
    const rad = (d: number) => (d * Math.PI) / 180;
    const dLat = rad(to.lat - from.lat);
    const dLng = rad(to.lng - from.lng);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.sin(dLng / 2) ** 2;
    const straight = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const distanceKm = round(straight * 1.25, 1);
    return { distanceKm, durationMinutes: Math.round((distanceKm / 50) * 60) };
  }
}

@Injectable()
export class MockGpsProvider implements GpsProvider {
  readonly type = IntegrationType.GPS;
  readonly key = 'mock';
  readonly label = 'Mock GPS (deterministic)';
  requiredEnv() { return []; }
  healthCheck = ok('Mock GPS provider returns deterministic positions.');

  async getVehicleLocation(busId: string) {
    // Position is a stable point on the Indore→Pune corridor.
    const t = unit(busId, 'route');
    return {
      busId,
      lat: round(22.7196 + (18.5204 - 22.7196) * t),
      lng: round(75.8577 + (73.8567 - 75.8577) * t),
      speedKph: Math.round(40 + unit(busId, 'speed') * 40),
      heading: Math.round(200 + unit(busId, 'heading') * 20),
      recordedAt: new Date().toISOString(),
    };
  }
}

@Injectable()
export class MockAccountingProvider implements AccountingProvider {
  readonly type = IntegrationType.ACCOUNTING;
  readonly key = 'mock';
  readonly label = 'Mock accounting (CSV export)';
  requiredEnv() { return []; }
  healthCheck = ok('Mock accounting provider builds CSV exports locally.');

  async exportTransactions(rows: LedgerExportRow[]): Promise<AccountingExport> {
    const csvRows = rows.map((r) => ({
      transaction_id: r.transactionId,
      occurred_at: r.occurredAt,
      kind: r.kind,
      description: /^[=+\-@\t\r]/.test(r.description) ? `'${r.description}` : r.description,
      owner_id: r.ownerId ?? '',
      booking_id: r.bookingId ?? '',
      account: r.account,
      direction: r.direction,
      amount: r.amount.toFixed(2),
      currency: r.currency,
    }));
    const header = 'transaction_id,occurred_at,kind,description,owner_id,booking_id,account,direction,amount,currency';
    const sum = (dir: string) => rows.filter((r) => r.direction === dir).reduce((s, r) => s + r.amount, 0);
    return {
      filename: `ledger-export-${new Date().toISOString().slice(0, 10)}.csv`,
      contentType: 'text/csv; charset=utf-8',
      content: csvRows.length ? toCsv(csvRows) : header,
      summary: {
        transactions: new Set(rows.map((r) => r.transactionId)).size,
        lines: rows.length,
        totalDebit: round(sum('DEBIT'), 2),
        totalCredit: round(sum('CREDIT'), 2),
      },
    };
  }
}

@Injectable()
export class MockAnalyticsProvider implements AnalyticsProvider {
  readonly type = IntegrationType.ANALYTICS;
  readonly key = 'mock';
  readonly label = 'Mock analytics sink (logs only)';
  readonly events = new Outbox<{ name: string; properties?: Record<string, unknown>; ownerId?: string | null; userId?: string | null; at: Date }>();
  private readonly logger = new Logger('AnalyticsMock');
  requiredEnv() { return []; }
  healthCheck = ok('Analytics sink logs events locally.');

  async track(event: Parameters<AnalyticsProvider['track']>[0]) {
    this.events.record({ ...event, at: new Date() });
    this.logger.log(`[analytics] ${event.name} ${JSON.stringify(event.properties ?? {})}`);
  }
}

const NAVY = '#123B63';
const INK = '#172033';
const MUTED = '#64748B';

/** Local, real invoice generator (pdfkit) – no external service involved. */
@Injectable()
export class InternalInvoiceProvider implements InvoiceProvider {
  readonly type = IntegrationType.INVOICE;
  readonly key = 'internal';
  readonly label = 'Internal PDF invoice';
  requiredEnv() { return []; }
  healthCheck = ok('Invoices are rendered locally with pdfkit.');

  async generate(d: InvoiceData) {
    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Invoice ${d.invoiceNumber}`, Author: d.businessName } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
    const W = doc.page.width - 80;
    const money = (n: number) => `${d.currency} ${n.toFixed(2)}`;

    doc.font('Helvetica-Bold').fontSize(22).fillColor(NAVY).text(d.businessName, 40, 40);
    doc.font('Helvetica-Bold').fontSize(14).text('TAX INVOICE', 40, 44, { width: W, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor(MUTED)
      .text(`Invoice no: ${d.invoiceNumber}`, 40, 66, { width: W, align: 'right' })
      .text(`Date: ${d.issuedAt.toISOString().slice(0, 10)}`, 40, 78, { width: W, align: 'right' });
    doc.text(`Operated by ${d.ownerName}`, 40, 70);
    doc.moveTo(40, 100).lineTo(40 + W, 100).strokeColor('#E2E8F0').stroke();

    let y = 115;
    const field = (label: string, value: string, x: number, yy: number) => {
      doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(label.toUpperCase(), x, yy);
      doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(value, x, yy + 11, { width: 240 });
    };
    field('Billed to', `${d.customerName} (${d.customerEmail})`, 40, y);
    field('PNR', `${d.pnr}  •  ${d.status}`, 300, y);
    y += 38;
    field('Journey', d.route, 40, y);
    field('Departure', d.departure, 300, y);
    y += 38;
    field('Boarding', d.boarding, 40, y);
    field('Dropping', d.dropping, 300, y);
    y += 38;
    field('Bus', d.busName, 40, y);
    y += 44;

    doc.moveTo(40, y).lineTo(40 + W, y).strokeColor('#E2E8F0').stroke();
    y += 8;
    doc.font('Helvetica-Bold').fontSize(9).fillColor(MUTED).text('PASSENGER', 40, y).text('SEAT', 250, y).text('FARE', 40, y, { width: W, align: 'right' });
    y += 18;
    doc.font('Helvetica').fontSize(10).fillColor(INK);
    for (const p of d.passengers) {
      doc.text(p.name, 40, y, { width: 200 }).text(p.seat, 250, y).text(money(p.fare), 40, y, { width: W, align: 'right' });
      y += 18;
    }
    y += 6;
    doc.moveTo(40, y).lineTo(40 + W, y).strokeColor('#E2E8F0').stroke();
    y += 10;
    const row = (label: string, value: string, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 12 : 10).fillColor(bold ? NAVY : INK);
      doc.text(label, 300, y, { width: 150 }).text(value, 40, y, { width: W, align: 'right' });
      y += bold ? 20 : 16;
    };
    row('Base fare', money(d.baseFare));
    row('Taxes', money(d.taxes));
    row('Convenience fee', money(d.convenienceFee));
    if (d.discount > 0) row('Discount', `- ${money(d.discount)}`);
    row('Total', money(d.total), true);
    row('Amount paid', money(d.amountPaid));
    if (d.paymentReference) row('Payment reference', d.paymentReference);

    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text('This is a computer generated invoice and needs no signature.', 40, doc.page.height - 70, { width: W, align: 'center' });
    doc.end();
    return { filename: `${d.invoiceNumber}.pdf`, contentType: 'application/pdf', content: await done };
  }
}
