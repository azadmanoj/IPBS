import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import * as QRCode from 'qrcode';
import { ConfigEngine } from '../platform/config/config.engine';
import { BookingsService, BookingFull } from './bookings.service';
import { RefundPolicy } from './refund-policy';

const NAVY = '#123B63';
const ORANGE = '#F59E0B';
const INK = '#172033';
const MUTED = '#64748B';

let TZ = 'UTC';
let LOCALE = 'en-IN';
const fmtDateTime = (d: Date) =>
  d.toLocaleString(LOCALE, { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
const fmtDate = (d: Date) => d.toLocaleDateString(LOCALE, { timeZone: TZ, weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });

@Injectable()
export class TicketService {
  constructor(
    private readonly bookings: BookingsService,
    private readonly engine: ConfigEngine,
    private readonly refundPolicy: RefundPolicy,
  ) {}

  async render(b: BookingFull): Promise<Buffer> {
    const ctx = { ownerId: b.ownerId, busId: b.trip.busId, routeId: b.trip.routeId, tripId: b.tripId };
    const [tz, locale, brand, supportEmail, supportPhone, reportMinutes, policy] = await Promise.all([
      this.engine.get('platform.timezone', ctx),
      this.engine.get('platform.locale', ctx),
      this.engine.get('business.display_name', ctx),
      this.engine.get('business.support_email', ctx),
      this.engine.get('business.support_phone', ctx),
      this.engine.get('booking.reporting_minutes_before_boarding', ctx),
      this.refundPolicy.describe(ctx),
    ]);
    [TZ, LOCALE] = [tz, locale];
    // Standard PDF fonts cannot draw currency symbols such as the rupee sign, so amounts print with the ISO code.
    const money = (n: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: b.currency, currencyDisplay: 'code' }).format(n);
    const dto = await this.bookings.toDto(b, false);
    const qr = await QRCode.toBuffer(this.bookings.verifyUrl(b.pnr), { margin: 1, width: 220 });

    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `${brand} Ticket ${b.pnr}`, Author: brand } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

    const W = doc.page.width - 80;

    // Header band
    doc.rect(40, 40, W, 70).fill(NAVY);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(26).text(brand, 58, 62, { width: W / 2 });
    doc.font('Helvetica-Bold').fontSize(11).fillColor(ORANGE).text('E-TICKET', 40, 58, { width: W - 18, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#FFFFFF').text(`PNR ${b.pnr}`, 40, 76, { width: W - 18, align: 'right' });
    doc.fillColor(INK);

    // Route
    let y = 130;
    doc.font('Helvetica-Bold').fontSize(20).fillColor(NAVY).text(`${dto.trip.source}  →  ${dto.trip.destination}`, 40, y);
    y += 28;
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(`${fmtDate(b.trip.departureTime)}  •  ${b.trip.bus.name} (${b.trip.bus.registrationNumber})  •  ${b.trip.bus.isAc ? 'AC' : 'Non-AC'} ${b.trip.bus.busType.replace('_', ' ')}`, 40, y);

    // Journey details
    y += 34;
    const col = (label: string, value: string, x: number, yy: number, w = 240) => {
      doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(label.toUpperCase(), x, yy, { width: w });
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor(INK).text(value, x, yy + 11, { width: w });
    };
    col('Departure', fmtDateTime(b.trip.departureTime), 40, y);
    col('Arrival', fmtDateTime(b.trip.arrivalTime), 300, y);
    y += 40;
    col('Boarding point', `${dto.boardingPoint.name}\n${dto.boardingPoint.address}`, 40, y);
    col('Boarding time', fmtDateTime(dto.boardingPoint.time), 300, y);
    y += 56;
    col('Dropping point', `${dto.droppingPoint.name}\n${dto.droppingPoint.address}`, 40, y);
    col('Dropping time', fmtDateTime(dto.droppingPoint.time), 300, y);

    // QR
    doc.image(qr, 40 + W - 110, 130, { width: 110 });
    doc.font('Helvetica').fontSize(7).fillColor(MUTED).text('Scan to verify', 40 + W - 110, 242, { width: 110, align: 'center' });

    // Passengers table
    y += 64;
    doc.moveTo(40, y).lineTo(40 + W, y).strokeColor('#E2E8F0').stroke();
    y += 10;
    doc.font('Helvetica-Bold').fontSize(9).fillColor(MUTED);
    doc.text('PASSENGER', 40, y).text('AGE / GENDER', 230, y).text('SEAT', 340, y).text('FARE', 40, y, { width: W, align: 'right' });
    y += 18;
    doc.font('Helvetica').fontSize(10.5).fillColor(INK);
    for (const p of dto.passengers) {
      doc.text(p.name, 40, y, { width: 180 }).text(`${p.age} / ${p.gender[0]}${p.gender.slice(1).toLowerCase()}`, 230, y).text(p.seatNumber, 340, y);
      doc.text(money(p.fare), 40, y, { width: W, align: 'right' });
      y += 20;
    }
    doc.moveTo(40, y).lineTo(40 + W, y).strokeColor('#E2E8F0').stroke();
    y += 12;

    // Fare summary
    const row = (label: string, value: string, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 12 : 10).fillColor(bold ? NAVY : INK);
      doc.text(label, 300, y, { width: 120 }).text(value, 40, y, { width: W, align: 'right' });
      y += bold ? 20 : 16;
    };
    row('Base fare', money(dto.fare.baseFare));
    if (dto.fare.discount > 0) row('Discount', `- ${money(dto.fare.discount)}`);
    if (dto.fare.taxBreakdown?.length) {
      for (const t of dto.fare.taxBreakdown) row(`${t.name} (${t.percent}%)`, money(t.amount));
    } else if (dto.fare.taxes > 0) {
      row('Taxes', money(dto.fare.taxes)); // booking predates per-tax price snapshots: only the total is known
    }
    if (dto.fare.convenienceFee > 0) row('Convenience fee', money(dto.fare.convenienceFee));
    row('Total fare', money(dto.fare.totalAmount), true);
    row('Amount paid', money(dto.amountPaid));
    const balance = Math.max(0, Math.round((dto.fare.totalAmount - dto.amountPaid) * 100) / 100);
    if (balance > 0) row('Balance due', money(balance));

    doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(
      `Payment: ${dto.payment?.status ?? 'N/A'}${dto.payment?.paymentId ? ` (${dto.payment.paymentId})` : ''}   •   Contact: ${dto.contact.name}, ${dto.contact.phone}`,
      40,
      y + 6,
      { width: W },
    );

    // Terms
    y = doc.y + 24;
    doc.font('Helvetica-Bold').fontSize(9).fillColor(NAVY).text('Travel guidelines', 40, y);
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(
      [
        '• Carry a valid photo ID and this e-ticket (printed or on your phone).',
        ...(reportMinutes > 0 ? [`• Reach the boarding point at least ${reportMinutes} minutes before the boarding time.`] : []),
        `• ${policy}`,
        `• For support write to ${supportEmail} or call ${supportPhone}.`,
      ].join('\n'),
      40,
      y + 14,
      { width: W, lineGap: 3 },
    );

    doc.end();
    return done;
  }
}
