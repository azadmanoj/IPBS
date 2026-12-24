import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const TEST_DB_NAME = 'ipbs_test';
export const TEST_DATABASE_URL = `postgresql://ipbs:change_me_local_only@localhost:5432/${TEST_DB_NAME}?schema=public&connection_limit=20`;

export const JWT_ACCESS_SECRET = 'test-access-secret-0123456789abcdef';
export const JWT_REFRESH_SECRET = 'test-refresh-secret-0123456789abcdef';

export const TAX_PERCENT = 5;
export const CONVENIENCE_FEE = 20;
export const MAX_SEATS_PER_BOOKING = 3;

/** Overrides applied before AppModule is imported; real process env wins over `.env` in ConfigModule. */
export const TEST_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  API_GLOBAL_PREFIX: 'api',
  JWT_ACCESS_SECRET,
  JWT_REFRESH_SECRET,
  JWT_ACCESS_EXPIRES_IN: '1h',
  JWT_REFRESH_EXPIRES_IN: '7d',
  PAYMENT_MODE: 'mock',
  RAZORPAY_KEY_ID: '',
  RAZORPAY_KEY_SECRET: '',
  RAZORPAY_WEBHOOK_SECRET: '',
  BCRYPT_ROUNDS: '4',
  SEAT_LOCK_MINUTES: '10',
  MAX_SEATS_PER_BOOKING: String(MAX_SEATS_PER_BOOKING),
  TAX_PERCENT: String(TAX_PERCENT),
  CONVENIENCE_FEE: String(CONVENIENCE_FEE),
  THROTTLE_LIMIT: '100000',
  THROTTLE_TTL_SECONDS: '60',
  FCM_ENABLED: 'false',
  OTP_PROVIDER: 'console',
  // Uploaded files (vehicle / owner / agreement documents) go to a throw-away directory, never the project folder.
  STORAGE_DIR: join(tmpdir(), 'ipbs-test-storage'),
};

export function databaseNameOf(url: string | undefined): string {
  if (!url) return '';
  return new URL(url).pathname.replace(/^\//, '');
}

/** Hard stop if anything points the suite at a database other than the dedicated test DB. */
export function assertTestDatabase(url: string | undefined): void {
  const name = databaseNameOf(url);
  if (name !== TEST_DB_NAME) {
    throw new Error(`Refusing to run: DATABASE_URL targets "${name}" but tests must use "${TEST_DB_NAME}".`);
  }
}
