/** Credentials are read straight from the process environment at call time; they are never stored or returned. */
export const readEnv = (name: string): string => (process.env[name] ?? '').trim();

export const missingEnv = (names: string[]): string[] => names.filter((n) => !readEnv(n));

/** Presence map only – values are never exposed. */
export const envPresence = (names: string[]): Record<string, boolean> =>
  Object.fromEntries(names.map((n) => [n, !!readEnv(n)]));

export const isProduction = (): boolean => process.env.NODE_ENV === 'production';

/** Live (real-money) gateway keys are refused unless an operator explicitly sets PAYMENTS_LIVE_ENABLED=true. */
export const livePaymentsEnabled = (): boolean => readEnv('PAYMENTS_LIVE_ENABLED') === 'true';
