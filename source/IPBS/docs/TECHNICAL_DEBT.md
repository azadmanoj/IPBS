# IPBS – Technical Debt Register

Reviewed 2026-12-22 (read-only audit); **Phases 0, 1A and 1B completed the same day (Phase 2 on 2026-12-23) – ✅ marks resolved items, 🟡 partly resolved, 📄 documented/planned.** Severity: **P0** blocks onboarding real owners / correctness, **P1** needed before public launch, **P2** scale/maintainability. Each item names the roadmap phase that resolves it ([IMPLEMENTATION_ROADMAP.md](./IMPLEMENTATION_ROADMAP.md)). Evidence and context: [PROJECT_AUDIT.md](./PROJECT_AUDIT.md), [DATABASE_ARCHITECTURE.md](./DATABASE_ARCHITECTURE.md).

## Correctness / business

| ID | P | Debt | Impact | Phase |
|---|---|---|---|---|
| TD-01 | P0 | `PlaceholderCommissionCalculator` is wired (returns 0, `agreementId: 'placeholder'`) | Owners would accrue zero commission; immutable ledger would need reversals | 1 — **✅ Fixed in Phase 1B – `AgreementCommissionCalculator` is the only provider; the placeholder is gone** |
| TD-02 | P0 | No owners/agreements API (only crypto/storage helpers); `OwnerSelect` calls a non-existent `/admin/owners` and silently shows nothing | Cannot onboard an owner or set commission via the app | 1 — **✅ Fixed in Phase 1A – owners/agreements API (UI = Phase 2)** |
| TD-03 | P0 | Hardcoded `currency: 'INR'` in `payments.service.ts` (×3) | Payment/ledger currency can disagree with config; blocks multi-currency | 0 — **✅ Fixed in Phase 0 – payments use `booking.currency`** |
| TD-04 | P0 | Ticket PDF prints a fixed refund policy text and "GST" label | Legal/customer-facing text can contradict configured slabs | 0 — **✅ Fixed in Phase 0 – ticket text from configuration/booking snapshot** |
| TD-05 | P1 | 690 demo bookings/695 payments have no ledger postings; finance screens show zero | Misleading demo; no back-fill tool for real migrations | 4 — **🟡 Phase 1B: all 690 collections / 52 refunds are marked `LEGACY` (never auto-posted); a read-only dry-run report and a per-owner controlled release exist; nothing is back-filled until agreements are approved and a release is confirmed** |
| TD-06 | P1 | Fire-and-forget in-process events for finance/notifications (errors only logged; recovery = 10-min reconciliation) | Lost postings on crash; no visibility | 4 (outbox) — **🟡 Phase 1B: failures are now recorded as recoverable `FinancialPosting` rows (code, message, back-off, manual retry); the transactional outbox is still open** |
| TD-07 | P1 | Owner isolation enforced only in application code | One missed `ownerFilter` leaks data | 2 (matrix test), 5 (RLS) |
| TD-08 | P1 | Pricing-rule writes gated by `pricing.view` decorator + config flag, no owner manage permission | Over-broad owner write access | 0 — **✅ Fixed in Phase 0 – `pricing.manage` / `pricing.owner.manage`** |
| TD-09 | P1 | `security.allow_self_approval` default `true` | Maker-checker bypass in any non-dev environment | 0 — **✅ Fixed in Phase 0 – default off, shared fail-closed check** |
| TD-10 | P1 | Customer cancellation of paid bookings has no SLA/auto-approve rule or owner notification | Ops backlog | 6 |
| TD-11 | P2 | Online partial payments unsupported (offline channel only) | Feature gap vs. brief §9 | 6 |

## Configuration / hardcoding

| ID | P | Debt | Phase |
|---|---|---|---|
| TD-12 | P1 | Auth rate limits (20/5/5/10 per min) hardcoded in `@Throttle` decorators – needs a config-aware throttler guard | 0 — **📄 Reviewed in Phase 0 – design in [AUTH_RATE_LIMITING.md](./AUTH_RATE_LIMITING.md); implementation Phase 5** |
| TD-13 | P1 | `admin-web/lib/format.ts` hardcodes `Asia/Kolkata`, INR, `en-IN`, lakh/crore; customer price-filter buckets and `₹` labels in search page | 0 — **🟡 Partly fixed in Phase 0 – currency/locale from config; IST offset in admin trip form and one customer date label remain** |
| TD-14 | P1 | Upload limits/types hardcoded in two places; `registration.document_max_mb` key exists unused | 1 — **✅ Fixed in Phase 0 – `UploadPolicyService` + `platform.upload_*` keys** |
| TD-15 | P2 | Cron cadences and export caps (`MAX_EXPORT_TRANSACTIONS`) not configurable | 4 |
| TD-16 | P2 | Seed/env business vars (`TAX_PERCENT`, `CONVENIENCE_FEE`, `SEAT_LOCK_MINUTES`, `MAX_SEATS_PER_BOOKING`) remain in `.env.example`; obsolete `JWT_*_EXPIRES_IN` | 0 — **🟡 Partly – seed-only env business vars still documented; obsolete JWT_*_EXPIRES_IN removal pending** |
| TD-17 | P1 | Fixed enums `BusType`/`SeatType` and `Trip` three-fare columns limit custom bus types/seat categories; two sources of price truth (Trip fares + pricing rules) | 3 |
| TD-18 | P2 | Ledger account names and `STAFF_PAYMENT_CATEGORIES` are code constants; no chart of accounts | 4 |

## Security

| ID | P | Debt | Phase |
|---|---|---|---|
| TD-19 | P1 | Tokens in `localStorage` (XSS exposure); no custom CSP | 5 |
| TD-20 | P1 | In-memory throttler store (single instance); no per-account lockout; no MFA for SUPER_ADMIN | 5 |
| TD-21 | P1 | `npm audit`: 5 high (`zod <4.6.6`, `effect`, `deepmerge-ts`) – require zod 4 / prisma 7 upgrades | 5 — **📄 Reviewed in Phase 0 – [DEPENDENCY_AUDIT.md](./DEPENDENCY_AUDIT.md); upgrades planned (Phase 5)** |
| TD-22 | P1 | Public `/bookings/verify` returns passenger names; no masking option | 6 |
| TD-23 | P2 | Razorpay webhook has no event-id replay table; live mode never exercised | 5 |
| TD-24 | P2 | `DATA_ENCRYPTION_KEY` dev fallback derived from JWT secret; no key rotation tool | 5 |
| TD-25 | P2 | Swagger always mounted; no CI/SAST/dependency scanning; no upload virus-scan hook | 5 |
| TD-26 | P2 | Audit log: no hash chain, no archival/retention job | 5 |
| TD-27 | P1 | Demo credentials in seed documented for local use – need a "no demo data in prod" guard | 5 |

## Database

| ID | P | Debt | Phase |
|---|---|---|---|
| TD-28 | P1 | GLOBAL `PlatformConfiguration` uniqueness not enforced by DB (NULL `scopeId`) | 0 |
| TD-29 | P1 | No DB-level protection against overlapping trips for a bus/driver/conductor, or overlapping ACTIVE agreement versions | 1 (agreements), 3 (trips) — **🟡 Agreements: overlap blocked in the service under a per-owner lock (race-tested), not by a DB exclusion constraint (embedded PG has no btree_gist). Trips/crew still open** |
| TD-30 | P2 | No CHECK constraints on money/percent ranges; cascade deletes on agreement tree | 1 — **✅ Agreement tables: CHECK constraints added (scope, rate, amounts, window). Cascade review of other tables still open** |
| TD-31 | P2 | Money `Decimal(10,2)`/2-decimal assumption; no minor-unit abstraction or FX | 5 |
| TD-32 | P2 | No partitioning/archival plan for ledger, audit, TripSeat | 5 |

## Architecture / code quality

| ID | P | Debt | Phase |
|---|---|---|---|
| TD-33 | P2 | Duplicate upload validation in `owners/document-storage.service.ts` and `fleet/fleet.service.ts` → single `StorageModule` | 1 — **🟡 Partly – validation/limits now shared via `UploadPolicyService`; storage-path handling still duplicated (fleet vs owner storage) until Phase 1** — **🟡 Owner and fleet documents both use the central `UploadPolicyService`; storage-path code is still duplicated (`DocumentStorageService` vs fleet)** |
| TD-34 | P2 | Multiple booking view mappers (`booking-view.ts`, `toDto`) | 6 |
| TD-35 | P2 | Config cache is per-process (5 s TTL) – needs pub/sub invalidation for >1 instance | 5 |
| TD-36 | P2 | Large admin pages (`trips.tsx`, `bookings.tsx`) – split into components before adding features | 2/3 |
| TD-37 | P2 | Empty dir `apps/admin-web/src/pages/finance-parts/` left by a cancelled agent; stale `README.md`/`DEVELOPMENT_PROGRESS.md`; `dist/` can be stale | 0 — **🟡 Partly – empty `finance-parts/` removed; stale README/progress refreshed; `dist/` staleness remains a note** |
| TD-38 | P2 | Test harness waits on idle connections/deadlock-retries because async listeners outlive requests – replace with an awaitable event drain helper | 4 |
| TD-39 | P2 | Excel (xlsx) export absent – CSV only | 6 |
| TD-40 | P2 | No i18n framework (customer web strings, templates, PDFs) | 7 |

## Test debt (see PROJECT_AUDIT §10)

| ID | P | Debt | Phase |
|---|---|---|---|
| TD-41 | P0 | No dedicated finance spec (balance invariants, reversal, settlement idempotency, reconciliation, immutability triggers) | 1/4 — **🟡 Phase 1B added `commission.spec.ts` and `finalization.spec.ts` (balance, reversal, append-only, idempotency, concurrency, legacy, fees); settlement-payout idempotency is still untested** |
| TD-42 | P0 | No automated owner-isolation matrix across all `/admin/**` routes | 2 |
| TD-43 | P1 | No permission matrix test; no fleet/integrations specs; no refresh-token replay test | 2 |
| TD-44 | P1 | Zero frontend tests (no component tests, no Playwright E2E) | 2 |
| TD-45 | P2 | No load/concurrency tests at scale; no migration-on-populated-data test | 8 |

## Debt introduced / discovered during Phase 0

| ID | P | Debt | Phase |
|---|---|---|---|
| TD-46 | P2 | `PricingRule` has no `updatedBy`/`proposedBy` column; on re-submission the editor is written to `createdByUserId` so maker-checker works (original creation remains in the audit log). Add a proper `proposedByUserId` when the schema is next touched | 1/2 |
| TD-47 | P2 | `Booking.currency` / `Payment.currency` keep a schema-level `@default("INR")` (code always sets it explicitly; removing the default needs a migration) | 5/7 |
| TD-48 | P2 | Single-admin deployments cannot apply sensitive changes while independent approval is on – operations need a second authorised user (documented; dev DB has `approver@ipbs.local`). Consider a documented break-glass procedure | 5 |
| TD-49 | P2 | Frontend changes of Phase 0 are verified by typecheck/build only (no frontend test infrastructure yet) | 2 |
| TD-50 | P2 | `registration.document_types` and `commission.require_owner_acceptance` catalog keys are seeded but unused until Phase 1; `trust proxy` not configured (IP-based limits behind a proxy) | 1/5 — **🟡 `registration.document_types` and `commission.require_owner_acceptance` are now used (Phase 1A); `trust proxy` still unset** |

## Debt introduced / discovered during Phase 1A

| ID | P | Debt | Phase |
|---|---|---|---|
| TD-51 | P0 | **Real commission calculator not wired.** `PlaceholderCommissionCalculator` still returns 0; `owners/commission.calculator.ts` is an unwired draft that ignores agreement scope. Ledger postings do not yet reference the resolved agreement | 1B — **✅ Fixed in Phase 1B** (resolver-driven calculator wired; ledger snapshot stores agreement id/version, inputs and result) |
| TD-52 | P1 | `trips.service` "owner has an active agreement" check is owner-wide and scope-blind (a route-only agreement lets trips on other routes be scheduled, which Phase 1B finance would then refuse). Use `AgreementResolutionService` | 1B — **📄 Still open: deliberately unchanged (trip behaviour was outside Phase 1B). Effect today: such a trip can be sold, but its collection posting becomes a recoverable `FAILED / NO_ACTIVE_AGREEMENT` exception, never a silent zero** |
| TD-53 | P1 | `agreement.activated` is not emitted (Finance would post registration fees on it); Phase 1A emits `agreement.version_approved`, which nothing consumes yet | 1B — **✅ Fixed in Phase 1B – Finance consumes `agreement.version_approved` (registration fees, keyed by agreement + label)** |
| TD-54 | P1 | Agreement **termination** and owner **reactivation / deactivation** are single-step actions by a Super Admin (reason mandatory, audited) – no maker-checker. Termination blocks financial finalisation for the owner, so a second approver is advisable for production | 5 |
| TD-55 | P1 | Bank-account **verification** and document verification are single-step; the person who added a bank account (`requestedBy`) is not compared with the verifier (the account row has no creator column) | 2 |
| TD-56 | P2 | No DB exclusion constraint for overlapping agreement versions (see TD-29) | 5 |
| TD-57 | P2 | Legacy `OwnerStatus` values `PENDING_VERIFICATION` and `TERMINATED` remain in the enum (cannot be dropped safely); code treats `TERMINATED` like `INACTIVE` | 5 |
| TD-58 | P2 | PAN / GSTIN / IFSC validation is India-specific and hardcoded in DTO regexes (owners are Indian today); needs a country-aware validator for multi-region | 7 |
| TD-59 | P2 | `OwnerStatusHistory` and `AgreementVersion` closing dates are not protected by immutability triggers (the audit log is); history is protected by application code only | 5 |
| TD-60 | P2 | No notification (e-mail/SMS/in-app) to owners or approvers on submission, approval, rejection, suspension or pending change requests – approvers must poll `GET /admin/owner-change-requests` | 2 |
| TD-61 | P2 | Uploaded files get no malware scan hook; documents are never deleted from disk when an owner is deactivated (retention policy missing) | 5 |
| TD-62 | P2 | `agreements.terminate`, `owners.approve`, `owners.kyc.view`, `owners.documents.view` are new permissions granted only to SUPER_ADMIN by default; custom finance/ops roles must be granted them explicitly through Roles & permissions | 2 |
| TD-63 | P2 | Owner users edit their profile through `/admin/owners/:id` (same routes, permission `owners.self.edit`); a dedicated `/owner/profile` facade is not provided | 2 |

## Debt introduced / discovered during Phase 1B

| ID | P | Debt | Phase |
|---|---|---|---|
| TD-64 | P1 | Commission (plus tax) is not capped by the owner's fare share, so an agreement such as 100 % of `BOOKING_TOTAL` can drive the owner payable negative. The ledger allows it (a negative balance is a receivable); no warning or approval rule exists when an agreement is authored | 5 |
| TD-65 | P2 | `REVERSE_FULL` returns *all* remaining commission on any refund, even a small partial one (the documented meaning). The proportional share uses `refund ÷ booking total` per the existing contract, so a non-refundable convenience fee is part of the denominator | 5 |
| TD-66 | P1 | Legacy release is per owner and a single step (`finance.settings`, `confirm=true`, reason, audit) – no maker-checker. Wrongly posted entries need a manual reversal + repost (`POST /admin/finance/transactions/:id/reverse`) | 5 |
| TD-67 | P2 | Profit share: expenses approved after a period was billed do not re-open it; retrying one profit-share posting re-runs the whole job; revenue attribution reads the agreement id from the transaction snapshot JSON and the `OWNER_PAYABLE` memo prefix in SQL (add typed columns before partitioning the ledger); `recordPeriodOutcome` still uses `upsert` (the collection/refund path now uses insert-if-absent) | 5 |
| TD-68 | P2 | An agreement made only of subscription / registration / profit-share components yields **no** per-booking commission by design; nothing warns the author that bookings will then earn the platform no commission | 2 |
| TD-69 | P2 | Test noise: older suites pay and immediately reset the DB, so the asynchronous finance listeners log harmless errors (deleted rows, closed engine) during the run; the new suites wait for postings. A shared "drain pending postings" hook would silence it | 4 |
| TD-70 | P2 | `FinancialPosting` has no retention/archival policy and no admin screen yet (API only) | 2 / 5 |

## Debt introduced / discovered during Phase 2

| ID | P | Debt | Phase |
|---|---|---|---|
| TD-71 | P1 | Screens without a UI (**Phase 5 added screens for settlement actions, payouts, payments, refunds, reconciliation, financial reports and receipts**; **Pricing rules and Expenses now have screens – Phases 4 and 3**, so remaining: **Integrations, Notification templates, settlement actions (generate / approve / pay), legacy release, reversals / adjustments, expense categories**. They are hidden from the sidebar (no dead links) and remain API-only | 3A / 4 / 5 |
| TD-72 | P2 | No browser E2E suite and no component tests for the new pages; Phase 2 UI was verified by typecheck, unit tests of the pure logic (navigation, breadcrumbs, agreement-form rules) and a manual browser smoke test. Extends TD-44 | 2.5 / 8 |
| TD-73 | P2 | `GET /admin/dashboard/overview` runs ~12 aggregate queries per request with no caching or summary table. Fine at demo scale; `Booking(confirmedAt)`, `Payment(paidAt)` and `Refund(processedAt)` are not indexed, so large histories need indexes / a daily rollup first | 8 |
| TD-74 | P2 | Dashboard and commission-summary SQL classify ledger lines by memo tag (`split_part(memo, ':', 1)`) and read the agreement id from the snapshot JSON (same root cause as TD-67). Add a typed `LedgerLine.tag` and `FinancialTransaction.agreementId` before partitioning the ledger | 4 / 8 |
| TD-75 | P2 | Owner payable on the dashboard is "as of now" and ignores the date and route filters (stated in its definition); there is no per-route or per-period payable view | 4 |
| TD-76 | P2 | `BUS_OWNER` users reuse the admin screens (an owner opening `/owners` is redirected to their own record). **Phase 3:** owners now get "My business", an owner-aware dashboard, bus / trip / booking / expense / staff screens (all the same console, permission-filtered). Still open: no separate owner shell and no agreement simulator for owners (TD-87) | 6 |
| TD-77 | P2 | Pending-approval chips for expenses had no screen to act on – **fixed in Phase 3** (`/expenses`, chip links to it). Owner and agreement approvals are decided on detail pages, not from the dashboard | 4 |
| TD-78 | P2 | Config overrides for a TRIP are shown by truncated id and the "Effective values" explorer takes a pasted trip id (there is no trip picker with search) | 3C |
| TD-79 | P2 | The admin bundle is split per page, but shared vendor code (react-hook-form, zod, lucide) still ships in the main 479 kB chunk; no preloading of likely next pages | 8 |
| TD-80 | P2 | Fleet "document type" for owners is a fixed enum (INSURANCE, PERMIT, …) rather than configuration-driven like owner document types | 3B |
| TD-81 | P2 | Passenger privacy is enforced by two permissions (`passengers.view`, `bookings.view_all`) and masking in the booking list/detail, seat map, manifest, ticket and payments report. The masks are fixed (first letter / last four digits); there is no per-owner masking configuration and **no field-level audit of who viewed unmasked passenger data**. Other report endpoints were reviewed for passenger fields (none found) but there is no automated guard that a new endpoint cannot leak them | 4 |
| TD-82 | P2 | System-role defaults are granted only when a role is first created or a permission is newly introduced. The dev DB's `BUS_OWNER` lacked `owners.self.edit` / `agreements.accept` (Phase 1A) until it was aligned by hand through the roles API on 2026-12-23. Existing environments need a reviewed "role drift" report/migration, otherwise new defaults never reach older roles | 4 |
| TD-83 | P2 | Refunds of counter-recorded payments are settled by hand (`settle-manual`, `bookings.manage`); the same person who cancelled can settle, there is no maker-checker, no cash-drawer reconciliation and no cap. Before this phase such refunds were silently created `FAILED` (found in the browser smoke test; one demo booking `IPSWJZ96BK` still has a `FAILED` refund because it was cancelled before the fix) | 4 |
| TD-84 | P2 | Trip cancellation approval cancels bookings one by one (each idempotent). If one fails the request stays `PENDING` and approving again continues, but a partial run is not shown to the approver. Large trips are processed sequentially in one HTTP request | 8 |
| TD-85 | P3 | Owners cannot request seat-layout changes for an approved bus (layouts are fixed at bus creation) and bus `busType` / `isAc` are locked after approval; changing them needs a platform user | 3B |
| TD-86 | P3 | Owner-scoped staff (conductors, agents) cannot be limited to specific buses or routes – permissions are owner-wide. Agents see only bookings they created (`agentUserId`), but cannot be restricted to a route | 4 |
| TD-87 | P3 | The owner "portal" is the admin console filtered by permissions (no separate branding/shell); the manifest has a browser-print layout only (no PDF/CSV export); settlement statements are the existing per-period CSV (no per-settlement PDF) | 6 |
| TD-88 | P3 | Expense and trip-change-request lists have no date or bus filters yet; expense attachments (receipts) were added in Phase 5 | 4 |
| TD-89 | P1 | **Booking reschedule (moving a confirmed booking to another trip) is not implemented.** Ledger postings (collection, commission snapshot, refund reversal) are keyed to the booking's original trip and agreement; moving the booking would mis-attribute revenue and refunds. Needs a dedicated design (reverse + repost or a transfer posting). Today: trip-level reschedule / cancel (requests, Phase 3) and cancel + rebook | 4 |
| TD-90 | P2 | Search results show "starting from" as the trip's base fare, not the rule-adjusted fare (rules depend on seat, booking date and points). The seat page and quote show the real price | 4 |
| TD-91 | P2 | Schedules generate on demand inside the configured horizon; there is no background job that extends them every day. A schedule snapshots the timezone at creation (changing `platform.timezone` later does not move it) | 4 |
| TD-92 | P2 | Coupons: one code per booking; the per-customer limit is not applied to counter / agent sales (the customer is unknown when the quote is made); no approval workflow for coupons (audited only); the redemption counter `usedCount` is a statistic, limits use live bookings | 4 |
| TD-93 | P2 | Rule conflict analysis is conservative: it compares pairs and cannot see seat-level data, so it may report a conflict between rules that never meet on one seat. It does not look at rule *combinations* of three or more | 4 |
| TD-94 | P3 | The holiday calendar's `regionCode` is stored but not used in evaluation (every active holiday counts everywhere) | 4 |
| TD-95 | P3 | Reserved seats can be sold by any staff user who can create bookings for that owner, not only the party named in `reservedFor`; there is no reservation history screen (audit log only) | 4 |
| TD-96 | P3 | Stop-sequence validation runs when trips are created, re-timed, rescheduled or generated; trips created before Phase 4 are not re-validated, and route point offsets have no database constraint | 4 |

## Debt introduced / discovered during Phase 5

| ID | P | Debt | Phase |
|---|---|---|---|
| TD-97 | P1 | **No reconciliation against the gateway's own settlement / payout reports.** Reconciliation compares IPBS records with each other and (on demand) payment-by-payment with `fetchPayment`. What the gateway actually paid out to IPBS, its fees (`Payment.gatewayFee` is an estimate from `payment.gateway_fee`), holds and chargebacks are not imported | Prod |
| TD-98 | P1 | **Owner payouts are manual.** A finance user makes the bank transfer outside IPBS and confirms it with the UTR. No payout-provider / bank-file integration, no bank-statement import to auto-match UTRs, no TDS / statutory deductions | Prod |
| TD-99 | P2 | Chargebacks / disputes and authorise-then-capture flows are not modelled (`confirm` expects a captured payment) | Prod |
| TD-100 | P2 | Automatic cancellation refunds follow the configured slabs without approval; refund *requests* are approved by the platform only (owners cannot approve their own staff's requests, and there is no approval-threshold configuration) | 6 |
| TD-101 | P2 | No alerting (e-mail / pager) for HIGH reconciliation exceptions, failed webhooks or stuck refunds – they are visible in the console / API only | Prod |
| TD-102 | P2 | Expense receipts (and other uploads) live on local disk under `STORAGE_DIR`: no object storage, encryption at rest, malware scan or retention policy | Prod |
| TD-103 | P2 | The reconciliation scan reads whole tables with fixed limits (2,000 per detector, 5,000 bookings in the ledger check) and runs daily; fine at demo scale, needs incremental scanning / supporting indexes for large volumes. Auto-clearing assumes a complete scan of the scoped owner | 8 |
| TD-104 | P2 | Only *adjustments* moved to maker-checker. `POST /admin/finance/transactions/:id/reverse` (reason mandatory, audited, refuses payouts) is still a single-actor action | 6 |
| TD-105 | P3 | The `.xlsx` export is a minimal dependency-free writer (inline text, bold header, no number / date cell formats, no formulas). Switch to a library if richer workbooks are required | 6 |
| TD-106 | P3 | Webhook endpoint has no IP allow-list or dedicated rate limit (it is `@SkipThrottle`), secret rotation needs a restart, and the replay table grows without a retention job | Prod |
| TD-107 | P3 | Settlements: the UI can only *generate* (current period) and work an existing settlement; creating one for a custom period or approving in bulk is API-only. "Payout methods" are a flat list without per-owner rules or limits | 6 |
| TD-108 | P3 | Refund requests are per booking payment, not per passenger / seat; a partial refund does not cancel or modify any passenger. Refund `calculation` for requests only records the source | 6 |

## Debt introduced / discovered during Phase 6 (audit)

| ID | P | Debt | Phase |
|---|---|---|---|
| TD-109 | P2 | No per-account lockout or progressive delay after repeated failed logins (only per-IP throttling). Needs a migration (failed-attempt counters) and configuration | Prod |
| TD-110 | P2 | Rate limiting is in-memory and per process: limits multiply across instances and reset on restart. Use a shared store before running more than one API instance | Prod |
| TD-111 | P2 | Access tokens stay valid until expiry (15 min) after logout or password change; only refresh tokens are revoked | Prod |
| TD-112 | P2 | Both SPAs keep tokens in `localStorage`; the API cannot set a CSP for them. Serve with a strict CSP (see DEPLOYMENT_GUIDE) and consider httpOnly cookies | Prod |
| TD-113 | P2 | `devResetToken` / `devOtp` are returned whenever `NODE_ENV !== 'production'` – a deployment that forgets `NODE_ENV=production` leaks them. Launch-checklist blocker; consider an explicit `EXPOSE_DEV_SECRETS` flag instead | Prod |
| TD-114 | P3 | No MFA for platform admins | Prod |
| TD-115 | P3 | Dependency audit: 5 high findings remain (zod 3, Prisma CLI chain) – see DEPENDENCY_AUDIT.md for exposure and the upgrade plan | Prod |
| TD-116 | P2 | Uploaded document files are not encrypted by the application at rest (file mode 0600, random names only); no malware scan or retention policy (extends TD-102) | Prod |
| TD-117 | P3 | 10 foreign-key columns still lack a leading index (`scripts/db-integrity-report.mjs` SCH-2 lists them) | Prod |
| TD-118 | P3 | No CHECK constraints for non-negative money or status/amount combinations; enforced in services and tests only | Prod |
| TD-119 | P3 | Optional financial foreign keys (`FinancialTransaction.paymentId`, `refundId`, …) use `ON DELETE SET NULL`; only the ledger immutability triggers stop a deleted payment from detaching history. Prefer `RESTRICT` | Prod |
| TD-120 | P2 | The project folder is not under version control and has no CI pipeline; backups are manual tarballs | Staging |
| TD-121 | P2 | Nine `@Cron` jobs run in every API instance with no leader election. Most claims are atomic/idempotent, but run a single instance until a job lock (advisory lock) is added | Prod |
| TD-122 | P3 | `admin-web/src/lib/format.ts` hardcodes `Asia/Kolkata` (`TZ`, `IST_OFFSET`); the customer site and API read the business timezone from configuration. Wrong for any non-IST deployment | 6 |
| TD-123 | P3 | API `IST_OFFSET_MIN = 330` in `common/utils` (used by `fleet.service.ts` / `fleet-alerts.service.ts` journey-date helper) and a `T06:00:00+05:30` literal in `customer-web/src/pages/search-results.tsx` | 6 |
| TD-124 | P3 | No lint configuration (ESLint/Prettier) in any workspace; only `tsc` strictness and tests guard style | 6 |
| TD-125 | P3 | Search results and the seat map show the *base* trip fare; dynamic pricing rules, tax and fees appear in the quote on the passenger step. A fare shown on the list can therefore differ from the final fare (the booking is guarded by `expectedTotal` → `PRICE_CHANGED`, never silently charged) | 6 |
| TD-126 | P3 | No automated browser (Playwright) suite in CI. `scripts/e2e-booking-journey.mjs` exercises the same HTTP endpoints as the apps (32 checks) and was run manually; UI behaviour is verified by manual smoke tests only | 6 |
| TD-127 | P3 | The payments report returns ~150 kB unpaginated on dev data (≈700 bookings); report endpoints have no hard row cap other than export limits | Prod |
| TD-128 | P3 | `scripts/e2e-booking-journey.mjs` creates a new labelled `E2E-*` owner on every run (additive, never edits existing data); there is no cleanup tool because deleting data is out of policy – use a disposable database | 6 |
| TD-129 | P3 | Finance listeners log a Prisma error when the app is torn down mid-posting in the test suite ("Engine is not yet connected" / "No record found for update"); harmless noise from tests that reset the DB while background posting runs | 6 |
| TD-130 | P2 | Terms, privacy and refund policy pages are placeholder text hardcoded in `customer-web/src/pages/misc.tsx` (including a "Demo notice"); they are not managed from the admin console and are not reviewed legal text | Launch |

Carry-overs that remain open and are launch-relevant: TD-89 (booking reschedule/transfer), TD-97…TD-108 (payments, payouts, alerting, storage).

## Suggested paydown order

1. ~~Phase 0 items~~ – done 2026-12-22 (TD-03, 04, 08, 09, 14; TD-12/21 documented; TD-13/16/37 partly). Left from Phase 0: TD-28 (needs a migration – deferred by instruction to avoid unnecessary migrations).
2. ~~TD-02/14/30 (Phase 1A) and TD-01/51/53 (Phase 1B)~~ done. Open from 1B: TD-52 (trips agreement check), TD-64 (commission vs. fare share), TD-66 (legacy release maker-checker).
3. ~~Phase 2 admin UI~~ delivered (owners, agreements, fleet, config, finance read-only, dashboard). Still open from it: TD-71 (remaining screens), TD-72 (E2E), TD-42/43 (isolation / permission matrix tests).
4. ~~Phase 3 owner dashboard~~ delivered (see PROJECT_AUDIT). Open from it: TD-81…TD-88.
5. ~~Phase 4 pricing / scheduling~~ delivered. Open from it: TD-89 (booking transfer – decide before finance hardening), TD-90…TD-96.
6. ~~Phase 5 payments / settlements / reports~~ delivered. Before any live payment: TD-97 (gateway settlement reconciliation), TD-98 (payout process), TD-101 (alerting), TD-102, TD-106; then TD-99, TD-100, TD-103…TD-108.
7. ~~Phase 6 audit~~ done: 14 defects fixed (see PHASE_6_AUDIT_REPORT). Before a *staging* launch: TD-113, TD-120, TD-121. Before real users: TD-109…TD-112, TD-97, TD-98, TD-101, TD-102/116, TD-106.
8. Remaining items as their phases arrive.
