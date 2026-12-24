# IPBS – Implementation Roadmap

Principles: configuration over code; additive migrations; backend → tests → UI per feature; each phase ends with green `typecheck` + `npm test`, a short demo script, and updated `DEVELOPMENT_PROGRESS.md`. Phases are small and independently shippable; the dependency graph below shows what can run in parallel.

Baseline (audit 2026-12-22): 250/250 API tests pass; foundation, pricing, finance, integrations, fleet and offline-booking **backends exist**; owners/agreements API and most admin UI are missing. See [PROJECT_AUDIT.md](./PROJECT_AUDIT.md) · [DATABASE_ARCHITECTURE.md](./DATABASE_ARCHITECTURE.md) · [TECHNICAL_DEBT.md](./TECHNICAL_DEBT.md).

```
P0 ─┬─► P1 ─► P2 ─┬─► P3A (pricing UI)
    │             ├─► P3B (fleet/ops UI)  ─► P3C (network flexibility)
    │             └─► P4 (finance hardening + UI) ─► P6 (booking ops UI, reporting)
    └─► P5 (security & scale)  (can start after P0, finishes after P4)    P7 (i18n/multi-currency) needs P0, P3C, P4
                                                                          P8 (performance & release) needs all
```

Definition of done for every phase: validation (DTO/zod) · authorization via permissions + owner isolation · migration (if any) reviewed and applied to dev + test DB · unit/integration tests · UI screens with loading/error/empty states · docs + progress file updated · no new hardcoded business values.

---

## Phase 0 – Hardening & de-hardcoding (≈ 2–3 days) — ✅ COMPLETED 2026-12-22

> Delivered with these scope adjustments: **no database migration** was made (the partial unique index for GLOBAL config rows, TD-28, is deferred); rate-limit configurability was *reviewed and documented* ([AUTH_RATE_LIMITING.md](./AUTH_RATE_LIMITING.md)) rather than implemented; npm advisories were *reviewed, not upgraded* ([DEPENDENCY_AUDIT.md](./DEPENDENCY_AUDIT.md)); upload limits were centralised (`UploadPolicyService`, `platform.upload_max_mb`, `platform.upload_allowed_types`); independent approval was extended to config, pricing rules, expenses and settlements. Details: `DEVELOPMENT_PROGRESS.md`.

**Features**
- Remove remaining hardcoded values: payment currency from booking/`financial.currency` (TD-03); ticket PDF refund text and tax label rendered from `cancellation.refund_slabs`/`tax.rules` (TD-04); admin-web formatting from public config (TD-13); search price filter from returned fare range.
- Config-aware auth throttling (`security.auth_rate_limits` key) (TD-12).
- Pricing-rule write permission: add `pricing.manage` (platform) and `pricing.owner.manage` (owner) checks (TD-08).
- Default `security.allow_self_approval = false` outside `NODE_ENV=development` (TD-09).
- Clean `.env.example`, stale README/progress docs, delete empty `finance-parts/` dir (TD-16, 37).
- Decide on the three unused catalog keys/`commission.calculator.ts` added before the audit (they become Phase 1 inputs).

**Database changes**
- Partial unique index for GLOBAL configuration rows (`WHERE "scopeId" IS NULL`) (TD-28).
- Seed new permission `pricing.owner.manage` (data only, via bootstrap).

**Backend changes**
- `payments.service` currency; `ticket.service` policy/tax text; new throttler guard reading the engine; `pricing-rules.service.assertCanWrite`.

**Frontend changes**
- `admin-web/lib/format.ts` → runtime config provider (mirror of customer-web); remove `₹` literals in trips/search pages.

**Security considerations**
- Maker-checker default; least-privilege pricing writes; rate limits remain enforced when config is unavailable (safe fallback = strictest).

**Tests required**
- Payment order currency follows config; ticket PDF text equals configured slabs (parse PDF text); throttler honours config; pricing write denied for owner without permission; duplicate GLOBAL config insert rejected by DB.

**Dependencies**: none.

---

## Phase 1 – Owners & Agreements backend — split into 1A (✅ done 2026-12-22) and 1B (✅ done 2026-12-22)

> **Phase 1A delivered** (backend + database only, no UI, no ledger/commission change): owner registration and lifecycle (`DRAFT → PENDING_APPROVAL → ACTIVE/REJECTED → SUSPENDED/INACTIVE`) with approval history, contacts, encrypted bank accounts and tax ids (masked, audited reveal), KYC documents (central upload policy, authenticated owner-isolated downloads, verification), maker-checker **change requests** for identity/bank changes of approved owners, owner activity/audit view; commercial agreements (types: percentage, fixed per booking/ticket, subscription, registration, revenue share, profit share, hybrid, custom) with explicit calculation basis, tax codes, min/max, refund treatment, settlement terms, scope (owner/route/bus/trip), immutable versions, independent approval, owner acceptance (config), conflict detection under a per-owner lock, termination, expiry sweeper, supporting documents, and `AgreementResolutionService` (TRIP > BUS > ROUTE > OWNER, error on ambiguity/absence). Two migrations (`owner_status_values`, `owners_agreements`), 86 new tests. Details: `DEVELOPMENT_PROGRESS.md`, `DATABASE_ARCHITECTURE.md`.
>
> **Phase 1B delivered (2026-12-22):** the placeholder is gone; `AgreementCommissionCalculator` (built on `AgreementResolutionService`) is the only provider. Financial finalisation is tracked separately from booking and payment status (`FinancialPosting`: `PENDING/POSTED/FAILED/NOT_APPLICABLE/LEGACY`), fails with `NO_ACTIVE_AGREEMENT` / `AGREEMENT_AMBIGUOUS` instead of posting zero, and records a recoverable exception with back-off and manual retry. Every collection snapshots the agreement version, inputs, bases and result; refunds reverse from that snapshot. Finance consumes `agreement.version_approved` (the planned `agreement.activated` event was not needed): registration fees once per agreement + label, subscriptions in advance per period, profit share for closed periods only. Migration `20261222121837_financial_finalization` (additive). The 690 demo collections / 52 refunds are marked `LEGACY`, never auto-posted; a dry-run report and a controlled per-owner release exist. Formulas, triggers and the legacy procedure: [DEVELOPMENT_PROGRESS.md](../DEVELOPMENT_PROGRESS.md). **Deferred from the original 1B list:** switching `trips.service`'s agreement check to the resolver (TD-52 – changes trip behaviour, needs your decision) and an owner performance summary endpoint (Phase 6, reporting).
>
> Original scope of Phase 1 (kept below for reference):

**Features**
1. Owner lifecycle API: register (individual/business), edit profile, list/search/filter, get, **status workflow** `PENDING_VERIFICATION → ACTIVE → SUSPENDED/TERMINATED → reactivate` with reason; verification workflow requiring configured documents (`registration.required_document_types`, `registration.require_verification_before_activation`).
2. Contacts (multiple, one primary), **bank accounts** (multiple, AES-256-GCM, masked by default, `owners.bank.view` to reveal, change requires approval + audit, one primary, verification status).
3. **Documents**: upload/download/verify/reject with expiry; secure streaming; limits from `registration.document_max_mb`.
4. **Agreements**: draft → submit → approve (`agreements.approve`, maker-checker) → optional owner acceptance (`commission.require_owner_acceptance`) → **activate**; new **versions** instead of edits; effective/expiry dates; terminate; overlap prevention; full history. Component types: percentage commission, fixed per booking, fixed per ticket, monthly subscription, one-time registration, revenue share, profit share, custom; min/max; tax codes; frequency; refund treatment; settlement terms (frequency, hold days, minimum payout, `deductExpenses`).
5. Replace `PlaceholderCommissionCalculator` with `AgreementCommissionCalculator`; emit `agreement.activated` (Finance posts registration fees), `owner.status_changed`.
6. Owner staff creation inherited from existing user APIs; owner performance summary endpoint (bookings, revenue, occupancy per bus/route).
7. Owner suspension immediately blocks new trips/sales/staff logins (already enforced) and optionally cancels future sales per config.

**Database changes**
- Exclusion constraint on overlapping ACTIVE `AgreementVersion` per agreement/owner (btree_gist) (TD-29).
- CHECK constraints: rate 0–100, amounts ≥ 0, min ≤ max (TD-30); switch agreement-tree FKs to `Restrict`.
- `OwnerBankAccount`: `pendingChange Json?`, `approvedByUserId`, `approvedAt`; `OwnerDocument.type` validated by config (no schema change).
- Optional `BusOwner.currency`, `BusOwner.operatingRegion` (nullable, future use).
- Migration name: `owners_agreements`.

**Backend changes** (`apps/api/src/owners/**`)
- `OwnersService`, `OwnerBankAccountsService`, `OwnerDocumentsService`, `AgreementsService`, `AgreementCommissionCalculator`, controllers under `/admin/owners` and `/admin/agreements`, owner self-service under `/owner/profile` (permission `owners.self.edit`); shared `StorageModule` (merge duplicate fleet/owner upload logic, TD-33); DTO validation; audit entries for every change; events.

**Frontend changes**: none (API + Swagger only; UI in Phase 2).

**Security considerations**
- Owner users only see/edit their own profile, contacts, documents; bank numbers never returned unmasked except with `owners.bank.view` + audit entry; documents streamed with `nosniff`/`no-store`, magic-byte checks, random names, owner check; agreement approval cannot be done by the proposer when self-approval is off; status changes need reason; sensitive-field changes (bank, legal name, tax id) audited with before/after (masked).

**Tests required**
- Calculator unit tests per component type, hybrid agreements, min/max, tax on commission, refund reversal modes (full/proportional/retain), rounding, version selection by date, no-agreement → 409.
- Lifecycle tests (register → verify → activate → suspend → reactivate), activation gating by documents, staff blocked while suspended.
- Agreement version/approval/overlap/acceptance tests; `agreement.activated` creates registration-fee ledger entries exactly once.
- Isolation tests: owner A cannot read/modify owner B profile, bank, docs, agreements (403/404); bank masking; document download isolation.
- Finance posting uses real commission (end-to-end booking → ledger shows commission and owner payable).

**Dependencies**: Phase 0 (permissions, currency). Unblocks P2, P4.

---

## Phase 2 – Owner & Agreement admin UI, isolation/permission test harness (≈ 4–6 days) — ✅ DELIVERED 2026-12-23 (Super Admin dashboard)

> **Phase 2 delivered (2026-12-23):** responsive IPBS shell (collapsible sidebar, breadcrumbs, profile menu, permission- and implementation-aware navigation, lazy-loaded pages); **dashboard** with date / owner / route filters and a stated definition and date basis for every metric, ledger figures kept apart from operational ones, trends and pending approvals; **owner screens** (list, register, profile, masked tax ids with audited reveal, contacts, bank accounts, KYC documents, approve / reject / suspend / reactivate, buses, financial summary, history and audit trail, change-request queue); **agreement screens** (builder with explicit basis / refund treatment, versions, submit / approve / reject / accept / terminate, documents, audit trail); **fleet** (alerts, documents, maintenance); **routes** (return-route creation); **configuration** (effective values, feature flags, effective dates, approvals); **read-only finance** (balances, ledger, commission, refunds, settlements, postings, legacy dry run). Backend additions without a migration: `GET /admin/dashboard/overview`, `GET /admin/finance/commission/summary`, `GET /admin/agreements/:id/activity`. 21 new API tests + 17 admin-web unit tests. Details: [DEVELOPMENT_PROGRESS.md](../DEVELOPMENT_PROGRESS.md).
>
> **Deliberately not in Phase 2** (moved / still open): the commission simulator `POST /admin/agreements/simulate`, the owner-portal shell for `BUS_OWNER`, the owner-isolation and permission **matrix** generators (TD-42/43), Playwright E2E (TD-44 / TD-72), and screens for pricing, expenses, integrations and settlements (TD-71).

**Original plan (kept for reference):**

**Features**
- Admin screens: Owners list/detail (profile, contacts, bank accounts, documents with preview/download, verification, suspend/reactivate), Agreement builder (component editor, version timeline, approve/accept/terminate, commission simulator "what would this booking pay?"), owner onboarding wizard.
- Owner-portal shell for `BUS_OWNER`: My profile, My agreement (read + accept), My documents.
- Make `OwnerSelect` work (now backed by `/admin/owners`).
- Automated **owner-isolation matrix** and **permission matrix** test generators (TD-42/43); frontend test setup (Vitest + Testing Library) and Playwright smoke project (TD-44).

**Database changes**: none.

**Backend changes**: small additions only (commission simulator endpoint `POST /admin/agreements/simulate`; route/permission metadata export used by the matrix test).

**Frontend changes**: `pages/owners.tsx`, `pages/owner-detail.tsx`, `pages/agreements.tsx`, `pages/my-profile.tsx`; nav entries already exist; shared components for file upload and masked fields.

**Security considerations**: bank details masked in UI; reveal action logs and requires re-entering password (step-up) ; downloads use authenticated fetch (blob), never public URLs; no secrets in bundles.

**Tests required**: matrix tests over every `/admin/**` route; Playwright: register owner → upload doc → verify → create agreement → approve → activate; component tests for agreement builder validation.

**Dependencies**: Phase 1.

---

## Phase 3 (owner dashboard) – ✅ DELIVERED 2026-12-23

> The earlier plan below calls the pricing / fleet / network work "3A / 3B / 3C". The delivered **Phase 3** is the multi-tenant **Bus Owner dashboard** that was requested after Phase 2; the lettered phases remain open.

**Features** – owner-aware dashboard (bus and route filters, payable, settlement history); "My business" (profile, KYC documents, bank-change requests, read-only agreements – Phase 2 screens reused); bus registration with **platform approval** and bus-document verification; trip scheduling on approved buses only with overlap prevention; trip **cancel / reschedule requests** decided by the platform; counter / agent / walk-in booking entry through the central booking service; passenger manifest; ticket download; cancellation-request handling; expenses (record → submit → independent approval); finance views and statement CSV; owner staff incl. the new `BOOKING_AGENT` role with a permission ceiling.

**Database changes** – one additive migration (`20261223050935_bus_approval_trip_changes`): `Bus` approval fields, `BusDocument` review fields, `TripChangeRequest`. Existing buses / documents backfilled as approved / verified.

**Backend changes** – bus approve / reject / resubmit; document verify / reject; `POST /admin/trips/:id/change-requests`, `GET /admin/trip-change-requests`, approve / reject; `GET /admin/staff-roles`; `busId` filter on the dashboard overview; `POST /admin/refunds/:id/settle-manual`; passenger masking and booking visibility helpers (`common/pii.ts`); new permissions `buses.approve`, `trips.approve`, `passengers.view`, `bookings.view_all`; role `BOOKING_AGENT`.

**Frontend changes** – `/sell`, `/trips/:id/manifest`, `/expenses`; Buses (approval column, approve / reject / resubmit), Trips (tabs, change requests), Fleet (document review), Bookings (ticket download, cancellation-request filter, manual-refund settlement, masked data), Dashboard (bus filter, settlement history), Users (role picker from `/admin/staff-roles`), Finance (legacy reconciliation hidden for owners), "My business" nav label for owners.

**Security considerations** – owner scope always derived from the token (a supplied foreign `ownerId` is refused, 403); staff cannot be granted more than the granting user holds, cannot change their own role, and cannot manage accounts above their permissions; independent approval for buses, trip changes and expenses; passenger PII masked unless `passengers.view`; agents see only their own bookings.

**Tests** – `phase3-fleet-trips.spec.ts` (16) and `phase3-isolation.spec.ts` (16) + 3 admin-web nav tests; full API suite 22 suites / 495 tests.

**Dependencies** – Phases 1A, 1B, 2. **Unblocks** – Phase 4 (finance hardening), 3B (fleet UI depth).

---

## Phase 6 (platform audit, bug fixing and production readiness) – ✅ DELIVERED 2026-12-23

14 defects fixed (one P1 concurrency race in trip scheduling, two P1 production-configuration issues), one additive index migration, 44 new tests (API now 639), integrity/reconciliation/E2E scripts, a first-admin CLI and nine audit/operations documents. **Verdict: READY FOR STAGING.** Remaining before production: payment-gateway sandbox and settlement reconciliation (TD-97), payout process (TD-98), alerting, CI and restore drill (TD-101, TD-120), penetration test, legal/tax/permit review (TD-130 and `docs/LAUNCH_CHECKLIST.md`). See [PRODUCTION_READINESS.md](./PRODUCTION_READINESS.md).

---

## Phase 5 (payments, settlements and financial reports) – ✅ DELIVERED 2026-12-23

> The older plan below also lists a "Phase 4 – Finance hardening" and a "Phase 5 – Integrations/templates UI + security & scale hardening". The delivered **Phase 5** is the payments / settlements / reporting phase requested after Phase 4; it delivers most of the finance-hardening list (settlement actions UI, payout record, reconciliation workflow, financial reports and exports). See [PAYMENTS_AND_SETTLEMENTS.md](PAYMENTS_AND_SETTLEMENTS.md).

**Features** – provider-adapter payments with verified, idempotent callbacks, delayed-confirmation sweep and re-check, retries; refunds with a hard cap, async gateway refunds, retry and an approval workflow (refund requests); settlement payouts with a confirmed bank record (initiate → confirm → reverse / fail), statements (JSON / CSV / Excel); expense receipts; nine financial reports with date / owner / route / bus filters and CSV / Excel export; reconciliation exceptions with auto-clear, repair, waiver and maker-checker adjustments.

**Database changes** – one additive migration (`20261223070500_phase5_payments_settlements`): `PaymentWebhookEvent`, `RefundRequest`, `SettlementPayout`, `ExpenseReceipt`, `ReconciliationException`, `AdjustmentRequest`, `Refund.idempotencyKey / failureReason / lastCheckedAt`, `Payment.lastCheckedAt / checkAttempts`, `SettlementStatus` + `PAYOUT_PENDING`, `REVERSED`; CHECK constraints (positive amounts, CONFIRMED payout needs reference + ledger transaction) and a partial unique index (one live payout per settlement).

**Backend changes** – `payments/` (`RefundsService`, `PaymentWebhooksService`, `PaymentOpsService`, `RefundRequestsService`, controllers `admin/payments`, `admin/refunds`, `admin/refund-requests`, generic `POST /payments/webhook/:provider`); `finance/` (`SettlementPayoutsService`, `SettlementStatementService`, `ExpenseReceiptsService`, `ReconciliationExceptionsService` + `admin/reconciliation`); `reports/financial-reports.*`; `common/utils/xlsx.ts`, `export-response.ts`; live-payments gate in the integration registry.

**Frontend changes** – admin: `/payments`, Finance → Settlements (workflow dialog) and Reconciliation, Reports → Financial reports, Expenses → Receipts.

**Security considerations** – callbacks verified over the raw body and stored once; amount must match; no frontend-only confirmation; no card data or provider secrets stored or returned; live keys refused without an explicit operator flag; refund cap under a row lock; maker-checker on refund requests, payout confirmation and adjustments; owner isolation on every new read and export; exports need `reports.export`; CSV formula injection neutralised; receipts through the central upload policy with authenticated downloads.

**Tests** – 58 new API tests (payments 22, settlements 19, reports + reconciliation 17) and 7 admin-web unit tests; regression: all earlier suites unchanged.

**Dependencies** – Phases 1B, 3, 4.

---

## Phase 4 (pricing, scheduling and booking) – ✅ DELIVERED 2026-12-23

> The older plan below also has a "Phase 4 – Finance hardening". The delivered **Phase 4** is the pricing / trip-scheduling / booking-flow phase that was requested after Phase 3; it also delivers the **Pricing admin UI** planned as 3A. Finance hardening is still open.

**Features** – pricing management UI (rules, **versions**, approval, effective dates, scope, priority, **conflict analysis**, fare **simulator** with the complete breakdown with / without a draft rule, coupons, holiday calendar); explicit precedence; recurring trip **schedules** (one-time, daily, weekly, custom) with dry-run preview, per-date outcomes, pause / resume / cancel, trip **duplication**, platform trip **cancellation** with full refunds; stop-sequence validation; `RESERVED` seats; coupon admin with per-customer and total limits (race-safe) and route / owner scope; **price revalidation** (`expectedTotal` → 409 `PRICE_CHANGED`); the customer checkout re-quotes on boarding / dropping changes, shows refund terms and needs consent.

**Database changes** – one additive migration (`20261223061051_phase4_pricing_scheduling`): rule versioning columns, coupon limits, `TripSeat` reservation columns + enum value, `TripSchedule`, `Trip.scheduleId`, CHECK constraints.

**Backend changes** – `pricing-rules` versions / conflicts endpoints and approval-time conflict blocking; `admin/coupons`; `admin/trip-schedules` (+ `generate`, `pause`, `resume`, `cancel`); `admin/trips/:id/duplicate` and `/cancel`; `admin/trips/:id/seats/reserve|unreserve`; `TripsService.prepare` (single rule set for manual, generated and duplicated trips); `PricingService.lockAndCheckCoupon`; quote accepts boarding / dropping points.

**Frontend changes** – admin: `/pricing` (rules, simulator, coupons, holidays), Trips → Schedules tab, duplicate and cancel-trip actions, reserve / un-reserve on the seat map, reserved seats sellable on `/sell`; customer: checkout terms + consent, price-changed handling, point-aware quote.

**Security considerations** – owner isolation on every new endpoint (schedules, duplication, coupons, reservations); maker-checker for rules and new versions; owner coupons forced to the owner and owner-funded; owners cannot create coupons / rules unless the platform enabled it; only `trips.approve` cancels a trip outright; reservations need `seats.manage`.

**Tests** – `phase4-pricing.spec.ts` (19), `phase4-scheduling.spec.ts` (15), `phase4-booking-flow.spec.ts` (8), 4 admin-web unit tests; three older tests updated for the new precedence / versioning / coupon semantics. API suite: 25 suites / 537 tests.

**Not delivered (see TECHNICAL_DEBT TD-89)** – moving an existing booking to another trip ("booking reschedule"): ledger postings are keyed to the original trip, so it needs its own design. Supported today: trip-level reschedule (Phase 3 request flow) and cancel + rebook.

**Dependencies** – Phases 1A, 1B, 2, 3.

---

## Phase 3A – Pricing admin UI (≈ 3–4 days)

**Features**: rule list/filter, rule builder (conditions from the evaluator's 16 fields, 6 actions, priority, stack/exclusive, scope owner/route/bus, effective dates), approval queue, activate/deactivate, **fare preview/simulator** with applied-rules trace, holidays calendar, coupons screen (owner/platform scoped), per-owner toggle `pricing.owners_can_manage_rules`.

**Database changes**: none (coupon admin may need `Coupon.isActive` index only if missing).

**Backend changes**: coupon CRUD endpoints with owner scope + audit if not present; expose evaluator schema (`GET /admin/pricing-rules/schema`) so UI is data-driven.

**Frontend changes**: `pages/pricing.tsx`, `pages/coupons.tsx`, `pages/holidays.tsx` (split components).

**Security considerations**: owner users restricted to own owner/bus/trip scope and need approval per config; preview endpoint never leaks other owners' rules; server-side validation of conditions (no arbitrary JSON executed).

**Tests required**: UI form validation; API schema endpoint; owner-created rule pending until approved; precedence/stack/exclusive regression suite stays green; coupon usage limit concurrency.

**Dependencies**: Phase 0 (permissions), Phase 2 (owner components).

---

## Phase 3B – Fleet & operations UI (≈ 4–5 days)

**Features**: vehicle documents (upload, expiry, download), maintenance schedules (create/complete/recurring), fleet alerts dashboard (insurance/permit/fitness/maintenance), trip assignments (driver/conductor/conflict messages), trip manifest print, bus amenities editing, seat-layout editor improvements for decks/categories.

**Database changes**: `Bus.amenities` normalisation only if currently free text (verify) – otherwise none.

**Backend changes**: none expected (APIs exist); add `GET /admin/trips/:id/manifest.pdf` if required; add notification dispatch for expiring documents via template + integration adapter.

**Frontend changes**: `pages/fleet.tsx`, additions to `trips.tsx` (assignments, manifest), `buses.tsx` (documents/maintenance tabs).

**Security considerations**: document download isolation; owner can only manage own buses/crew; assignments cannot cross owners.

**Tests required**: dedicated `fleet.spec.ts` (documents, maintenance, alerts, assignment conflicts, isolation); UI tests for upload errors.

**Dependencies**: Phase 2 (shared upload/owner components).

---

## Phase 3C – Network & fleet flexibility (≈ 4–6 days)

**Features**: configurable **bus categories** and **seat categories**; per-trip fare table keyed by category (replace three fixed fare columns); operating **regions/states**; optional owner-proposed routes with approval; DB-level trip/crew overlap protection.

**Database changes** (additive → backfill → switch): `Region`, `City.regionId`, `BusCategory`, `SeatCategory`, `TripFare(tripId, seatCategoryId, amount)`, `Route.ownerId?`, `Route.approvalStatus`; exclusion constraints on `Trip(busId, tstzrange)` and `TripAssignment` (TD-17, TD-29). Migration `network_flexibility`; legacy fare columns kept until cut-over.

**Backend changes**: `trips.service` fare resolution via `TripFare` with fallback to legacy columns during transition; seat generation from `SeatCategory`; search filters use categories; admin CRUD for regions/categories.

**Frontend changes**: Regions & categories screens; trip form uses category fare table; customer filters driven by categories.

**Security considerations**: owner-proposed routes cannot be sold until approved; category edits affecting live trips require approval.

**Tests required**: migration on a populated copy (no data loss), search/booking regression, concurrency test for overlapping trip creation, backwards-compat for legacy trips.

**Dependencies**: Phase 2, 3B. Breaking change: API shape of trip fare fields (versioned, legacy fields remain readable).

---

## Phase 4 – Finance hardening & finance UI (≈ 6–8 days)

**Features**
- **Outbox** for domain events with retries/dead-letter view (TD-06); awaitable event drain for tests (TD-38).
- Chart of accounts (`Account`) + mapping for custom income/expense categories and accounting exports (TD-18).
- **Back-fill** (🟡 delivered in Phase 1B as the controlled per-owner legacy release; Phase 4 adds the UI, maker-checker and bulk tooling – TD-05, TD-66).
- Finance UI: balances, ledger explorer with transaction detail + snapshot, reversals/adjustments, owner statements (CSV/print), settlements lifecycle (generate → approve → pay with idempotency keys), reconciliation report, expenses (draft→submit→approve, driver/conductor payments, fuel/toll/maintenance), expense categories, subscription billing run.
- Dedicated finance test-suite (TD-41).

**Database changes**: `Account`, `OutboxEvent`, `FinancialTransactionLine.accountId` (nullable → backfill from string account), job-interval config keys (TD-15). Migration `finance_hardening`.

**Backend changes**: outbox publisher + worker (cron/polling), retry policy from config, back-fill CLI/endpoint, exports include account codes.

**Frontend changes**: `pages/finance.tsx` (tabs), `pages/expenses.tsx`, `pages/settlements.tsx`.

**Security considerations**: ledger remains immutable; reversals/adjustments need `finance.settings` + reason; settlement payout needs approver ≠ creator when configured; idempotency keys required; finance data strictly owner-scoped; export size caps from config.

**Tests required**: ledger balance invariant property tests, refund reversal per treatment, settlement idempotency & double-pay prevention, reconciliation detects/mends gaps, outbox retry, immutability trigger tests, back-fill idempotency, UI E2E (expense approval → statement → settlement).

**Dependencies**: Phase 1 (real commission), Phase 2 (UI shell).

---

## Phase 5 – Integrations/templates UI + security & scale hardening (≈ 5–7 days)

**Features**
- Integrations admin UI (enable/disable/default/test/health, env-secret status only), notification templates UI (variables, preview, language/channel).
- Security: HttpOnly-cookie refresh token (or documented alternative) + strict CSP (TD-19); Redis-backed throttling & config cache invalidation (TD-20, TD-35); dependency upgrades zod 4 / prisma 7 plan (TD-21); webhook replay table (TD-23); encryption key versioning/rotation tool (TD-24); Swagger gating, CI pipeline (typecheck, tests, `npm audit`, SAST) (TD-25); audit hash chain + retention job (TD-26); demo-data guard (TD-27); SUPER_ADMIN MFA (TOTP) and account lockout (TD-20); optional PostgreSQL RLS as defence in depth (TD-07).

**Database changes**: `WebhookEvent`, `ApiKey` (hashed, scoped, expiring), `AuditLog.prevHash/hash`, RLS policies, `DataRetentionJob` log. Migration `security_scale`.

**Backend changes**: throttler Redis storage, cache pub/sub, retention scheduler (configurable per entity), API-key auth strategy for agents/public API, MFA endpoints.

**Frontend changes**: `pages/integrations.tsx`, `pages/templates.tsx`, MFA enrolment UI, session handling update in both apps.

**Security considerations**: this phase *is* the security phase – threat-model review, secrets never in frontend, penetration checklist.

**Tests required**: cookie/CSRF tests, MFA flow, lockout, replayed webhook ignored, API-key scope tests, RLS bypass attempts, retention job dry-run, load of throttler under 2 instances.

**Dependencies**: Phase 0; integrations UI needs Phase 2 shell; finishing items need Phase 4 (outbox).

---

## Phase 6 – Booking operations UI & reporting (≈ 6–8 days)

**Features**
- Admin booking console: create online/offline/walk-in/agent bookings with seat picker and partial payments, record balance payments, edit passengers/contact, cancel/refund with preview, QR ticket verification, boarding/no-show marking.
- Cancellation request SLA/auto-approval rules + owner notifications (TD-10); masked public verify (TD-22); unify booking view mapper (TD-34); online partial payments (TD-11).
- **Reports & dashboards:** platform earnings, owner-/bus-/route-wise performance, occupancy, expenses, refunds, outstanding settlements, owner P&L, commission, staff (driver/conductor) performance; filters (date/route/bus/owner); **CSV + Excel** exports (TD-39); scheduled report e-mails via template/integration.

**Database changes**: optional summary tables/materialised views (`DailyOwnerStats`) refreshed by job; `Booking.noShowAt`; cancellation SLA config keys. Migration `reporting_ops`.

**Backend changes**: report services with forced owner scope, xlsx writer (streaming), SLA scheduler, public verify masking config.

**Frontend changes**: `pages/bookings.tsx` additions (split into components), `pages/reports.tsx` rewrite as configurable dashboards, owner dashboard.

**Security considerations**: every report enforces `ownerFilter`; export size limits and audit of exports; no PII beyond permission; masked verification data.

**Tests required**: report isolation matrix (owner A vs B vs platform), totals reconcile with ledger, CSV injection escaping, xlsx opens/format, booking console flows E2E, partial-payment races.

**Dependencies**: Phases 2, 4 (finance numbers), 3C if categories are used in reports.

---

## Phase 7 – Multi-language & multi-currency (≈ 5–7 days)

**Features**: i18n framework for customer-web/admin-web (language switcher, locale formatting), translatable templates/ticket PDFs/policy texts, per-owner/route currency with FX rate table and rounding by currency minor units.

**Database changes**: `Locale`, translation tables or JSON columns on templates/static content; `FxRate`; ledger lines carry `currency` + `minorUnits` (TD-31). Migration `i18n_currency`.

**Backend changes**: currency-aware money helper replacing `toPaise/fromPaise`; payment gateway currency selection; Accept-Language handling.

**Frontend changes**: i18n provider, translated strings, currency selector where permitted.

**Security considerations**: avoid locale-based injection in PDFs/templates; FX changes are sensitive config (approval).

**Tests required**: rounding per currency, multi-currency ledger balance, translation fallback, PDF with non-Latin text.

**Dependencies**: Phases 0, 3C, 4.

---

## Phase 8 – Performance, scale & release readiness (≈ 4–6 days)

**Features**: load tests for search/seat-lock/payment (k6), index/EXPLAIN review, partitioning of ledger/audit/TripSeat with purge jobs (TD-32), read replica for reports, backups/restore drill, observability (structured logs, metrics, alerts), runbooks, production configuration checklist (no demo data, secrets, CORS), final documentation (admin guide, API guide, owner guide), mobile-readiness review (OpenAPI client generation).

**Database changes**: partitions, additional indexes, archival tables.

**Backend changes**: health/readiness probes, metrics endpoint, graceful shutdown, pagination caps.

**Frontend changes**: performance budget, error boundary telemetry hook.

**Security considerations**: production hardening review, secrets management, backup encryption, access reviews.

**Tests required**: load/soak tests (target: seat-lock contention 100 concurrent users per trip without double booking), migration rehearsal on production-sized data, restore test.

**Dependencies**: all previous phases.

---

## Summary table

| Phase | Theme | Size | Depends on | Unblocks |
|---|---|---|---|---|
| 0 | Hardening & de-hardcoding | S | – | everything |
| **1A** ✅ | Owners & agreements backend (done) | M | 0 | 1B, 2 |
| **1B** ✅ | Commission calculator + ledger integration (done) | M | 1A | 2, 4 |
| **2** ✅ | Super Admin dashboard: owner/agreement UI, fleet, config explorer, read-only finance (done; isolation harness deferred) | M | 1 | 3A, 3B, 4 |
| **3 (owner dashboard)** ✅ | Bus Owner dashboard, bus approval, trip change requests, counter sales, staff ceilings (done) | M | 1, 2 | 4 |
| **4 (pricing & scheduling)** ✅ | Pricing UI + versions + conflicts, schedules, reserved seats, coupon limits, price revalidation (done; booking transfer open) | L | 1, 2, 3 | – |
| 3A | ~~Pricing UI~~ (delivered in Phase 4) | S | 0, 2 | – |
| 3B | Fleet & operations UI | M | 2 | 3C |
| 3C | Network/category/region flexibility | M | 2, 3B | 6, 7 |
| 4 | Finance hardening + UI | L | 1, 2 | 5, 6, 7 |
| 5 | Integrations UI + security & scale | L | 0, 2, (4) | 8 |
| 6 | Booking ops UI & reporting | L | 2, 4 | 8 |
| 7 | i18n & multi-currency | M | 0, 3C, 4 | 8 |
| 8 | Performance & release readiness | M | all | – |

Acceptance mapping (brief §16): add city/route (existing) · register owner & add buses (P1/P2) · change commission & create custom agreement (P1/P2) · change pricing (P3A) · configure seat layouts (existing, P3C) · custom roles (existing) · settlement frequency & cancellation rules (existing config UI) · expense categories (P4) · enable/disable integrations (P5).
