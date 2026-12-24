# IPBS – Phase 6 audit report (platform audit, bug fixing and production readiness)

Date: 2026-12-23 · Scope: the whole platform as built in Phases 0–5. Approach: verify the code and running system rather than trust earlier documents; fix verified defects with regression tests; no live payments, no real data, no destructive database operation. **Verdict: READY FOR STAGING** (see `PRODUCTION_READINESS.md`).

## 1. Method and safety

- **Backups before any change** (cold, listing verified): `../IPBS-backups/phase6-db-20261223-142809.tgz`, `phase6-src-20261223-142809.tgz`. The folder is not a git repository (TD-120).
- Database changes: one additive migration (`20261223094500_phase6_integrity_indexes`): 15 indexes + 1 partial unique index. No data was changed, reset or deleted. The only data added to the dev DB are labelled `E2E-*` owners/bookings created by the E2E script, and one deactivated test staff account (`p6.cli@ipbs.local`).
- Read-only scripts produced the reconciliation and integrity numbers (`scripts/db-integrity-report.mjs`, `scripts/financial-reconciliation-report.mjs`).

## 2. What was audited

| Area | How | Outcome |
|---|---|---|
| API surface | Route inventory from Nest metadata: 309 routes (21 public, 269 permission-guarded, 19 self-service) | All classified; anonymous → 401, customer → 403 on every guarded route (tested) |
| Customer web | Code review, spot checks in browser, scripted journey through the same endpoints | Search, seat map, quote, booking, mock payment, ticket, cancellation work; bundle split |
| Admin web (Super Admin) | Code review; browser spot check; earlier phase smoke tests | Works; timezone hardcode logged (TD-122) |
| Owner dashboard | Browser spot check as Demo Sharma; isolation tests | Real data; owner confined to own records |
| Business logic hardcodes | Source scan for rates, fees, tax, lock durations, timeouts, city names, timezone | No hardcoded business rates in `apps/api/src`; timezone hardcodes in admin-web `format.ts`, API `IST_OFFSET_MIN`, one literal in customer search (TD-122/123); legal text hardcoded (TD-130) |
| Commission/agreements | Re-read calculator and posting; E2E (10% of ticket fare, refund reversal) | Correct; missing agreement blocks finalisation, never zero |
| Financial accuracy | Ledger balance, immutability, idempotency, refund cap, settlement claim, reconciliation | No discrepancy in new-model data; legacy data excluded by design (`FINANCIAL_RECONCILIATION.md`) |
| Security | Route authorisation, tokens, headers, errors, env, files, dependencies | 9 fixed, 8 open items (`SECURITY_AUDIT.md`) |
| Database | 28 integrity checks, index and constraint review | No critical violation; `DATABASE_INTEGRITY_REPORT.md` |
| Concurrency | Existing seat/settlement suites + new scheduling, token, OTP races | Race in trip/crew scheduling found and fixed (B3) |
| Performance | Latency probe, query-pattern scan, bundle review | N+1 removed (B13); bundle split; no load test |
| Integrations | Adapter review and tests (below) | Safe defaults; real providers untested |
| Operations | Probes, logging, shutdown, backups, deployment | Added probes, request IDs, JSON logs; docs written |

### Integration audit (payment, SMS, WhatsApp, e-mail, maps, GPS, accounting, analytics, invoice)

- All adapters sit behind one registry (`IntegrationRegistry`); defaults are `mock` (payment, maps, GPS, accounting, analytics) and `console` (SMS, e-mail, WhatsApp). `razorpay` needs keys; `rzp_live_…` keys are refused unless `PAYMENTS_LIVE_ENABLED=true`.
- Secrets live in environment variables only; the integrations API returns presence/health, never values (proved with fake secrets in `payments-phase5`). The customer bundle only contains the public Razorpay key id variable.
- Provider failure: e-mail/SMS/WhatsApp sends never throw into business flows (test added). Notifications de-duplicate with a `dedupeKey`. Payments: verified, de-duplicated webhooks plus a periodic re-check sweep for delayed confirmation.
- **Not verified:** any real provider (no credentials); delivery receipts; provider rate limits and timeouts beyond what the adapters implement.

## 3. Bug register

| ID | Sev | Defect | Status | Test |
|---|---|---|---|---|
| B1 | P1 | Swagger UI exposed in production | Fixed | phase6-security |
| B2 | P1 | Production accepted placeholder/short/equal JWT secrets, local DB password, wildcard/localhost CORS, non-https base URL | Fixed | phase6-security |
| B3 | P1 | **Trip/crew double-booking race**: availability checks ran outside the write transaction, so concurrent creates all succeeded | Fixed (advisory locks + re-check in transaction in create, update, reschedule) | phase6-concurrency (4 of 6 fail without the fix) |
| B4 | P2 | Concurrent refresh-token rotation created two sessions | Fixed | phase6-security |
| B5 | P2 | Password-reset token / OTP reusable under concurrency | Fixed | phase6-security |
| B6 | P3 | Login timing revealed existing accounts | Fixed | phase6-security |
| B7 | P2 | Oversized/malformed body → 500 | Fixed (413/400/415) | phase6-security |
| B8 | P3 | Config write routes enforced permission only in the controller | Fixed | route inventory |
| B9 | P3 | Hardcoded 30/5-minute TTL text in reset mail and OTP SMS | Fixed | auth tests |
| B10 | P2 | 25 foreign keys without index | 15 added; 10 remain (TD-117) | integrity script |
| B11 | P2 | GLOBAL configuration uniqueness not enforced (NULL scope) | Fixed (partial unique index) | integrity CFG-1 |
| B12 | P2 | No readiness probe, request IDs, structured logs, trust-proxy, explicit body limit | Fixed | phase6-security |
| B13 | P2 | Reconciliation N+1 (one query per booking) and unbounded 139 kB payload | Fixed (278 ms/139 kB → 29 ms/40 kB; cap 200 with `truncated`) | phase6-regression |
| B14 | P3 | A FAILED counter (cash) refund could never be settled | Fixed | phase6-regression |
| — | P1 (ops) | No way to create the first admin in production (seed refuses) | Added `scripts/create-platform-user.mjs` | manual run, refusal paths |

No P0 was found. Items found but **not** fixed are in `TECHNICAL_DEBT.md` (TD-109…TD-130).

## 4. Key files changed

API: `config/env.ts`, `app.setup.ts`, `main.ts`, `common/middleware/request-context.ts` (new), `common/filters/all-exceptions.filter.ts`, `health/health.controller.ts`, `auth/auth.service.ts`, `trips/trips.service.ts`, `finance/posting.service.ts`, `finance/reconciliation.service.ts`, `finance/finance-admin.service.ts`, `payments/payments.service.ts`, `platform/platform.controller.ts`. Database: `packages/prisma/prisma/schema.prisma` and the new migration. Web: `admin-web/vite.config.ts`, `customer-web/vite.config.ts`, `customer-web/src/App.tsx`, `admin-web/src/pages/finance/reconciliation-tab.tsx` (refund-failed help text). Tests: `phase6-security.spec.ts`, `phase6-concurrency.spec.ts`, `phase6-regression.spec.ts`, `helpers/route-inventory.ts`. Scripts: `db-integrity-report.mjs`, `financial-reconciliation-report.mjs`, `e2e-booking-journey.mjs`, `create-platform-user.mjs`. Config: `.env.example`.

## 5. Test and build results (executed)

API 31 suites / **639 tests pass** (was 595; +44); admin-web 31 tests pass; `npm run typecheck` 0 errors; `npm run build` succeeds for all four workspaces; E2E journey 32/32; integrity script 0 critical violations. There is no lint configuration (TD-124). See `END_TO_END_TEST_REPORT.md` for what was and was not run in a browser.

## 6. Measured performance (dev laptop, ~700 bookings, single user)

Search p50 3.6 ms · seat map 2.1 ms · admin dashboard ≈ 75 ms · reconciliation 29 ms (was 278 ms) · most other endpoints single-digit ms. These say nothing about concurrency under load.

## 7. Open risks that matter most

1. No payment-gateway sandbox run and no gateway-settlement reconciliation (TD-97). 2. Manual payouts without statutory deductions (TD-98). 3. No alerting, CI, restore drill (TD-101, TD-120). 4. Single-instance constraints (TD-110, TD-121). 5. Legal/tax/permit compliance not assessed; policy text is placeholder (TD-130). 6. 690 legacy demo bookings (₹1,589,482.50) are outside the ledger and need a business decision if they ever represent real money.

## 8. Related documents

`PRODUCTION_READINESS.md` · `SECURITY_AUDIT.md` · `FINANCIAL_RECONCILIATION.md` · `DATABASE_INTEGRITY_REPORT.md` · `END_TO_END_TEST_REPORT.md` · `DEPLOYMENT_GUIDE.md` · `BACKUP_AND_RESTORE.md` · `LAUNCH_CHECKLIST.md` · `TECHNICAL_DEBT.md` · `../DEVELOPMENT_PROGRESS.md`
