import { Injectable } from '@nestjs/common';
import { ConfigEngine } from '../platform/config/config.engine';
import { ConfigContext } from '../platform/config/config.types';

/**
 * Business-calendar helpers driven by the `platform.timezone` configuration (no hardcoded zone).
 * All "which day is it" decisions (journey dates, reports, dashboards) go through here.
 */
@Injectable()
export class BusinessClock {
  constructor(private readonly engine: ConfigEngine) {}

  tz(ctx: ConfigContext = {}): Promise<string> {
    return this.engine.get('platform.timezone', ctx);
  }

  /** Offset (minutes east of UTC) of `tz` at the given instant. */
  static offsetMinutes(tz: string, at: Date): number {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(at);
    const v = Object.fromEntries(parts.map((p) => [p.type, Number(p.value)]));
    const asUtc = Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute, v.second);
    return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
  }

  /** Calendar date (YYYY-MM-DD) of an instant in the business timezone. */
  static ymd(d: Date, tz: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  }

  static hour(d: Date, tz: string): number {
    return Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(d));
  }

  /** Midnight UTC date representing the business day of an instant (matches `@db.Date`). */
  static journeyDate(d: Date, tz: string): Date {
    return new Date(`${BusinessClock.ymd(d, tz)}T00:00:00.000Z`);
  }

  /** Start of a business day (YYYY-MM-DD) as a UTC instant. */
  static dayStart(ymd: string, tz: string): Date {
    const guess = new Date(`${ymd}T00:00:00Z`);
    const offset = BusinessClock.offsetMinutes(tz, guess);
    const first = new Date(guess.getTime() - offset * 60_000);
    const offset2 = BusinessClock.offsetMinutes(tz, first);
    return offset2 === offset ? first : new Date(guess.getTime() - offset2 * 60_000);
  }

  /** The instant at which the wall clock in `tz` reads `ymd` `hhmm` (handles zones with daylight saving). */
  static zonedInstant(ymd: string, hhmm: string, tz: string): Date {
    const [h, m] = hhmm.split(':').map(Number);
    const wall = new Date(`${ymd}T00:00:00Z`).getTime() + (h * 60 + m) * 60_000;
    const first = new Date(wall - BusinessClock.offsetMinutes(tz, new Date(wall)) * 60_000);
    const offset2 = BusinessClock.offsetMinutes(tz, first);
    return new Date(wall - offset2 * 60_000);
  }

  /** Wall-clock time ("HH:mm") of an instant in `tz`. */
  static hhmm(d: Date, tz: string): string {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  }
}
