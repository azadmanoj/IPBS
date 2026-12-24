import { createHash, randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';

export const IST_OFFSET_MIN = 330;
export const SHA256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Calendar date (YYYY-MM-DD) in IST for an instant. */
export function istDateString(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MIN * 60_000).toISOString().slice(0, 10);
}

/** Midnight UTC date representing the IST calendar day of an instant (matches `@db.Date`). */
export function istJourneyDate(d: Date): Date {
  return new Date(`${istDateString(d)}T00:00:00.000Z`);
}

export function istHour(d: Date): number {
  return new Date(d.getTime() + IST_OFFSET_MIN * 60_000).getUTCHours();
}

/** Money helpers – all arithmetic in integer paise to avoid float drift. */
export const toPaise = (v: Prisma.Decimal | number | string): number =>
  Math.round(Number(v.toString()) * 100);
export const fromPaise = (p: number): number => Math.round(p) / 100;

const PNR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function generatePnr(): string {
  const bytes = randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) out += PNR_ALPHABET[bytes[i] % PNR_ALPHABET.length];
  return `IP${out}`;
}

export function toCsv(rows: Array<Record<string, unknown>>): string {
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
    // Spreadsheet formula injection: text a user typed (payee, notes…) must never be executed when the export is opened.
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
}
