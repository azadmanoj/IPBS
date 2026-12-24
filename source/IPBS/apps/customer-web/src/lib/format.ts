import { runtime } from './runtime-config';

export function formatINR(amount: number, opts: { decimals?: boolean } = {}) {
  const hasFraction = Math.round(amount * 100) % 100 !== 0;
  return new Intl.NumberFormat(runtime.locale, {
    style: 'currency',
    currency: runtime.currency,
    minimumFractionDigits: opts.decimals || hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(amount);
}

export const formatTime = (iso: string | Date) =>
  new Date(iso).toLocaleTimeString(runtime.locale, { timeZone: runtime.timezone, hour: '2-digit', minute: '2-digit', hour12: true }).toUpperCase();

export const formatDate = (iso: string | Date) =>
  new Date(iso).toLocaleDateString(runtime.locale, { timeZone: runtime.timezone, weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });

export const formatShortDate = (iso: string | Date) =>
  new Date(iso).toLocaleDateString(runtime.locale, { timeZone: runtime.timezone, day: '2-digit', month: 'short' });

export const formatDateTime = (iso: string | Date) => `${formatDate(iso)}, ${formatTime(iso)}`;

export function formatDuration(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h${m ? ` ${m}m` : ''}`;
}

/** Calendar date (YYYY-MM-DD) in IST, offset by `days`. */
export function istDate(days = 0): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: runtime.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + days * 86_400_000));
}

/** Whole-day difference helper for "+1 day" arrival labels. */
export function dayDiff(from: string | Date, to: string | Date) {
  const d = (x: string | Date) => new Intl.DateTimeFormat('en-CA', { timeZone: runtime.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(x));
  return Math.round((new Date(d(to)).getTime() - new Date(d(from)).getTime()) / 86_400_000);
}

export const titleCase = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export const busTypeLabel = (type: string, isAc: boolean) => `${isAc ? 'AC' : 'Non-AC'} ${titleCase(type)}`;

export const seatTypeLabel = (t: string) =>
  t === 'SLEEPER_SINGLE' ? 'Single sleeper' : t === 'SLEEPER_DOUBLE' ? 'Double sleeper' : 'Seater';
