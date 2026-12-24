# Authentication & public-endpoint rate limits

Status: **reviewed in Phase 0 (2026-12-22); behaviour unchanged.** This document records how limits work today and how they will become configurable. Tracked as TD-12 in [TECHNICAL_DEBT.md](./TECHNICAL_DEBT.md).

## 1. How limiting works today

`@nestjs/throttler` v6 runs as a global guard (`ThrottlerGuard`, registered in `app.module.ts`). Counters are kept **in memory, per process, keyed by client IP** (`req.ip`).

| Scope | Limit | Where set |
|---|---|---|
| Every route (default) | `THROTTLE_LIMIT` requests per `THROTTLE_TTL_SECONDS` (default **100 / 60 s**) | environment variables (`.env`, validated in `config/env.ts`) |
| `POST /auth/register` | 20 / 60 s | `@Throttle` decorator in `auth/auth.controller.ts` |
| `POST /auth/login` | 20 / 60 s | same |
| `POST /auth/forgot-password` | 5 / 60 s | same |
| `POST /auth/otp/request` | 5 / 60 s | same |
| `POST /auth/otp/verify` | 10 / 60 s | same |
| `POST /contact` | 5 / 60 s | `notifications/contact.controller.ts` |
| `POST /payments/webhook/:provider` (generic since Phase 5) | skipped (`@SkipThrottle`); protected by the provider signature over the raw body, events de-duplicated | `payments.controller.ts` |

Related, already configurable through the configuration engine: OTP validity (`security.otp_ttl_minutes`), wrong-OTP attempts (`security.otp_max_attempts`), reset-link validity (`security.password_reset_ttl_minutes`), token lifetimes (`security.access_token_minutes`, `security.refresh_token_days`).

**Phase 6 note.** Behind a reverse proxy set `TRUST_PROXY_HOPS` (number of proxies); otherwise `req.ip` is the proxy's address and every client shares one counter. Counters are still in memory (TD-110) and there is no per-account lockout (TD-109). Repeated local test runs can trip the 20/60 s login limit (HTTP 429) – wait a minute.

## 2. Why the per-route numbers are fixed

Decorator arguments are evaluated once, when the module is loaded – before the configuration engine (database-backed, per-request) is available. The values therefore cannot call `ConfigEngine.get()` the way other business values do. They are **abuse-protection limits, not business rules**, and are deliberately strict-by-default; changing them today needs a code change and restart.

## 3. Planned design (Phase 5 – "security & scale hardening")

1. **Configuration keys** (GLOBAL scope, `sensitive` so changes need an independent approver):
   - `security.rate_limits` – object keyed by policy name, e.g.
     `{ "auth.login": {limit, windowSeconds}, "auth.register": …, "auth.forgot_password": …, "auth.otp_request": …, "auth.otp_verify": …, "contact.submit": …, "default": … }`
     with zod bounds (limit 1–10 000, window 1–3 600 s). No code default: a missing policy is a startup/health failure that names the key, like every other configuration value.
   - Optional `security.login_lockout` – `{ maxFailures, lockoutMinutes }` for per-account lockout (complements per-IP throttling).
2. **Code change:** replace the static `@Throttle({...})` arguments with `@RateLimit('auth.login')` (metadata only) and a `ConfigThrottlerGuard` extending `ThrottlerGuard` that resolves `{limit, ttl}` for that policy name from `ConfigEngine` (cached 5 s like all config reads) inside `handleRequest`. The existing env values remain as the infrastructure-level default policy.
3. **Shared storage:** move counters to Redis (`@nest-lab/throttler-storage-redis`) so limits hold across instances and restarts; config changes are picked up through the same invalidation channel as other configuration (TD-35).
4. **Client identity:** set Express `trust proxy` correctly behind a load balancer (otherwise every client shares the proxy's IP), and key authentication endpoints by IP **and** normalised account identifier.
5. **UI:** a "Rate limits" section on the Configuration page (existing config UI renders keys by category, so no new screen is required).

## 4. Tests required when implemented
- Policy values read from configuration (change value → next request uses it; missing policy → explicit error naming the key).
- Limit enforcement per route and per IP; 429 body shape; limits shared between two app instances (Redis).
- Approval workflow for changing the sensitive key; audit entry created.
- Webhook route still exempt but signature-verified.

## 5. Operational guidance until then
- Tune the global default with `THROTTLE_LIMIT` / `THROTTLE_TTL_SECONDS` and restart.
- Behind a reverse proxy, configure `trust proxy` before relying on IP limits (currently not set – local development only).
