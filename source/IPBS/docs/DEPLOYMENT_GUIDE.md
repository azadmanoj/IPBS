# IPBS – Deployment guide (staging first)

**Status:** nothing has been deployed. This guide is derived from the code and configuration as audited in Phase 6; every step below is a recommendation that must be rehearsed in a **staging** environment. Do not enable live payments (`PAYMENTS_LIVE_ENABLED`) or onboard real owners as part of a first deployment.

## 1. Topology

```
 Browser ──HTTPS──► reverse proxy / CDN ──► customer-web (static)   https://www.<domain>
                                        ├─► admin-web    (static)   https://admin.<domain>
                                        └─► API (Node 20+)          https://api.<domain>/api/v1
                                                 │
                                                 ├─► PostgreSQL 16 (managed, private network)
                                                 └─► file storage (STORAGE_DIR volume)
```

- **Run exactly one API instance** until TD-110 (in-memory rate limits) and TD-121 (cron jobs run in every instance) are resolved. A single small instance is sufficient for early staging.
- The SPAs are static builds (`npm run build` → `apps/*/dist`). They read the API address at build time (see each app's `.env`/`VITE_*` settings).

## 2. Mandatory production environment

The API **refuses to start** in production unless these hold (`apps/api/src/config/env.ts`):

| Variable | Requirement |
|---|---|
| `NODE_ENV` | `production`. **Without it the API returns password-reset tokens and OTPs in responses (TD-113)** |
| `DATABASE_URL` | real credentials (the local `change_me_local_only` password is rejected) |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | ≥ 32 chars, different from each other, no placeholder words. `openssl rand -hex 48` |
| `DATA_ENCRYPTION_KEY` | ≥ 32 chars, random. **Back it up separately; losing it loses encrypted PAN/GSTIN/bank data** |
| `CORS_ORIGINS` | exact public `https://` origins of both web apps, comma-separated; no wildcard, no localhost |
| `WEB_BASE_URL` | public `https://` address of the customer site (used in e-mailed links) |
| `PAYMENT_MODE` | not `mock`. Use `razorpay` with **sandbox** keys (`rzp_test_…`) for staging |
| `PAYMENTS_LIVE_ENABLED` | `false` until explicit approval and provider KYC. `rzp_live_…` keys are refused unless `true` |

Recommended: `TRUST_PROXY_HOPS=1` (one proxy in front; otherwise rate limits and logs see the proxy's IP), `LOG_FORMAT=json` (default in production), `SWAGGER_ENABLED` unset (Swagger off), `STORAGE_DIR` on a persistent, backed-up volume, `THROTTLE_*` reviewed.

Keep secrets in the platform's secret manager, never in the image or repository.

## 3. First deployment (staging)

1. Provision PostgreSQL; create an application user with the minimum rights; restrict network access to the API only.
2. Install and build: `npm ci && npm run build`.
3. Apply migrations: `npx prisma migrate deploy` (in `packages/prisma`, with `DATABASE_URL`). **Never** run `migrate reset`, `db:seed` or the demo scripts (`scripts/demo-owners.mjs`, `scripts/e2e-booking-journey.mjs`) against staging/production – they create demo accounts with known passwords.
4. Start the API: `node apps/api/dist/main.js` under a process manager (systemd, container orchestrator) with automatic restart. `enableShutdownHooks` is on: send `SIGTERM` and allow ≥ 30 s for in-flight requests.
5. First start creates the permission catalogue, system roles and configuration defaults (bootstrap). The seed refuses to run in production, so create the first Super Admin with the CLI (password from the environment or a hidden prompt, never echoed; strong-password rules; refuses an existing e-mail; audited):
   ```bash
   NEW_USER_PASSWORD='<strong passphrase>' node scripts/create-platform-user.mjs --email you@company.example --name "Your Name"
   ```
   Then immediately create a **second, different** Super Admin (or a custom platform role in the console) – maker–checker approvals (owners, agreements, pricing, settlements, payouts, refunds) must be made by a different person than the author. The script was tested in Phase 6 against the dev database (weak password, demo password, duplicate e-mail, non-platform role and missing-password refusals; one successful creation + login).
6. Serve the SPAs from the CDN/static host with the headers in §5.
7. Probes: liveness `GET /api/v1/health/live`; readiness `GET /api/v1/health/ready` (503 `NOT_READY` when the database is unreachable or the configuration is not initialised).

## 4. Configuration the business must set (database-driven, not code)

Through the admin console (`config.*` permissions, with approval): tax rules, convenience fee, cancellation/refund slabs, seat-lock minutes, settlement frequency/minimum/hold, payout methods, notification channels and templates, upload limits, business timezone and currency. None of these have hardcoded production defaults beyond the seeded development values – review every one before launch.

## 5. Web-server hardening (not implemented by the application)

Terminate TLS 1.2+ at the proxy and redirect HTTP → HTTPS; send `Strict-Transport-Security`. For the SPAs add at least:

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://api.<domain>; frame-ancestors 'none'; base-uri 'self'
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
```

(Adjust `script-src`/`connect-src` when a payment gateway's checkout script is enabled.) Both SPAs keep tokens in `localStorage` (TD-112), so a strict CSP is the main XSS mitigation. Route `/*` to `index.html` for client-side routing. Cache hashed `assets/*` for a year and `index.html` not at all.

## 6. Monitoring and alerting (recommended – none is automatic yet, TD-101)

- Collect JSON logs (each request line has `x-request-id`; query strings are excluded). Alert on 5xx rate, p95 latency, readiness failures, restart loops.
- Database: connections, CPU, disk, replication/backup success, long transactions.
- Business alerts to build or poll via the API: HIGH reconciliation exceptions, `FinancialPosting` rows stuck in a failed state, failed webhooks, stuck PENDING payments, failed refunds, settlements awaiting approval > N days.
- Uptime check on `https://api.<domain>/api/v1/health/ready` and on both sites.

## 7. Rollback

1. Stop traffic (maintenance page). 2. Take a fresh `pg_dump`. 3. Deploy the previous build. 4. If the release included a migration, restore the **pre-release** dump (migrations are additive; the old build normally runs against the new schema, so prefer rolling the code back first and the data only if corrupted). 5. Run `scripts/db-integrity-report.mjs`. See `BACKUP_AND_RESTORE.md`.

## 8. Capacity and cost (indicative only – measure in staging)

Measured on a developer laptop with ~700 bookings: search p50 3.6 ms, seat map 2.1 ms, dashboard ~75 ms, reconciliation 29 ms. That says nothing about production load. A reasonable *starting* point for a pilot is one 1–2 vCPU API instance, a small managed PostgreSQL (2 GB RAM) with backups, and static hosting/CDN for the two SPAs; price it with the chosen cloud's calculator. No infrastructure has been purchased or provisioned.

## 9. Not covered

CI/CD pipeline, container images, infrastructure-as-code, WAF/DDoS, secrets rotation procedure, log retention policy, object storage migration for uploads (TD-102), multi-instance operation, disaster-recovery site.
