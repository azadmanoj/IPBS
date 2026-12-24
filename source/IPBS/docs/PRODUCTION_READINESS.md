# IPBS – Production readiness assessment (Phase 6)

Assessment date: 2026-12-23. Basis: code review, executed tests, scripted end-to-end journey, database and financial integrity scripts, and a measured latency probe on a developer laptop with demo data. No deployment, load test, penetration test or real-provider test was performed.

## Verdict: **READY FOR STAGING**

The platform is ready to be deployed to a **private staging environment** with mock or provider-sandbox payments, synthetic data and internal testers. It is **not** ready for production use with real customers, real owners or real money.

The other possible verdicts were rejected for these reasons:

- *READY FOR PRODUCTION WITH CONDITIONS* – the conditions are not minor: no live-gateway sandbox run, no gateway-settlement reconciliation (TD-97), manual payouts with no statutory deductions (TD-98), no alerting (TD-101), no restore drill, no independent penetration test, no legal/accounting review, placeholder legal text (TD-130).
- *NOT READY* – no known P0/P1 defect remains open; money paths are tested and reconcile.

## 1. Scorecard

| Area | Status | Evidence |
|---|---|---|
| Functional completeness (customer, admin, owner) | Good for staging | Phases 1–5; 32-check scripted journey; browser spot checks |
| Financial correctness | Good | Balanced ledger, immutability triggers, idempotent posting, refund cap, settlement single-claim; `FINANCIAL_RECONCILIATION.md` |
| Business rules in configuration | Good | No hardcoded rates/fees/policies in `apps/api/src`; two timezone hardcodes in the UI/fleet helpers (TD-122/123) |
| Security of code | Good, not independently tested | 309 routes authorised by test; 9 defects fixed; `SECURITY_AUDIT.md` |
| Concurrency | Good | Seat locking, refresh rotation, OTP/reset, settlement and (new) trip/crew scheduling race fixed and tested |
| Database integrity | Good | 28 checks, no critical violation; `DATABASE_INTEGRITY_REPORT.md` |
| Performance (dev scale) | Acceptable | search p50 3.6 ms, seat map 2.1 ms, dashboard ~75 ms, reconciliation 29 ms (was 278 ms); front-end first-load JS reduced (below). **No load test** |
| Operability | Partial | Health/readiness probes, request IDs, JSON logs, graceful shutdown, env validation – but no alerting, no CI, single-instance only (TD-101/110/120/121) |
| Backup / DR | Not proven | Procedures written; development cold backup verified; **no production backup or restore drill** |
| Compliance | Not assessed | Needs lawyer, CA and authority review; `LAUNCH_CHECKLIST.md` §C–D |

## 2. Defects found and fixed in Phase 6 (14)

B1 Swagger in production · B2 weak production configuration accepted · **B3 trip/crew double-booking race (P1)** · B4 concurrent refresh rotation · B5 reset/OTP reuse under concurrency · B6 login timing · B7 oversized body → 500 · B8 config routes without declared permission · B9 hardcoded OTP/reset TTL text · B10 25 missing FK indexes (15 added) · B11 GLOBAL config uniqueness · B12 no probes/request IDs/structured logs/trust-proxy · B13 reconciliation N+1 and unbounded payload · B14 failed counter refund could never be settled. Details, tests and files: `PHASE_6_AUDIT_REPORT.md`.

Also added: `scripts/create-platform-user.mjs` (there was **no** way to create the first admin in production – the seed refuses to run there), front-end bundle splitting. Customer site: the single 898 kB bundle became a 107 kB app chunk plus cacheable vendor chunks, with booking/account/policy pages loaded on demand (first-load JS ≈ 727 kB, was 898 kB). Admin site: vendor chunks only (a 105 kB app chunk + ≈ 640 kB of cacheable vendor code; total size is essentially unchanged at ≈ 745 kB, but libraries are no longer re-downloaded on every release). Route-level lazy loading for the admin app is future work.

## 3. Conditions to move from staging to production

**Must (blocking):**
1. Close TD-113 check (`NODE_ENV=production`), TD-120 (VCS + CI), TD-121 (single instance or job lock), TD-110 (single instance or shared limiter).
2. Backup + restore drill passed and timed; monitoring/alerting live (TD-101).
3. Independent penetration test; fix highs; decide lockout/MFA (TD-109, TD-114).
4. Payment gateway: provider KYC, sandbox end-to-end test, gateway-settlement reconciliation (TD-97), dispute process (TD-99), written approval before `PAYMENTS_LIVE_ENABLED=true`.
5. Payout procedure incl. statutory deductions (TD-98) approved by finance/CA.
6. Lawyer/CA/transport-authority review of agreements, KYC, permits, GST/TCS/TDS and invoices; replace placeholder policy pages (TD-130).
7. Browser/mobile/accessibility test round in staging and UAT by business users.

**Should:** TD-111/112 (token lifetime, CSP), TD-102/116 (object storage, encryption, malware scan), TD-89 (reschedule), TD-117…119 database hardening, TD-125 (fare shown in lists vs. final fare), data-retention automation.

## 4. Infrastructure estimate (indicative, unpriced)

Pilot: 1 API instance (1–2 vCPU, 2 GB), managed PostgreSQL 16 (2 GB RAM, ≥ 20 GB, PITR enabled), static hosting + CDN for two SPAs, object storage for uploads when TD-102 is done, log/metrics service, secret manager, a transactional e-mail/SMS provider. Scale-out requires TD-110 and TD-121 first. Nothing has been bought or provisioned; obtain real quotes from the chosen cloud provider.

## 5. Re-assessment trigger

Re-run this assessment (and `scripts/db-integrity-report.mjs`, `scripts/financial-reconciliation-report.mjs`, the full test suites and the E2E script) after staging is deployed and after every item in §3 "Must" is closed.
