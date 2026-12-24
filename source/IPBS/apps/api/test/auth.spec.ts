import { Api, boot, Fixture, Harness, resetAndSeed } from './helpers/harness';

describe('Authentication & RBAC', () => {
  let h: Harness;
  let api: Api;
  let fx: Fixture;

  beforeAll(async () => {
    h = await boot();
    api = new Api(h.baseUrl);
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
  });

  const register = (over: Record<string, unknown> = {}) =>
    api.post('/auth/register', undefined, { name: 'New User', email: 'New.User@Example.test', password: 'Passw0rdOK', ...over });

  describe('register', () => {
    it('creates a CUSTOMER account and returns tokens (email normalised)', async () => {
      const res = await register({ phone: '9123456789' });
      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.user).toMatchObject({ email: 'new.user@example.test', role: 'CUSTOMER', phone: '9123456789' });
      expect(res.body.data.accessToken).toEqual(expect.any(String));
      expect(res.body.data.refreshToken).toEqual(expect.any(String));
      expect(res.body.data.user).not.toHaveProperty('passwordHash');

      const row = await h.prisma.user.findUniqueOrThrow({ where: { email: 'new.user@example.test' } });
      expect(row.passwordHash).not.toContain('Passw0rdOK');
    });

    it('rejects a duplicate email (case-insensitive) with 409 ACCOUNT_EXISTS', async () => {
      expect((await register()).status).toBe(201);
      const dup = await register({ email: 'new.user@EXAMPLE.test' });
      expect(dup.status).toBe(409);
      expect(dup.body).toMatchObject({ success: false, error: { statusCode: 409, code: 'ACCOUNT_EXISTS' } });
    });

    it.each([
      ['no digit', 'abcdefgh'],
      ['no letter', '12345678'],
      ['too short', 'a1b2c3'],
    ])('rejects a weak password (%s) with 400', async (_label, password) => {
      const res = await register({ password });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('rejects invalid email / phone and refuses privilege-escalation fields', async () => {
      expect((await register({ email: 'not-an-email' })).status).toBe(400);
      expect((await register({ phone: '1234567890' })).status).toBe(400);
      expect((await register({ role: 'SUPER_ADMIN' })).status).toBe(400);
      expect(await h.prisma.user.count({ where: { email: 'new.user@example.test' } })).toBe(0);
    });
  });

  describe('login', () => {
    it('logs in with correct credentials', async () => {
      const res = await api.post('/auth/login', undefined, { email: fx.customer.email, password: fx.customer.password });
      expect(res.status).toBe(200);
      expect(res.body.data.user).toMatchObject({ id: fx.customer.id, role: 'CUSTOMER' });
      const me = await api.get('/users/me', res.body.data.accessToken);
      expect(me.status).toBe(200);
    });

    it('returns the same 401 for a wrong password and an unknown account', async () => {
      const wrong = await api.post('/auth/login', undefined, { email: fx.customer.email, password: 'Wrong@12345' });
      const unknown = await api.post('/auth/login', undefined, { email: 'nobody@example.test', password: 'Wrong@12345' });
      expect(wrong.status).toBe(401);
      expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
      expect(unknown.status).toBe(401);
      expect(unknown.body.error).toMatchObject({ code: 'INVALID_CREDENTIALS', message: wrong.body.error.message });
    });

    it('rejects deactivated accounts', async () => {
      await h.prisma.user.update({ where: { id: fx.customer.id }, data: { isActive: false } });
      const res = await api.post('/auth/login', undefined, { email: fx.customer.email, password: fx.customer.password });
      expect(res.status).toBe(401);
      // ...and an already-issued access token stops working too.
      expect((await api.get('/users/me', fx.customer.token)).status).toBe(401);
    });
  });

  describe('protected routes', () => {
    it('require a valid bearer token', async () => {
      const anon = await api.get('/bookings/my');
      expect(anon.status).toBe(401);
      expect(anon.body).toMatchObject({ success: false, error: { statusCode: 401 } });
      expect((await api.get('/bookings/my', 'garbage.token.value')).status).toBe(401);
      expect((await api.get('/bookings/my', fx.customer.token)).status).toBe(200);
    });
  });

  describe('refresh tokens', () => {
    const login = async () =>
      (await api.post('/auth/login', undefined, { email: fx.customer.email, password: fx.customer.password })).body.data as {
        accessToken: string;
        refreshToken: string;
      };

    it('rotates: the old refresh token is rejected afterwards, and replay revokes the whole family', async () => {
      const first = await login();
      const rotated = await api.post('/auth/refresh', undefined, { refreshToken: first.refreshToken });
      expect(rotated.status).toBe(200);
      const second = rotated.body.data;
      expect(second.refreshToken).not.toBe(first.refreshToken);
      expect((await api.get('/users/me', second.accessToken)).status).toBe(200);

      const replay = await api.post('/auth/refresh', undefined, { refreshToken: first.refreshToken });
      expect(replay.status).toBe(401);
      expect(replay.body.error.code).toBe('INVALID_REFRESH_TOKEN');

      // Theft detection: the legitimately rotated token is revoked as well.
      const afterReplay = await api.post('/auth/refresh', undefined, { refreshToken: second.refreshToken });
      expect(afterReplay.status).toBe(401);
    });

    it('rejects forged / malformed refresh tokens', async () => {
      expect((await api.post('/auth/refresh', undefined, { refreshToken: 'abc.def.ghi' })).status).toBe(401);
      expect((await api.post('/auth/refresh', undefined, {})).status).toBe(400);
    });

    it('logout revokes the refresh token', async () => {
      const s = await login();
      expect((await api.post('/auth/logout', undefined, { refreshToken: s.refreshToken })).status).toBe(200);
      expect((await api.post('/auth/refresh', undefined, { refreshToken: s.refreshToken })).status).toBe(401);
    });
  });

  describe('forgot / reset password', () => {
    it('completes the flow, invalidates the old password, the token and existing sessions', async () => {
      const session = (await api.post('/auth/login', undefined, { email: fx.customer.email, password: fx.customer.password })).body.data;

      const forgot = await api.post('/auth/forgot-password', undefined, { email: fx.customer.email.toUpperCase() });
      expect(forgot.status).toBe(200);
      const token = forgot.body.data.devResetToken as string;
      expect(token).toEqual(expect.any(String));
      // Only a hash of the token is stored.
      const stored = await h.prisma.passwordResetToken.findMany({ where: { userId: fx.customer.id } });
      expect(stored).toHaveLength(1);
      expect(stored[0].tokenHash).not.toBe(token);

      expect((await api.post('/auth/reset-password', undefined, { token, password: 'weak' })).status).toBe(400);

      const reset = await api.post('/auth/reset-password', undefined, { token, password: 'BrandNew123' });
      expect(reset.status).toBe(200);

      expect((await api.post('/auth/login', undefined, { email: fx.customer.email, password: fx.customer.password })).status).toBe(401);
      expect((await api.post('/auth/login', undefined, { email: fx.customer.email, password: 'BrandNew123' })).status).toBe(200);
      expect((await api.post('/auth/refresh', undefined, { refreshToken: session.refreshToken })).status).toBe(401);

      const reuse = await api.post('/auth/reset-password', undefined, { token, password: 'AnotherOne123' });
      expect(reuse.status).toBe(400);
      expect(reuse.body.error.code).toBe('INVALID_RESET_TOKEN');
    });

    it('does not reveal whether an email exists and rejects bogus / expired tokens', async () => {
      const unknown = await api.post('/auth/forgot-password', undefined, { email: 'ghost@example.test' });
      expect(unknown.status).toBe(200);
      expect(unknown.body.data).not.toHaveProperty('devResetToken');

      const bogus = await api.post('/auth/reset-password', undefined, { token: 'nope', password: 'BrandNew123' });
      expect(bogus.status).toBe(400);

      const forgot = await api.post('/auth/forgot-password', undefined, { email: fx.customer.email });
      await h.prisma.passwordResetToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
      const expired = await api.post('/auth/reset-password', undefined, { token: forgot.body.data.devResetToken, password: 'BrandNew123' });
      expect(expired.status).toBe(400);
      expect(expired.body.error.code).toBe('INVALID_RESET_TOKEN');
    });
  });

  describe('RBAC', () => {
    it('anonymous → 401, customer → 403, admin → 200 on /admin/dashboard', async () => {
      expect((await api.get('/admin/dashboard')).status).toBe(401);
      const customer = await api.get('/admin/dashboard', fx.customer.token);
      expect(customer.status).toBe(403);
      expect(customer.body.error.code).toBe('FORBIDDEN');
      const admin = await api.get('/admin/dashboard', fx.admin.token);
      expect(admin.status).toBe(200);
      expect(admin.body.success).toBe(true);
    });

    it('protects other admin endpoints from customers', async () => {
      expect((await api.get('/admin/bookings', fx.customer.token)).status).toBe(403);
      expect((await api.post(`/admin/trips/${fx.trip.id}/seats/block`, fx.customer.token, { seatIds: [fx.seats.L1] })).status).toBe(403);
      expect((await api.get('/admin/trips', fx.customer.token)).status).toBe(403);
    });

    it('a token whose claimed role is tampered with does not elevate privileges', async () => {
      // Role is re-read from the DB, so a customer id signed with role ADMIN is still a customer.
      const { mintToken } = await import('./helpers/harness');
      const forged = mintToken({ id: fx.customer.id, email: fx.customer.email }, 'SUPER_ADMIN');
      expect((await api.get('/admin/dashboard', forged)).status).toBe(403);
    });
  });
});
