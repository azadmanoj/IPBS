import { z } from 'zod';

const csv = (value: string) =>
  value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_PORT: z.coerce.number().int().positive().default(3000),
    API_GLOBAL_PREFIX: z.string().default('api'),
    DATABASE_URL: z.string().min(1),
    CORS_ORIGINS: z.string().default('http://localhost:5173,http://localhost:5174').transform(csv),
    THROTTLE_TTL_SECONDS: z.coerce.number().int().positive().default(60),
    THROTTLE_LIMIT: z.coerce.number().int().positive().default(100),

    JWT_ACCESS_SECRET: z.string().min(16),

    JWT_REFRESH_SECRET: z.string().min(16),

    /** AES-256-GCM key for data at rest (bank account numbers). Optional outside production (derived from JWT_ACCESS_SECRET). */
    DATA_ENCRYPTION_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(32).optional()),
    /** Private directory for uploaded documents (never served statically). */
    STORAGE_DIR: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).default('./storage')),


    // Legacy bootstrap values: only used to seed GLOBAL configuration the first time; runtime reads the config engine.
    SEAT_LOCK_MINUTES: z.coerce.number().int().positive().optional(),
    MAX_SEATS_PER_BOOKING: z.coerce.number().int().positive().optional(),
    BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
    WEB_BASE_URL: z.string().default('http://localhost:5173'),
    TAX_PERCENT: z.coerce.number().min(0).optional(),
    CONVENIENCE_FEE: z.coerce.number().min(0).optional(),

    /** Interactive API docs. Default: on outside production, off in production (must be switched on explicitly). */
    SWAGGER_ENABLED: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['true', 'false']).optional()).transform((v) => (v === undefined ? undefined : v === 'true')),
    /** Number of reverse-proxy hops in front of the API (Express `trust proxy`). Needed for per-client rate limits behind a load balancer. */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
    /** `json` (one JSON object per line – for log shippers) or `pretty`. Default: json in production, pretty otherwise. */
    LOG_FORMAT: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['json', 'pretty']).optional()),

    PAYMENT_MODE: z.enum(['mock', 'razorpay']).default('mock'),
    RAZORPAY_KEY_ID: z.string().optional().default(''),
    RAZORPAY_KEY_SECRET: z.string().optional().default(''),
    RAZORPAY_WEBHOOK_SECRET: z.string().optional().default(''),

    OTP_PROVIDER: z.enum(['console']).default('console'),
    FCM_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.DATA_ENCRYPTION_KEY) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'DATA_ENCRYPTION_KEY (min 32 chars) is required in production', path: ['DATA_ENCRYPTION_KEY'] });
    }
    if (env.PAYMENT_MODE === 'razorpay' && (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are required when PAYMENT_MODE=razorpay',
        path: ['RAZORPAY_KEY_ID'],
      });
    }
    if (env.NODE_ENV === 'production') {
      const bad = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: [path] });
      const placeholder = /replace_with|change_me|changeme|example|secret123|password/i;
      for (const k of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'] as const) {
        if (env[k].length < 32) bad(k, 'must be at least 32 characters in production (generate with `openssl rand -hex 48`)');
        else if (placeholder.test(env[k])) bad(k, 'looks like a placeholder value – generate a real random secret');
      }
      if (env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) bad('JWT_REFRESH_SECRET', 'must differ from JWT_ACCESS_SECRET');
      if (/change_me_local_only/.test(env.DATABASE_URL)) bad('DATABASE_URL', 'still uses the local development database password');
      if (env.DATA_ENCRYPTION_KEY && placeholder.test(env.DATA_ENCRYPTION_KEY)) bad('DATA_ENCRYPTION_KEY', 'looks like a placeholder value');
      if (!env.CORS_ORIGINS.length || env.CORS_ORIGINS.some((o) => o === '*' || !/^https:\/\/[^/]+$/i.test(o) || /localhost|127\.0\.0\.1/.test(o))) {
        bad('CORS_ORIGINS', 'must list the public https origins only (no wildcard, no localhost, no path)');
      }
      if (!/^https:\/\//i.test(env.WEB_BASE_URL) || /localhost|127\.0\.0\.1/.test(env.WEB_BASE_URL)) bad('WEB_BASE_URL', 'must be the public https address of the customer site');
    }
    if (env.NODE_ENV === 'production' && env.PAYMENT_MODE === 'mock') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'PAYMENT_MODE=mock is not allowed in production',
        path: ['PAYMENT_MODE'],
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const message = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration – ${message}`);
  }
  return parsed.data;
}
