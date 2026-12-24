import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';

export interface RefundSlab {
  minHoursBeforeDeparture: number;
  refundPercent: number;
}

export interface PublicConfig {
  'business.display_name': string | null;
  'business.support_email': string | null;
  'business.support_phone': string | null;
  'financial.currency': string | null;
  'booking.max_seats_per_booking': number | null;
  'seat_lock.minutes': number | null;
  'cancellation.refund_slabs': RefundSlab[] | null;
  'cancellation.allow_customer_request': boolean | null;
  'platform.timezone': string | null;
  'platform.locale': string | null;
  'customer.passenger_age_min': number | null;
  'customer.passenger_age_max': number | null;
  'platform.search_departure_slots': Array<{ id: string; label: string; fromHour: number; toHour: number }> | null;
  'booking.reporting_minutes_before_boarding': number | null;
}

/**
 * Display settings served by the backend (never hardcoded in the UI). They are empty until the backend answers and the
 * app does not render before then (see PublicConfigProvider), so formatters can never run on assumed values.
 */
export const runtime = {
  currency: '',
  locale: '',
  timezone: '',
};

/** Passenger age bounds from configuration (the server enforces the real limits). */
export const limits = { ageMin: 0, ageMax: 130 };

/** Settings the UI cannot work without; if any is missing the site reports it rather than guessing. */
const REQUIRED: Array<keyof PublicConfig> = ['financial.currency', 'platform.locale', 'platform.timezone'];

function apply(cfg: PublicConfig) {
  runtime.currency = cfg['financial.currency']!;
  runtime.locale = cfg['platform.locale']!;
  runtime.timezone = cfg['platform.timezone']!;
  if (cfg['customer.passenger_age_min'] !== null && cfg['customer.passenger_age_min'] !== undefined) limits.ageMin = cfg['customer.passenger_age_min'];
  if (cfg['customer.passenger_age_max']) limits.ageMax = cfg['customer.passenger_age_max'];
}

const Ctx = createContext<PublicConfig | null>(null);

type LoadState = { status: 'loading' } | { status: 'ready'; cfg: PublicConfig } | { status: 'error'; message: string };

export function PublicConfigProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });

  const load = useCallback(() => {
    setState({ status: 'loading' });
    api
      .get<PublicConfig>('/platform/config')
      .then((cfg) => {
        const missing = REQUIRED.filter((k) => !cfg[k]);
        if (missing.length) {
          setState({ status: 'error', message: `The site settings are incomplete (${missing.join(', ')} not configured). Please contact support.` });
          return;
        }
        apply(cfg);
        setState({ status: 'ready', cfg });
      })
      .catch(() => setState({ status: 'error', message: 'We could not load the site settings. Check your connection and try again.' }));
  }, []);

  useEffect(load, [load]);

  if (state.status === 'ready') return <Ctx.Provider value={state.cfg}>{children}</Ctx.Provider>;
  return (
    <div className="grid min-h-screen place-items-center p-6 text-center">
      {state.status === 'loading' ? (
        <p role="status" className="text-muted">Loading…</p>
      ) : (
        <div role="alert" className="max-w-md space-y-4">
          <p className="text-lg font-bold">Something went wrong</p>
          <p className="text-muted">{state.message}</p>
          <button type="button" onClick={load} className="rounded-lg bg-brand px-5 py-2.5 font-semibold text-white">Try again</button>
        </div>
      )}
    </div>
  );
}

/** Public configuration (the app only renders once it is loaded). */
export const usePublicConfig = () => useContext(Ctx);

/** Human-readable refund policy built from the configured slabs. */
export function describeRefundSlabs(slabs: RefundSlab[] | null | undefined): string[] {
  if (!slabs?.length) return [];
  const sorted = [...slabs].sort((a, b) => b.minHoursBeforeDeparture - a.minHoursBeforeDeparture);
  return sorted.map((s, i) => {
    const upper = i > 0 ? sorted[i - 1].minHoursBeforeDeparture : null;
    const pct = s.refundPercent === 0 ? 'no refund' : `${s.refundPercent}% refund`;
    if (upper === null) return `${s.minHoursBeforeDeparture}+ hours before departure: ${pct}`;
    if (s.minHoursBeforeDeparture === 0) return `Less than ${upper} hours before departure: ${pct}`;
    return `${s.minHoursBeforeDeparture}–${upper} hours before departure: ${pct}`;
  });
}
