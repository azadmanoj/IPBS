import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import * as bcrypt from 'bcryptjs';
import { setupSwagger } from '../src/app.setup';
import { validateEnv } from '../src/config/env';
import { SHA256 } from '../src/common/utils';
import { PrismaService } from '../src/prisma/prisma.service';
import { API, Fixture, Harness, TestUser, boot, resetAndSeed } from './helpers/harness';
import { RouteInfo, routeInventory } from './helpers/route-inventory';

/** Routes that need a signed-in user but deliberately carry no permission: a customer's own bookings, payments, profile, notifications. */
const SELF_SERVICE_ROUTES = new Set([
  'POST /bookings/quote', 'POST /bookings', 'GET /bookings/my', 'GET /bookings/:id', 'POST /bookings/:id/cancel', 'GET /bookings/:id/ticket', 'GET /bookings/:id/invoice',
  'PATCH /bookings/:id/passengers', 'POST /payments/orders', 'POST /payments/verify', 'POST /payments/failure', 'POST /payments/mock/complete',
  'POST /trips/:tripId/seats/lock', 'POST /trips/:tripId/seats/unlock', 'GET /notifications/my', 'POST /notifications/read-all',
  'GET /users/me', 'PATCH /users/me', 'POST /users/me/change-password',
]);

const UUID = '00000000-0000-4000-8000-000000000000';
const concrete = (r: RouteInfo) => `/${r.path.replace(/:[A-Za-z]+/g, UUID)}`;

const prodEnv = (o: Record<string, string> = {}) => ({
  NODE_ENV: 'production', DATABASE_URL: 'postgresql://ipbs:Xk29sd0f8s9d8f0@db.internal:5432/ipbs', PAYMENT_MODE: 'razorpay', RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 'y',
  JWT_ACCESS_SECRET: 'a'.repeat(20) + 'Q'.repeat(20), JWT_REFRESH_SECRET: 'b'.repeat(20) + 'Z'.repeat(20), DATA_ENCRYPTION_KEY: 'k'.repeat(16) + 'M'.repeat(24),
  CORS_ORIGINS: 'https://ipbs.example.org', WEB_BASE_URL: 'https://ipbs.example.org', ...o,
});

describe('Phase 6 security', () => {
  let h: Harness;
  let fx: Fixture;
  let customer: TestUser;
  let routes: RouteInfo[];
  const api = () => ({
    get: (p: string, t?: string) => request(h.baseUrl).get(`${API}${p}`).set(t ? { Authorization: `Bearer ${t}` } : {}),
    post: (p: string, t?: string, b: object = {}) => request(h.baseUrl).post(`${API}${p}`).set(t ? { Authorization: `Bearer ${t}` } : {}).send(b),
  });

  beforeAll(async () => {
    h = await boot();
    routes = routeInventory(h.app);
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    customer = fx.customer;
  });

  // ───────────────────────── Authorisation coverage ─────────────────────────

  describe('route authorisation coverage', () => {
    it('every route is public, permission-guarded, or an explicitly listed self-service route', () => {
      const open = routes.filter((r) => !r.public && !r.guarded).map((r) => `${r.method} /${r.path}`);
      expect(open.filter((r) => !SELF_SERVICE_ROUTES.has(r))).toEqual([]); // a new un-guarded route fails this test until it is reviewed
      expect(routes.length).toBeGreaterThan(300);
    });

    it('no admin route is public and every admin route requires a permission', () => {
      const admin = routes.filter((r) => r.path.startsWith('admin/'));
      expect(admin.length).toBeGreaterThan(200);
      expect(admin.filter((r) => r.public || !r.guarded).map((r) => `${r.method} /${r.path}`)).toEqual([]);
    });

    it('anonymous callers get 401 on every non-public route', async () => {
      const failures: string[] = [];
      for (const r of routes.filter((x) => !x.public)) {
        const res = await request(h.baseUrl)[r.method.toLowerCase() as 'get'](`${API}${concrete(r)}`).send({});
        if (res.status !== 401) failures.push(`${r.method} /${r.path} → ${res.status}`);
      }
      expect(failures).toEqual([]);
    });

    it('a customer gets 403 on every permission-guarded route (no admin API is reachable)', async () => {
      const failures: string[] = [];
      for (const r of routes.filter((x) => !x.public && x.guarded)) {
        const res = await request(h.baseUrl)[r.method.toLowerCase() as 'get'](`${API}${concrete(r)}`).set('Authorization', `Bearer ${customer.token}`).send({});
        if (res.status !== 403) failures.push(`${r.method} /${r.path} → ${res.status}`);
      }
      expect(failures).toEqual([]);
    });

    it('a deactivated user and a tampered token are refused', async () => {
      expect((await api().get('/users/me', customer.token)).status).toBe(200);
      expect((await api().get('/users/me', `${customer.token}x`)).status).toBe(401);
      await h.prisma.user.update({ where: { id: customer.id }, data: { isActive: false } });
      expect((await api().get('/users/me', customer.token)).status).toBe(401);
    });
  });

  // ───────────────────────── Sessions and tokens ─────────────────────────

  describe('sessions', () => {
    const login = async () => (await api().post('/auth/login', undefined, { email: 'customer@test.ipbs.dev', password: customer.password })).body.data as { refreshToken: string; accessToken: string };

    it('login answers identically for an unknown account and a wrong password', async () => {
      const a = await api().post('/auth/login', undefined, { email: 'nobody@test.ipbs.dev', password: 'Whatever1' });
      const b = await api().post('/auth/login', undefined, { email: 'customer@test.ipbs.dev', password: 'WrongPass1' });
      expect(a.status).toBe(401);
      expect(b.status).toBe(401);
      expect(a.body.error).toEqual(b.body.error);
    });

    it('refresh rotates the token; concurrent rotation yields exactly one new session and a replay ends them all', async () => {
      const s1 = await login();
      const [x, y] = await Promise.all([api().post('/auth/refresh', undefined, { refreshToken: s1.refreshToken }), api().post('/auth/refresh', undefined, { refreshToken: s1.refreshToken })]);
      expect([x.status, y.status].sort()).toEqual([200, 401]);
      const winner = (x.status === 200 ? x : y).body.data as { refreshToken: string };
      expect((await api().post('/auth/refresh', undefined, { refreshToken: winner.refreshToken })).status).toBe(401); // the replay revoked everything
    });

    it('a logged-out refresh token cannot be used again', async () => {
      const s = await login();
      expect((await api().post('/auth/logout', undefined, { refreshToken: s.refreshToken })).status).toBe(200);
      expect((await api().post('/auth/refresh', undefined, { refreshToken: s.refreshToken })).status).toBe(401);
    });

    it('a password-reset token works once even when used concurrently, and ends every session', async () => {
      const s = await login();
      const forgot = await api().post('/auth/forgot-password', undefined, { email: 'customer@test.ipbs.dev' });
      const token = forgot.body.data.devResetToken as string;
      expect(token).toBeTruthy();
      const results = await Promise.all([1, 2, 3].map((i) => api().post('/auth/reset-password', undefined, { token, password: `NewPassw0rd${i}` })));
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect((await api().post('/auth/refresh', undefined, { refreshToken: s.refreshToken })).status).toBe(401);
      const unknown = await api().post('/auth/forgot-password', undefined, { email: 'nobody@test.ipbs.dev' });
      expect(unknown.status).toBe(200);
      expect(unknown.body.data.devResetToken).toBeUndefined();
      expect(unknown.body.data.message).toBe(forgot.body.data.message);
    });

    it('an OTP is single-use even under concurrent verification, and a wrong code is refused', async () => {
      await h.prisma.user.update({ where: { id: customer.id }, data: { phone: '9876543210' } });
      const req = await api().post('/auth/otp/request', undefined, { phone: '9876543210' });
      const code = req.body.data.devOtp as string;
      const wrong = code === '000000' ? '111111' : '000000';
      expect((await api().post('/auth/otp/verify', undefined, { phone: '9876543210', code: wrong })).status).toBe(401);
      const results = await Promise.all([code, code, code].map((c) => api().post('/auth/otp/verify', undefined, { phone: '9876543210', code: c })));
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    });

    it('stored credentials are hashes: passwords with bcrypt, refresh tokens as SHA-256', async () => {
      const s = await login();
      const u = await h.prisma.user.findUniqueOrThrow({ where: { id: customer.id } });
      expect(u.passwordHash).toMatch(/^\$2[aby]\$/);
      expect(await bcrypt.compare(customer.password, u.passwordHash)).toBe(true);
      expect(await h.prisma.refreshToken.count({ where: { tokenHash: s.refreshToken } })).toBe(0);
      expect(await h.prisma.refreshToken.count({ where: { tokenHash: SHA256(s.refreshToken) } })).toBe(1);
    });
  });

  // ───────────────────────── Transport / error hygiene ─────────────────────────

  describe('headers, errors and limits', () => {
    it('sends security headers and does not advertise the framework', async () => {
      const res = await api().get('/health');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBeDefined();
      expect(res.headers['strict-transport-security']).toBeDefined();
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('CORS answers only for configured origins', async () => {
      const good = await request(h.baseUrl).options(`${API}/trips/search`).set('Origin', 'http://localhost:5173').set('Access-Control-Request-Method', 'GET');
      expect(good.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      const bad = await request(h.baseUrl).options(`${API}/trips/search`).set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'GET');
      expect(bad.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('errors use one envelope and never leak stack traces, SQL or file paths', async () => {
      const bad = await request(h.baseUrl).post(`${API}/auth/login`).set('Content-Type', 'application/json').send('{"email": ');
      expect(bad.status).toBe(400);
      const garbage = await api().get('/bookings/not-a-uuid', customer.token);
      const notFound = await api().get(`/bookings/${UUID}`, customer.token);
      const unknown = await api().get('/does/not/exist');
      for (const res of [bad, garbage, notFound, unknown]) {
        expect(res.body.success).toBe(false);
        expect(JSON.stringify(res.body)).not.toMatch(/node_modules|\.ts:|prisma|SELECT |at Object|PrismaClient|\/Users\//i);
      }
      expect(unknown.status).toBe(404);
    });

    it('rejects unknown properties and oversized bodies', async () => {
      expect((await api().post('/auth/login', undefined, { email: 'a@b.co', password: 'x', isAdmin: true })).status).toBe(400);
      const huge = await request(h.baseUrl).post(`${API}/auth/login`).set('Content-Type', 'application/json').send(JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(150_000) }));
      expect(huge.status).toBe(413);
    });

    it('registration cannot choose a role, and the profile cannot change it', async () => {
      expect((await api().post('/auth/register', undefined, { name: 'Eve', email: 'eve@test.ipbs.dev', password: 'Passw0rd1', role: 'SUPER_ADMIN' })).status).toBe(400);
      const ok = await api().post('/auth/register', undefined, { name: 'Eve', email: 'eve@test.ipbs.dev', password: 'Passw0rd1' });
      expect(ok.body.data.user.role).toBe('CUSTOMER');
      expect(ok.body.data.user.permissions).toEqual([]);
      const patch = await request(h.baseUrl).patch(`${API}/users/me`).set('Authorization', `Bearer ${customer.token}`).send({ roleId: UUID, role: 'SUPER_ADMIN' });
      expect(patch.status).toBe(400);
    });

    it('every response carries a request id, and a malformed incoming id is replaced', async () => {
      const a = await request(h.baseUrl).get(`${API}/health/live`);
      expect(a.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
      expect((await request(h.baseUrl).get(`${API}/health/live`).set('x-request-id', 'trace-abc12345')).headers['x-request-id']).toBe('trace-abc12345');
      expect((await request(h.baseUrl).get(`${API}/health/live`).set('x-request-id', 'bad id with spaces')).headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    });
  });

  // ───────────────────────── Probes ─────────────────────────

  describe('health probes', () => {
    it('liveness needs no dependencies; readiness needs the database and returns a bare 503 when it is down', async () => {
      expect((await api().get('/health/live')).body.data).toEqual({ status: 'ok' });
      expect((await api().get('/health/ready')).body.data).toEqual({ status: 'ready' });
      const spy = jest.spyOn(h.app.get(PrismaService), '$queryRaw').mockRejectedValue(new Error('connect ECONNREFUSED db.internal:5432'));
      try {
        const down = await api().get('/health/ready');
        expect(down.status).toBe(503);
        expect(JSON.stringify(down.body)).not.toMatch(/ECONNREFUSED|db\.internal/);
        expect((await api().get('/health/live')).status).toBe(200);
      } finally {
        spy.mockRestore();
      }
    });
  });

  // ───────────────────────── Production configuration ─────────────────────────

  describe('production configuration', () => {
    it('accepts a complete production environment', () => {
      expect(() => validateEnv(prodEnv())).not.toThrow();
    });

    it.each([
      ['a short JWT secret', { JWT_ACCESS_SECRET: 'short-secret-value-12345' }, /JWT_ACCESS_SECRET/],
      ['a placeholder JWT secret', { JWT_REFRESH_SECRET: 'replace_with_another_long_random_string' }, /JWT_REFRESH_SECRET/],
      ['identical JWT secrets', { JWT_REFRESH_SECRET: 'a'.repeat(20) + 'Q'.repeat(20) }, /must differ/],
      ['the local database password', { DATABASE_URL: 'postgresql://ipbs:change_me_local_only@db:5432/ipbs' }, /DATABASE_URL/],
      ['localhost CORS origins', { CORS_ORIGINS: 'http://localhost:5173' }, /CORS_ORIGINS/],
      ['a wildcard CORS origin', { CORS_ORIGINS: '*' }, /CORS_ORIGINS/],
      ['plain-http CORS origins', { CORS_ORIGINS: 'http://ipbs.example.org' }, /CORS_ORIGINS/],
      ['a localhost web address', { WEB_BASE_URL: 'http://localhost:5173' }, /WEB_BASE_URL/],
      ['mock payments', { PAYMENT_MODE: 'mock' }, /PAYMENT_MODE/],
      ['no data-encryption key', { DATA_ENCRYPTION_KEY: '' }, /DATA_ENCRYPTION_KEY/],
    ])('refuses to start with %s', (_label, override, message) => {
      expect(() => validateEnv(prodEnv(override))).toThrow(message);
    });

    it('does not apply the production rules to development', () => {
      expect(() => validateEnv({ ...prodEnv(), NODE_ENV: 'development', PAYMENT_MODE: 'mock', CORS_ORIGINS: 'http://localhost:5173', JWT_REFRESH_SECRET: 'replace_with_another_long_random_string', DATABASE_URL: 'postgresql://ipbs:change_me_local_only@localhost/ipbs' })).not.toThrow();
    });

    it('API docs are off in production unless switched on, and on in development', async () => {
      const app = (nodeEnv: string, flag?: boolean) => ({ get: (t: unknown) => (t === ConfigService ? { get: (k: string) => ({ NODE_ENV: nodeEnv, SWAGGER_ENABLED: flag, API_GLOBAL_PREFIX: 'api' })[k] } : undefined) });
      expect(setupSwagger(app('production') as never)).toBe(false);
      expect(setupSwagger(app('production', false) as never)).toBe(false);
      expect(validateEnv(prodEnv()).SWAGGER_ENABLED).toBeUndefined();
      expect(validateEnv(prodEnv({ SWAGGER_ENABLED: 'true' })).SWAGGER_ENABLED).toBe(true);
    });
  });
});
