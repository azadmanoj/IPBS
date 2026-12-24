import { useEffect, useState } from 'react';
import { api } from './api';

/** Currency/locale come from the platform configuration (`financial.currency`, `platform.locale`), never from the UI. */
const settings: { currency: string | null; locale: string | undefined } = { currency: null, locale: undefined };
const subscribers = new Set<() => void>();
let pending: Promise<void> | null = null;

function ensureLoaded() {
  pending ??= api
    .get<Record<string, unknown>>('/platform/config')
    .then((c) => {
      settings.currency = typeof c['financial.currency'] === 'string' ? (c['financial.currency'] as string) : null;
      settings.locale = typeof c['platform.locale'] === 'string' ? (c['platform.locale'] as string) : undefined;
      subscribers.forEach((fn) => fn());
    })
    .catch(() => {
      pending = null;
    });
}

/** Call once in a screen that shows money so it re-renders when the configured currency arrives. */
export function useMoneyConfig() {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force((n) => n + 1);
    subscribers.add(fn);
    ensureLoaded();
    return () => {
      subscribers.delete(fn);
    };
  }, []);
  return settings;
}

const cache = new Map<string, Intl.NumberFormat>();

function formatter(currency: string | null) {
  const key = `${settings.locale ?? ''}|${currency ?? ''}`;
  let f = cache.get(key);
  if (!f) {
    try {
      f = new Intl.NumberFormat(settings.locale, currency ? { style: 'currency', currency } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    } catch {
      f = new Intl.NumberFormat(settings.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    cache.set(key, f);
  }
  return f;
}

/** Formats an amount in the record's own currency, falling back to the configured platform currency. */
export function fmtMoney(amount: number | null | undefined, currency?: string | null) {
  return formatter(currency || settings.currency).format(amount ?? 0);
}
