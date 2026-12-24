const TZ = 'Asia/Kolkata';
const IST_OFFSET = '+05:30';

/** Currency and locale come from the backend (public configuration); nothing is assumed before they load. */
export const runtime = { currency: '', locale: '' };

const moneyFmt = (extra: Intl.NumberFormatOptions) => new Intl.NumberFormat(runtime.locale, { style: 'currency', currency: runtime.currency, ...extra });

/** Amounts are in the platform's configured currency (`financial.currency`). */
export const money = (n: number | null | undefined) => moneyFmt({ maximumFractionDigits: 0 }).format(n ?? 0);
export const moneyPrecise = (n: number | null | undefined) => moneyFmt({ minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n ?? 0);
export const moneyCompact = (n: number) => moneyFmt({ notation: 'compact', maximumFractionDigits: 1 }).format(n);
/** Formats an amount in the given currency (a record's own, or the configured platform currency when none is given). */
export const fmtAmount = (n: number | null | undefined, currency?: string | null) =>
  new Intl.NumberFormat(runtime.locale, { style: 'currency', currency: currency || runtime.currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n ?? 0);
export const num = (n: number | null | undefined) => new Intl.NumberFormat(runtime.locale).format(n ?? 0);

const dateFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric' });
const shortDateFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, day: '2-digit', month: 'short' });
const weekdayFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, weekday: 'short' });
const timeFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: true });
const partsFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const toDate = (v: string | Date) => (v instanceof Date ? v : new Date(v));

export const fmtDate = (v: string | Date) => dateFmt.format(toDate(v));
export const fmtShortDate = (v: string | Date) => shortDateFmt.format(toDate(v));
export const fmtWeekday = (v: string | Date) => weekdayFmt.format(toDate(v));
export const fmtTime = (v: string | Date) => timeFmt.format(toDate(v)).toUpperCase();
export const fmtDateTime = (v: string | Date) => `${fmtDate(v)}, ${fmtTime(v)}`;

/** `YYYY-MM-DD` calendar date -> readable date (no timezone shifting). */
export const fmtYmd = (ymd: string) => fmtDate(new Date(`${ymd}T12:00:00${IST_OFFSET}`));
export const fmtYmdShort = (ymd: string) => fmtShortDate(new Date(`${ymd}T12:00:00${IST_OFFSET}`));

export function istParts(v: string | Date): { date: string; time: string } {
  const p = Object.fromEntries(partsFmt.formatToParts(toDate(v)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

export const todayIst = () => istParts(new Date()).date;

/** Builds an ISO-8601 instant from IST date + time inputs. */
export const buildIst = (date: string, time: string) => `${date}T${time}:00${IST_OFFSET}`;

export function addMinutesIst(date: string, time: string, minutes: number) {
  const ms = new Date(buildIst(date, time)).getTime() + minutes * 60_000;
  return istParts(new Date(ms));
}

export function diffMinutes(d1: string, t1: string, d2: string, t2: string) {
  return Math.round((new Date(buildIst(d2, t2)).getTime() - new Date(buildIst(d1, t1)).getTime()) / 60_000);
}

export function addDaysYmd(ymd: string, days: number) {
  const d = new Date(`${ymd}T12:00:00${IST_OFFSET}`);
  d.setTime(d.getTime() + days * 86_400_000);
  return istParts(d).date;
}

export function fmtDuration(mins: number) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}

export const titleCase = (s: string) =>
  s
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
