# IPBS – Project Audit

Audit date: 2026-12-22. Scope: whole monorepo (`apps/api`, `apps/customer-web`, `apps/admin-web`, `packages/prisma`, `packages/shared-types`, scripts, docs).
Method: read the code and schema, ran typechecks, the full API test suite and a booted API against the dev database, and probed endpoints with and without credentials. **No source, schema or migration was changed for this audit** (the only artifacts touched were `apps/api/dist/` (rebuilt) and these documents; see §11 for in-flight work that predates the audit).

Companion documents: [IMPLEMENTATION_ROADMAP.md](./IMPLEMENTATION_ROADMAP.md), [DATABASE_ARCHITECTURE.md](./DATABASE_ARCHITECTURE.md), [TECHNICAL_DEBT.md](./TECHNICAL_DEBT.md), and the earlier [platform-architecture-plan.md](./platform-architecture-plan.md).

---

## Phase 0 remediation log (2026-12-22)

Phase 0 of [IMPLEMENTATION_ROADMAP.md](./IMPLEMENTATION_ROADMAP.md) was completed after this audit. Status of the findings it addresses (the rest of this document is the original audit text, annotated where a finding changed):

| Finding | Status | How |
|---|---|---|
| H1 / B2 hardcoded `'INR'` in payments | ✅ Fixed | Payment order, payment row and response use `booking.currency` |
| H2 / B5 fixed refund text in ticket PDF | ✅ Fixed | Generated from `cancellation.refund_slabs` (`RefundPolicy.describe`) |
| H3 "GST" labels | ✅ Fixed | Ticket and customer fare summary list taxes from the booking's price snapshot (`fare.taxBreakdown`); policy/home copy neutral |
| H4 `₹` in coupon message | ✅ Fixed | Formatted with configured currency + locale |
| H5 admin-web INR/en-IN formatting | 🟡 Partly | Currency/locale now from backend config (`money*` helpers, `ConfigGate`); **IST timezone offset in the trip form remains** (TD-13) |
| H6 customer-web silent `INR`/`Asia/Kolkata` fallback | ✅ Fixed | No defaults; app waits for `/platform/config` and shows an error if incomplete |
| H7 / H8 `₹` in search filter and trip form | ✅ Fixed | Currency label from config; hardcoded "Under ₹1,000" preset chips removed |
| H9 fixed auth rate limits | 📄 Documented | [AUTH_RATE_LIMITING.md](./AUTH_RATE_LIMITING.md) – configurable design for Phase 5 |
| H11 / H12 duplicated upload limits | ✅ Fixed | `UploadPolicyService`: `platform.upload_max_mb`, `platform.upload_allowed_types`, content-verified; used by vehicle documents and owner storage |
| S2 pricing writes gated by `pricing.view` | ✅ Fixed | `pricing.manage` / `pricing.owner.manage` via `@RequireAnyPermission` + service checks |
| X9 self-approval default on | ✅ Fixed | `security.allow_self_approval` seeded **off**; shared fail-closed `assertIndependentApprover` for config, pricing rules, expenses, settlements |
| S6 `npm audit` high findings | 📄 Reviewed | [DEPENDENCY_AUDIT.md](./DEPENDENCY_AUDIT.md) – no safe non-major fix; only `zod` is a production dependency; plan in Phase 5 |
| Test suite | ✅ | 272 / 272 pass (22 new Phase 0 regression tests) |

Not addressed in Phase 0 (still open, see [TECHNICAL_DEBT.md](./TECHNICAL_DEBT.md)): owners/agreements API and zero-commission placeholder (Phase 1), DB uniqueness of GLOBAL config rows (needs a migration), schema `@default("INR")` on `Booking.currency`/`Payment.currency` (never relied upon – code always passes the currency explicitly), IST-specific date entry in the admin trip form, tokens in `localStorage`, in-memory throttling.

---

## Phase 1A remediation log (2026-12-22)

Phase 1A (owner management + commercial agreement backend) was completed after Phase 0. Verified against the code, not copied from this audit: the owner status enum did **not** match the requested lifecycle (it had `PENDING_VERIFICATION`/`TERMINATED`), the agreement enum already did, there was no owners/agreements API at all, and the embedded Postgres has no `btree_gist` extension (so overlap protection is enforced in the service under a lock, not by an exclusion constraint).

| Finding | Status | How |
|---|---|---|
| Owners & agreements API missing (TD-02, S1) | ✅ Fixed | `/admin/owners/**`, `/admin/owner-change-requests/**`, `/admin/agreements/**` (41 documented paths), RBAC + owner isolation + audit, 86 new tests |
| Owner lifecycle statuses | ✅ | `DRAFT, PENDING_APPROVAL, ACTIVE, REJECTED, SUSPENDED, INACTIVE` (legacy `PENDING_VERIFICATION`/`TERMINATED` kept in the enum, deprecated; legacy rows migrated) |
| Bank / PAN / GSTIN / documents exposed? | ✅ Protected | Encrypted at rest, masked everywhere, audited reveal with `owners.bank.view` / `owners.kyc.view`, document download needs `owners.documents.view` or being the owner |
| Sensitive changes need an independent approver | ✅ | Identity fields and bank accounts of an approved owner are staged as `OwnerChangeRequest`; owner onboarding, agreement versions, change requests use `assertIndependentApprover` |
| Agreement overlap (DB-11, TD-29) | 🟡 Partly | Prevented in the service under a per-owner advisory lock (race-tested); no DB exclusion constraint (needs `btree_gist`) |
| CHECK constraints on agreement data (DB-8/TD-30 for agreements) | ✅ | scope consistency, rate 0–100, amounts ≥ 0, min ≤ max, `effectiveTo > effectiveFrom` |
| Agreement resolution | ✅ New | `AgreementResolutionService` – TRIP > BUS > ROUTE > OWNER, error on ambiguity or absence, never a default |
| Invented default commission | ✅ Removed | `commission.suggested_percentage` (10 %) and `registration.default_fee` config keys deleted |
| Zero-commission placeholder (H19, B7, TD-01) | ✅ Replaced in Phase 1B | See the Phase 1B remediation log below |
| Tests | ✅ | 358 / 358 API tests pass (16 suites) |

Not addressed in Phase 1A (see [TECHNICAL_DEBT.md](./TECHNICAL_DEBT.md)): real commission calculator and ledger integration (Phase 1B), `trips.service` agreement check still ignores scope, owner/agreement admin UI (Phase 2), termination and owner reactivation are single-step (no maker-checker), no e-mail/notification on approval, India-specific PAN/GSTIN formats.

---

## Phase 1B remediation log (2026-12-22)

Phase 1B (real commission calculator + financial finalisation) was done after Phase 1A. Verified against the code: the audit understated Finance – a double-entry ledger, idempotency keys, refund reversal posting, reconciliation, settlements and subscription billing already existed; **only the real calculator was missing**.

| Finding | Status | How |
|---|---|---|
| Zero-commission placeholder (H19, B7, TD-01, TD-51) | ✅ Fixed | `AgreementCommissionCalculator` is the only provider; no default rate, no silent zero, explicit 0 % is valid; missing → 409 `NO_ACTIVE_AGREEMENT`, ambiguous → 422, currency mismatch → 409 |
| Ledger does not reference the agreement | ✅ Fixed | Collection snapshot stores agreement id/version/scope, inputs, bases, result, tax rules, settlement terms; refunds reverse from that stored snapshot (agreement changes never rewrite history) |
| Booking / payment / financial status conflated (B4) | ✅ | New `FinancialPosting` (`PENDING/POSTED/FAILED/NOT_APPLICABLE/LEGACY`); a failure after a successful payment becomes a recoverable exception with back-off and manual retry; the payment is never touched |
| Registration fee event not consumed (TD-53) | ✅ | Finance consumes `agreement.version_approved`; fees keyed by agreement + label |
| Profit share / subscription | ✅ | Subscription in advance per period; profit share only for closed periods with all expenses decided (`PROFIT_EXPENSES_PENDING` otherwise) |
| 690 demo bookings without ledger entries (B8, TD-05) | ✅ Verified / 🟡 | Count confirmed on the dev DB (690 collections + 52 refunds, 0 transactions). All marked `LEGACY`; never auto-posted. Read-only dry-run report + per-owner confirmed release (`/admin/finance/reconciliation/legacy`, `/admin/finance/legacy/release`). No agreements were invented |
| **Incident found during 1B** | ✅ Contained | With the dev servers running, the 10-minute `reconcile` job back-posted 742 entries (690 collections + 52 refunds) using the placeholder zero commission. The ledger is append-only (DB triggers), so the dev DB was restored from the Phase 1A cold backup, the 1A/1B migrations re-applied and the LEGACY markers added; the pre-rollback data is archived in `IPBS-backups/phase1b-20261222-1745/` |
| Race on the posting record | ✅ Fixed | Concurrent first callbacks used `upsert` and could hit a unique-key error on `sourceKey`; now insert-if-absent (regression test added) |
| Finance test coverage (TD-41) | 🟡 | `commission.spec.ts` (42) and `finalization.spec.ts` (43); settlement-payout idempotency still untested |
| Tests | ✅ | 442 / 442 API tests pass (18 suites) |

Not addressed in Phase 1B (see [TECHNICAL_DEBT.md](./TECHNICAL_DEBT.md)): `trips.service` agreement check still ignores scope (TD-52), commission may exceed the owner's fare share (TD-64), single-step legacy release (TD-66), profit-share late expenses (TD-67), admin UI (Phase 2).

---

## Phase 2 remediation log (2026-12-23)

Phase 2 built the Super Admin dashboard on the existing React / Tailwind admin app. Verified against the code first: the admin app already had configuration, roles, users, audit, buses, layouts, routes, staff, trips and bookings screens; navigation listed seven screens that did not exist (owners, pricing, finance, expenses, fleet, integrations, templates) – dead links for every user.

| Finding | Status | How |
|---|---|---|
| No UI for owners and agreements (TD-02 UI part, "bus owner create from where?") | ✅ Fixed | Owner list / register / detail and agreement list / builder / detail screens; independent approval enforced by the API and surfaced in the UI |
| Dead navigation links | ✅ Fixed | Sidebar shows an item only if its screen exists **and** the user holds a permission for it (unit-tested) |
| Dashboard mixed operational figures with money | ✅ Fixed | New overview API: booked sales (operational) kept apart from ledger-posted collections / commission / refunds; legacy, failed and pending payments reported as "not in the ledger" and never counted as revenue; every metric returns its definition and date basis |
| Finance had no screens (TD-05 visibility) | ✅ Read-only | Balances, ledger with transaction detail and commission snapshot, commission by agreement, refunds, settlements, postings (retry), legacy dry run. No edit path to finalised entries (also asserted by a test: no PATCH / DELETE route, DB trigger rejects updates) |
| Sensitive owner data in the UI | ✅ | PAN / GSTIN / bank numbers masked; reveal needs the specific permission, is audited and (bank) hides again after 20 s; document download uses authenticated fetch; the server refuses each of these without the permission (tests) |
| Configuration screens lacked inheritance visibility and used `window.prompt` | ✅ Fixed | Effective-values explorer, scope names, effective dates, approval badges, feature-flag view, reason dialog |
| Indore ↔ Pune hardcoded? | ✅ No | Routes are city pairs; each direction is its own route; "Create return route" added |
| Integration secrets exposed? | ✅ No | Config definitions and the public config contain no credential-like keys or values (test); integrations have no UI yet |
| Tests | ✅ | 463 / 463 API tests (20 suites), 17 admin-web unit tests |

Not addressed in Phase 2 (see [TECHNICAL_DEBT.md](./TECHNICAL_DEBT.md) TD-71…TD-80): pricing / expense / integration / template / settlement-action screens, E2E tests, dashboard query cost at scale, dedicated owner portal.

---

## Phase 3 remediation log (2026-12-23)

Phase 3 built the Bus Owner dashboard. Verified against the code first, then tested against the dev database with a real owner login.

| Finding | Status | How |
|---|---|---|
| Owners could create a bus and run trips on it immediately | ✅ Fixed | `Bus.approvalStatus`; owner-created buses are `PENDING_APPROVAL`; trip creation, trip reactivation and public search require an approved, active bus; approve / reject need `buses.approve` and an independent approver |
| Bus documents had no review state | ✅ Fixed | `BusDocument.status`; owner upload / edit → `PENDING`; platform verifies or rejects (reason) |
| Owners could deactivate or move trips with bookings | ✅ Controlled | Existing guard kept; owners now raise a **change request** (cancel / reschedule). Approval cancels and fully refunds every active booking through the central booking service, or reschedules after bus and crew clash checks. Requester cannot approve |
| Passenger data visible to any staff with `bookings.view` | ✅ Fixed | `passengers.view` unmasks names / phones / email; without it lists, detail, seat map, payments report show masked values, passenger-name search, manifest and ticket download are refused. `bookings.view_all` decides whether a user sees all bookings or only those they created (agents) |
| Owner staff could be given any assignable role regardless of what the owner holds | ✅ Fixed | Permission ceiling on create / update; no self role change; cannot manage a more powerful account; `GET /admin/staff-roles` lists only what the caller may grant |
| Dashboard could not be narrowed to a bus | ✅ Added | `busId` filter on `GET /admin/dashboard/overview` (owner scope still forced from the token) |
| Counter-paid refunds were created `FAILED` with no ledger reversal (found in the browser test) | ✅ Fixed | Refund stays `PENDING`; `POST /admin/refunds/:id/settle-manual` records the hand-back, audits it and posts the reversal. See TD-83 for what is still manual |
| Dev DB `BUS_OWNER` lacked `owners.self.edit` / `agreements.accept` | ⚠️ Aligned by hand | Granted through the roles API with a reason; systemic cause tracked as TD-82 |
| Cross-owner access | ✅ Tested | 16 isolation tests: bookings, manifests, tickets, seat data, buses, documents, change requests, owner profile / bank, agreements and documents, ledger, statements, balances, settlements, expenses, reports, users; a forged `ownerId` on bus / user creation; staff escalation attempts |
| Tests | ✅ | API: 22 suites / 495 tests (32 new); admin-web: 20 unit tests |

Not addressed in Phase 3 (see [TECHNICAL_DEBT.md](./TECHNICAL_DEBT.md) TD-81…TD-88): field-level audit of passenger views, role-drift reporting, maker-checker for manual refunds, per-bus staff scoping, a separate owner shell and PDF manifest / statements, E2E tests.

---

## Phase 4 remediation log (2026-12-23)

Phase 4 completed the pricing → scheduling → booking chain. Verified against the code first: the pricing engine, preview, price snapshots, transactional seat locking, booking / payment / ledger finalisation and agreement snapshots already existed and were **reused, not duplicated**.

| Finding | Status | How |
|---|---|---|
| Editing an approved pricing rule overwrote it and took it out of force until re-approved | ✅ Fixed | Versioning: edit → version n+1 (PENDING); the live version stays until approval, then is superseded and kept (tested, incl. future-dated versions) |
| Rule precedence depended on creation order at equal priority; no conflict handling | ✅ Fixed | One explicit order (priority → scope specificity → age) used by evaluation, simulation and analysis; order-ambiguous pairs are reported and **block approval** (409 `PRICING_RULE_CONFLICT`); warnings for duplicates / shadowed rules |
| No pricing UI; approvers could not see a fare before approving | ✅ Fixed | `/pricing`: builder, detail with conflicts and versions, simulator showing the full breakdown with and without the draft rule |
| Quote ignored boarding / dropping point although rules can depend on them → price shown ≠ price booked | ✅ Fixed | Quote accepts the points; checkout re-quotes when they change |
| A stale displayed price could be charged silently | ✅ Fixed | `expectedTotal` → 409 `PRICE_CHANGED` with the new fare; the customer must re-confirm |
| Coupon usage limit could be exceeded by concurrent bookings (checked at quote, counted at payment); no per-customer limit, route scope or admin API | ✅ Fixed | Coupon row lock + live-redemption recount inside the booking transaction (race test: exactly one winner); `perUserLimit`, `routeId`; `admin/coupons` with owner isolation and audit |
| No recurring trips, duplication or platform cancellation | ✅ Added | Schedules (once / daily / weekly / custom) with dry run, per-date outcomes, horizon and per-run limits from configuration, timezone-correct wall-clock times, overnight trips; duplication; `trips.approve` cancellation with full refunds |
| Stop sequence not validated | ✅ Added | Boarding after departure, dropping before arrival, last boarding ≤ first dropping, checked on create / re-time / reschedule / generate |
| No reserved seats | ✅ Added | `RESERVED`: hidden online, sellable by staff, expires by itself, swept by the existing job |
| Customer checkout showed no refund terms | ✅ Added | Slabs from configuration, links to the policies, consent checkbox |
| Counter-paid refund path, duplicate callbacks, duplicate postings | ✅ Re-verified | Journey test: replayed gateway callbacks → one ledger collection; refund posted once |
| Booking reschedule (move a booking to another trip) | ❌ **Not implemented** | TD-89 |
| Tests | ✅ | API 25 suites / 537 tests; admin-web 24 unit tests; browser smoke test (see DEVELOPMENT_PROGRESS) |

## Phase 5 remediation log (2026-12-23)

Phase 5 completed the money chain: payment → refund → ledger → settlement → payout → report → reconciliation. Verified against the code first: settlement creation / approval, `PaymentsService`, the Razorpay and mock gateways, `ReconciliationService`, the ledger and the report endpoints. Details: [PAYMENTS_AND_SETTLEMENTS.md](PAYMENTS_AND_SETTLEMENTS.md).

| Finding (verified in code) | Status | How |
|---|---|---|
| The webhook was hard-wired to Razorpay, had no event de-duplication and no refund events | ✅ Fixed | Generic `POST /payments/webhook/:provider`, signature over the raw body, `PaymentWebhookEvent` unique `(provider, eventId)`, amount check, refund events; replays and concurrent redeliveries are no-ops |
| A payment captured after the customer's browser gave up stayed `CREATED` forever (no polling) | ✅ Fixed | Sweep + admin re-check through `fetchOrderPayments`; seats lost → full refund; older unresolved payments become reconciliation exceptions |
| One refund per payment, no cap across refunds, no approval workflow, gateway refunds assumed instantly processed | ✅ Fixed | `RefundsService` (cap under a row lock, idempotency keys, async gateway refunds, retry); refund requests with an independent approver |
| `markPaid` accepted a free-text "payment reference" – a settlement could be marked paid with no payment record; no failed / reversed payout handling; no statements | ✅ Fixed | `SettlementPayout` (INITIATED → CONFIRMED with unique bank reference, ledger payout in the same transaction), fail / reverse paths, statements; `/pay` removed |
| Reconciliation only checked ledger-internal consistency; no payment-vs-gateway, duplicate or settlement checks; adjustments were single-actor | ✅ Fixed | 24 exception kinds, daily scan, auto-clear, repair, waiver; maker-checker adjustment requests; direct adjustments off by default |
| Reports: no commission / payables / P&L / refund / settlement reports, no Excel, CSV allowed formula injection | ✅ Fixed | Nine financial reports with filters; CSV / Excel with the same access rules; formula injection neutralised |
| Expenses had no receipts (TD-88) | ✅ Fixed | Receipts through the central upload policy |
| Live gateway keys could be used as soon as env vars were present | ✅ Fixed | Live keys refused unless `PAYMENTS_LIVE_ENABLED=true`; sandbox / mock unaffected |
| Profit-share used expenses only when the agreement says so | ✅ Re-verified | `ProfitShareBilling` (approved expenses of profit-share components only); the P&L report is the owner's own view and does not change either |
| Customer cancellation after a goodwill refund | ✅ Handled | Automatic refund is clamped to what is left, never above what was paid |
| Gateway-side settlement reconciliation, owner payout automation, chargebacks, alerting | ❌ **Not implemented** | TD-97…TD-102 |
| Tests | ✅ | API **28 suites / 595 tests** (+58); admin-web 31 unit tests; browser smoke test (see DEVELOPMENT_PROGRESS) |

## 1. Executive summary

| Area | Status |
|---|---|
| Customer booking website (search → seats → pay → ticket) | Complete, config-driven, tested |
| Backend platform foundation (config engine, RBAC, audit, owner scoping) | Complete, tested |
| Backend domains: pricing, finance ledger, settlements, expenses, integrations, templates, fleet, offline bookings | Implemented and tested at API level |
| **Owners & agreements API** | **Backend done in Phase 1A** (owner lifecycle, KYC documents, bank accounts, agreements with versions, approvals, conflict detection, resolution service). Admin UI delivered in Phase 2. Commission calculation was the zero-commission placeholder until **Phase 1B, which replaced it with the agreement-driven calculator and finalisation tracking** |
| Admin UI for the new domains | **Owners, agreements, fleet alerts, finance (read-only), dashboard and configuration explorer done in Phase 2.** Pricing, expenses, integrations, templates and settlement actions still missing (TD-71) |
| Owner-portal reporting (P&L, commission, staff performance) / Excel export | Partial / missing |
| Multi-language, multi-currency end-to-end, public/agent API keys, retention jobs | Missing |

Health: all three apps typecheck clean; **250/250 API tests pass**; the API builds and boots; core endpoints return 401 unauthenticated and 200 for the Super Admin.

The single biggest functional gap is that **a new bus owner cannot be registered or given an agreement through the application** – acceptance criteria 16 ("register a new bus owner", "change an owner's commission", "create a custom commercial agreement") cannot be met yet. (Historical, 1A:) until the agreement calculator was wired, every owner (including future ones) accrues **0 commission**.

---

## 2. Does the project run?

| Check | Result |
|---|---|
| `tsc --noEmit` for api, admin-web, customer-web | Pass (0 errors) |
| `npm test -w @ipbs/api` (12 suites, jest, real Postgres `ipbs_test`) | **250 / 250 pass** at audit time (now 13 suites / 272 after Phase 0) |
| Prisma `migrate status` (dev DB `ipbs`) | Up to date (3 migrations) |
| `nest build` + `node dist/main.js` on a temp port | Boots; `/health` ok; `/platform/config` ok; admin login returns role/scope/permissions |
| Unauthenticated `GET /admin/{finance/balances,pricing-rules,integrations,fleet/alerts,notification-templates,config/definitions,dashboard}` | 401 for all |
| Same with Super Admin token | 200 for all |
| `GET /admin/owners` | **404 – route does not exist** (admin-web `OwnerSelect` silently falls back to an empty list) |
| Dev servers (3000 / 5173 / 5174) | Currently stopped (stopped at user's request); Postgres is running on 5432 |
| Frontend tests | None exist |

Dev DB state: 1 owner (platform), 5 buses, 222 trips, 690 bookings, 695 payments, **0 financial transactions, 0 ledger rows**, 0 pricing rules, 1 agreement. The demo bookings were seeded before the finance engine existed and were never back-posted, so finance screens/reports show empty for the demo data.

Test-quality note: when the suite truncates tables, fire-and-forget finance listeners from the previous test can still be running, producing noisy `FinanceListeners … foreign key` log lines (harmless, handled in the harness by waiting for idle connections + deadlock retry).

---

## 3. Requirement coverage matrix

Legend: ✅ implemented & tested · 🟡 partial · ❌ missing. "UI" = admin/customer web screen.

| # | Requirement | Backend | UI | Notes |
|---|---|---|---|---|
| 1 | Multiple owners / buses / routes / cities / bus types / layouts / boarding & drop points / trips / staff | ✅ | 🟡 | Owner entity exists in schema; no owner CRUD API/UI. Layouts, routes, buses, trips, staff UI exist (owner-aware). Operating regions/states: only free-text `City.state`; no Region model |
| 1 | Multi-currency / multi-language readiness | 🟡 | 🟡 | `financial.currency` is configurable, but `'INR'` is hardcoded in payment orders and frontend formatting. No i18n at all |
| 1 | Same APIs for web + future mobile | ✅ | – | Versioned REST `/api/v1`, bearer JWT, Swagger |
| 2 | Configuration engine (scopes, precedence, inherit/lock, effective dates, versions, active flag, approvals) | ✅ | ✅ | Tests cover precedence, inherit, lock, dates, approval, history. UI: Configuration page |
| 2 | 18 config categories | ✅ | ✅ | ~63 keys in `config-catalog.ts` |
| 2 | Route-/bus-/trip-specific overrides in UI | ✅ | 🟡 | UI scope picker exists; no deep links from route/bus/trip screens |
| 3 | Commercial agreements (types, components, versions, approvals, historical) | ✅ | ❌ | Phase 1A: full API – scoped (owner/route/bus/trip), versioned, approved by an independent Super Admin, conflict-checked, documents, termination/expiry, `AgreementResolutionService`. Calculator integration = Phase 1B |
| 3 | Registration fee / subscription posting | ✅ | ❌ | `SubscriptionBilling`, `postRegistrationFees` exist; nothing emits `agreement.activated` yet |
| 4 | Dynamic pricing engine (16 condition fields, 6 actions, priority, stack/exclusive, approvals, preview, holidays) | ✅ | ❌ | Backend tested (57 tests incl. pricing). Boarding/drop surcharges via `BOARDING_POINT_ID`/`DROPPING_POINT_ID` + amount actions. Coupons existing. Price snapshot stored per booking |
| 4 | Trip base fare model | 🟡 | ✅ | Base fares are 3 fixed columns on `Trip` (`seater`, `sleeperSingle`, `sleeperDouble`) tied to the `SeatType` enum – limits arbitrary seat categories (see Technical Debt) |
| 5 | Fleet: bus type, layouts, seat categories, amenities, documents, insurance/permit alerts, maintenance, assignments, conflict prevention | ✅ | 🟡 | Documents, maintenance, alerts, assignments in API; admin UI only has buses/layouts/staff/trips. Conflicts for bus/crew/turnaround enforced in `trips.service` |
| 6 | Financial engine: immutable double-entry ledger, snapshots, reversals, adjustments, expenses & custom categories, settlements, statements, reconciliation, exports, audit | ✅ | ❌ | DB triggers forbid UPDATE/DELETE on ledger tables. Idempotent by key. No UI. CSV only |
| 6 | Accounting-software export | ✅ | ❌ | `/admin/integrations/accounting/export` |
| 7 | Owner onboarding/lifecycle (individual/business, contacts, bank accounts, documents, verification, agreement acceptance, suspend/reactivate, statements, performance) | 🟡 | ❌ | Phase 1A: lifecycle, contacts, bank accounts, KYC documents, verification, approval history, activity, suspension, change requests done. Owner statements/performance reports remain (finance/reporting phases) |
| 7 | Owner isolation | ✅ | ✅ | See §6 |
| 8 | Configurable RBAC (6 system roles, custom roles, granular permissions, backend enforcement) | ✅ | ✅ | 54 permissions; permissions re-loaded every request; role/permission changes audited |
| 9 | Booking engine: online, admin, offline, walk-in, agent, partial payments, multiple methods, modification, cancellation, refunds, coupons, passengers, ticket (PDF+QR), QR verify, history | ✅ | 🟡 | Customer UI complete. Admin "new booking", payments panel, verify dialog, manifest: API only |
| 9 | Transaction-safe locking, configurable lock duration | ✅ | ✅ | §7 |
| 10 | Integration adapters (payment, SMS, WhatsApp, email, maps, GPS, accounting, invoice, analytics), env secrets, mocks | ✅ | ❌ | Registry + mock adapters + Razorpay; admin API to enable/disable/default/test. No UI. Secrets only in env |
| 10 | Notification templates | ✅ | ❌ | 21 seeded; CRUD/preview API; no UI |
| 11 | Reporting: super-admin & owner dashboards, filters, CSV/Excel | 🟡 | 🟡 | Owner-forced reports exist (daily/monthly revenue, route-wise, bus occupancy, payments, dashboard) + finance balances/statements. **Missing:** platform earnings, owner-/bus-wise performance, P&L, commission, staff performance, expense reports; **Excel export absent** (CSV only) |
| 12 | Audit logs, config history, agreement versioning, role audit | ✅ | ✅ | Append-only `AuditLog` (DB trigger) with who/what/when/why |
| 12 | Secure auth, refresh tokens, validation, rate limiting, transactions, idempotency, secure document access | ✅ | – | §8. Data-retention jobs ❌ (only a config key) |
| 13 | Required database models | ✅ | – | All present or mapped to an existing equivalent (see DATABASE_ARCHITECTURE.md) |
| 14 | Scalability groundwork | 🟡 | – | Modular monolith, indexes, events. Missing: regions, partitioning plan, read replicas, queue for event handlers, Redis-backed throttling |
| 15 | Per-feature docs, `DEVELOPMENT_PROGRESS.md`, tests | 🟡 | – | `README`/`DEVELOPMENT_PROGRESS.md` are stale (describe Phase 2); `.env.example` has obsolete keys |

---

## 4. Hardcoded business rules and values still present

The configuration engine now holds fares policy, tax, fees, seat locks, limits, refund slabs, timezone, currency and settlement rules. A scan of the code for remaining literals found:

| # | Location | Hardcoded value | Severity | Action |
|---|---|---|---|---|
| H1 ✅ | `api/src/payments/payments.service.ts` (3 places: order creation, payment row, response) | `currency: 'INR'` | **High** – breaks multi-currency; payment currency can disagree with `financial.currency` | Read from booking/`financial.currency` |
| H2 ✅ | `api/src/bookings/ticket.service.ts:113` | Printed cancellation policy "90% … 24h+, 50% for 12–24h, none within 12h" | **High** – PDF can contradict configured refund slabs | Render from `cancellation.refund_slabs` |
| H3 ✅ | `ticket.service.ts:95`, `customer-web/components/booking/fare.tsx`, `home.tsx`, `misc.tsx` | Labels "Taxes (GST)", "GST and a small convenience fee" | Medium | Label from tax rules (`tax.rules[].name`) / public config |
| H4 ✅ | `pricing.service.ts:72` | `₹` in coupon error message | Low | Format with configured currency |
| H5 🟡 | `admin-web/lib/format.ts` | `Asia/Kolkata`, `INR`, `en-IN`, lakh/crore abbreviations, `₹` | Medium | Use public config (as customer-web does) |
| H6 ✅ | `customer-web/lib/runtime-config.tsx` | Fallback defaults `INR`, `Asia/Kolkata` (used when config unreachable) | Low (intentional offline fallback) – document |
| H7 ✅ | `customer-web/pages/search-results.tsx:125-132` | Price filter buckets "Under ₹1,000 / ₹1,000+" and `₹` | Medium | Derive from config / returned fare range |
| H8 ✅ | `admin-web/pages/trips.tsx:128` | `₹` label | Low | Currency helper |
| H9 📄 | `api/src/auth/auth.controller.ts` | Rate limits 20/5/5/10 per 60 s hardcoded in decorators | Medium | Move to `security.*` config (decorators cannot read the engine → custom throttler guard) |
| H10 | `config/env.ts`, `app.module.ts` | `THROTTLE_LIMIT/TTL` from env | Low | Acceptable infra setting; document |
| H11 ✅ | `owners/document-storage.service.ts` | `MAX_DOCUMENT_BYTES = 5 MB`, allowed types PDF/JPG/PNG | Medium | Honour `registration.document_max_mb` (key added, unused – §11); types by config |
| H12 ✅ | `fleet/fleet.service.ts` (+controller) | Same 5 MB / type rules duplicated | Medium | Share one storage service (duplicate, §9) |
| H13 | `integrations/integration-endpoints.service.ts` | `MAX_EXPORT_TRANSACTIONS = 5000` | Low | Config key |
| H14 | `integrations-admin.service.ts` | `MAX_SETTINGS_BYTES = 8 KB` | Low | Keep (safety limit) |
| H15 | `finance/finance.scheduler.ts`, others | Cron cadences (every 10 min, etc.) | Low | Config-driven job intervals |
| H16 | `finance/finance.types.ts` | Ledger account names/tags and `STAFF_PAYMENT_CATEGORIES` list of expense category codes | Medium | Mapping of categories → driver/conductor payment should be a category flag, not code constants |
| H17 | `packages/prisma/prisma/schema.prisma` enums | `BusType`, `SeatType`, `Deck`, `BookingSource`, `PaymentMethod`, `BookingStatus`, `Trip.seaterFare/sleeperSingleFare/sleeperDoubleFare` | Medium (structural) | See DATABASE_ARCHITECTURE.md §6 – fixed vocabularies limit "custom bus types / seat categories" |
| H18 | Seed / `.env` | `TAX_PERCENT`, `CONVENIENCE_FEE`, `SEAT_LOCK_MINUTES`, `MAX_SEATS_PER_BOOKING`, seed passwords | Low | Seed-only by design; runtime ignores env. Remove from `.env.example` once the setup wizard exists |
| H19 | `owners/owners.module.ts` | Zero-commission placeholder returning `agreementId: 'placeholder'` | **High** | Replace by agreement-driven calculator — ✅ done in Phase 1B |
| H20 | `platform.bootstrap.ts` | Initial seeded defaults (these are *defaults* stored in DB, editable) | Info | Fine |

Commission rates: **none are hardcoded in code** (good). There are also none in the DB for real owners – the only agreement is the platform fleet's 0 % agreement. The suggested default (`commission.suggested_percentage` = 10 %) is a UI pre-fill only and is never applied automatically.

---

## 5. Multi-owner architecture review (summary)

Details in [DATABASE_ARCHITECTURE.md](./DATABASE_ARCHITECTURE.md).

- `ownerId` is `NOT NULL` with FK on `Bus`, `Driver`, `Conductor`, `Trip`, `Booking`, `SeatLayout` and indexed; nullable (platform-wide) on `Coupon`, `PricingRule`, `ExpenseCategory`, `NotificationTemplate`, `FinancialTransaction`.
- Existing data was backfilled to the platform owner `IPBS-PLATFORM` (migration `platform_foundation`).
- No model duplicates; requested models map to existing ones (`SeatLayout`=BusLayout, `BoardingPoint`/`DroppingPoint`=RoutePoint, `Role`=CustomRole, `PlatformConfiguration`(OWNER scope)=OwnerConfiguration).
- Gaps: operating **regions** model; owner-specific **routes** (a `Route` is global – owners operate trips on shared routes, which is intended, but owner-proposed routes have no approval flow); agent/travel-agent entity; owner-level `currency`.

---

## 6. Authentication, authorization and owner isolation

**Verified good**
- JWT access + rotating refresh tokens (hashed with SHA-256, replay of a rotated token revokes all sessions); TTLs come from config.
- JWT carries only `sub/email/role`; **permissions, role, owner and active-state are reloaded from the DB on every request** (`loadPrincipal`), so revocation and permission changes are immediate. Suspended/terminated owners' staff are rejected (401 `OWNER_SUSPENDED`).
- Global guards: Throttler → JWT (default-deny; 12 `@Public()` routes, all read-only/safe) → Permissions.
- Owner isolation via `ownerFilter()` (forces the actor's owner; 403 `OWNER_ISOLATION` on a foreign id) and `assertOwnerAccess()`; used in 23 files covering bookings, trips, buses, reports, finance, expenses, pricing, fleet, offline bookings, config writes. Platform-test coverage includes cross-owner read/cancel/report attempts.
- Config writes by owner users are limited to their own owner/bus/trip, to `ownerEditable` keys, and never GLOBAL (a test-found bug fixed during this session).
- Self-approval of sensitive changes controlled by `security.allow_self_approval`.
- Password policy (8–64 chars, letter+digit), bcrypt rounds from env, OTP/reset tokens hashed, dev-only `devOtp`/`devResetToken` suppressed when `NODE_ENV=production`.

**Findings**

| ID | Severity | Finding |
|---|---|---|
| S1 ✅ | **High** → fixed | Owners/agreements API now exists with `owners.*` / `agreements.*` permissions, owner isolation on every route, masked bank/PAN/GSTIN, audited reveal, authenticated document streaming (Phase 1A) |
| S2 ✅ | Medium | Pricing-rule write endpoints are annotated `@RequirePermissions('pricing.view')`; real enforcement is in `assertCanWrite()` (platform users need `pricing.manage`; **owner users need no write permission at all, only the `pricing.owners_can_manage_rules` config flag**). Among system roles only `BUS_OWNER` holds `pricing.view`, but any custom owner-scoped role given just `pricing.view` can create/change/delete rules once the flag is on. Add an owner-level manage permission to the decorator and the owner path. |
| S3 | Medium | Access/refresh tokens are stored in `localStorage` in both web apps (XSS-exposed). Mitigation: strict CSP via helmet config, short access TTL (15 min, configurable), or move refresh token to an HttpOnly cookie before public launch. |
| S4 | Medium | Rate limiting uses the in-memory throttler store – not shared across instances and resets on restart. Needs Redis storage before horizontal scaling. Auth limits hardcoded (H9). |
| S5 | Medium | `GET /bookings/verify?pnr&sig` is public and returns passenger names + seat numbers for any valid signature. Signature is HMAC-based (acceptable) but there is no per-IP throttle override and no owner-configurable field masking. Mask names (first name + initial) by config. |
| S6 📄 | Low | `npm audit --omit=dev`: 5 high advisories – `zod <4.6.6` (memory exhaustion on huge arrays; used for config validation), `effect`, `deepmerge-ts` (transitive via Prisma tooling). Fixes require major bumps (zod 4, prisma 7) → plan an upgrade task; limit request body size meanwhile. |
| S7 | Low | Razorpay webhook endpoint is `@SkipThrottle()`; it verifies the HMAC on the raw body and checks provider enabled – OK, but add replay protection (event id table) before enabling in production. |
| S8 | Low | `DATA_ENCRYPTION_KEY` falls back to a key derived from `JWT_ACCESS_SECRET` outside production. Rotating the JWT secret would make encrypted bank data unreadable. Production already requires an explicit key; add key-versioning (`v1:` prefix exists) and a rotation tool. |
| S9 | Low | No account lockout / failed-login counter beyond throttling; no MFA for SUPER_ADMIN. |
| S10 | Info | Seed/demo credentials exist (`admin@ipbs.local`, `Customer@12345` …) – local development only; must be removed/forced-rotated for any non-local deployment (document in release checklist). |

---

## 7. Booking, seat locking, payment and refund logic

**Seat locking / double-booking** – verified in code and tests
- Seat claim is an atomic conditional `updateMany` (`status = AVAILABLE` or expired lock) inside a DB transaction; only one concurrent claimer gets `count = n`. Concurrency test: 8 simultaneous locks → exactly 1 winner. Offline sale vs live online hold is tested both ways.
- Booking creation is idempotent (`@@unique([userId, idempotencyKey])`); stale holds are released in the same transaction; a sweeper cron releases expired holds.
- Payment confirmation locks the booking row (`SELECT … FOR UPDATE`) and re-claims seats; verify, webhook and retries converge on a single `CONFIRMED` booking (duplicate/late payments are recorded and flagged for refund rather than double-confirming).
- Lock duration, max seats, sales cut-off, advance window all come from the config engine per trip/bus/route/owner.
- Finding **B1 (Medium):** lock/limit values are read per request from a 5 s cache; a config change can be applied up to 5 s late and the config cache is per-process (will need pub/sub invalidation with >1 instance).

**Payments**
- Mock gateway for local, Razorpay adapter (signature + webhook) behind the integrations registry. Fare is computed on the backend only; the snapshot (`BookingPriceSnapshot`) records fare breakdown and applied rules.
- Finding **B2 (High):** hardcoded `'INR'` currency on payments (H1). ✅ Fixed in Phase 0.
- Finding **B3 (Medium):** Razorpay live mode and the webhook have not been exercised against the real gateway (only mocked in tests). Partial-payment flows are offline-channel only; online partial payments are not supported (config key present, no flow).
- Finding **B4 (Medium):** finance posting is fire-and-forget via in-process events; failures are only logged and rely on the 10-minute reconciliation job. There is no outbox/retry queue and no alert; an API crash between payment commit and event emit loses the event until reconciliation catches it.

**Cancellation & refunds**
- Refund slabs, convenience-fee refundability, cancellation cut-offs, who may cancel and approval needs are all configuration; refund amount calculation has snapshot `calculation` JSON; idempotent refund processing; admin cancel supports an override percentage with audit.
- Finding **B5 (High):** ticket PDF prints a static refund policy (H2). ✅ Fixed in Phase 0.
- Finding **B6 (Medium):** customer cancellation of a paid booking creates `CANCELLATION_REQUESTED` and needs admin action; there is no SLA/auto-approval configuration or notification to the owner.

**Ledger integration**
- Finding **B7 (High) – ✅ fixed in Phase 1B:** with the placeholder calculator every posted collection records zero commission and `agreementId: 'placeholder'`; once real owners are onboarded their payables would be overstated. The ledger is immutable, so wrong early postings would need reversal entries – wire the real calculator *before* onboarding any owner.
- Finding **B8 (Medium) – 🟡 Phase 1B:** 690 demo bookings have no ledger postings (verified 690 + 52 refunds). Marked LEGACY; dry-run report and a controlled per-owner release exist; nothing is back-filled automatically.

---

## 8. Security review (other)

| ID | Sev | Finding |
|---|---|---|
| X1 | Low | CORS limited to configured origins; helmet enabled with defaults (no custom CSP). |
| X2 | Good | Uploads (fleet) validate MIME + magic bytes + size, random names, mode 0600, `storage/` git-ignored, served only via authenticated, owner-checked streaming with `nosniff` and `no-store`. Owner-document storage service exists with the same controls but is not yet exposed. |
| X3 | Good | Bank account numbers encrypted AES-256-GCM, last-4 stored separately. |
| X4 | Good | Ledger/audit tables immutable via DB triggers; ledger entries balanced and idempotency-keyed. |
| X5 | Medium | `AuditLog` has no tamper-evidence beyond triggers (no hash chain) and no retention/archival job (config key only). |
| X6 | Medium | No request body size policy per route besides Nest defaults; no virus scan hook for uploads. |
| X7 | Low | Swagger UI is mounted unconditionally at `/api/docs` (`app.setup.ts`); gate it by environment/config for production. |
| X8 | Low | No dependency/SAST checks in CI (no CI configured). |
| X9 ✅ | Medium | Sensitive config keys are fully editable by anyone with `config.edit` when `security.allow_self_approval=true` (default **true** for dev). The seeded default must be `false` in any non-dev environment. |

---

## 9. Architectural problems and duplicates

1. **Duplicate upload/storage logic:** `owners/document-storage.service.ts` and `fleet/fleet.service.ts` (MIME/size/magic-byte detection) implement the same thing separately. Consolidate into one `StorageModule`.
2. **Two ways to express owner scope in the web apps:** `useOwnerScope()` and ad-hoc `user.ownerId` checks.
3. **Duplicate commission calculators:** ✅ resolved in Phase 1B – the placeholder was removed; `AgreementCommissionCalculator` is the only provider.
4. **`BookingsModule` vs `OfflineBookingsModule` vs `AdminModule`** each load bookings with slightly different includes/views (`booking-view.ts` vs `bookings.service` `toDto`) – risk of divergent booking representations.
5. **Synchronous in-process event bus** for cross-domain side effects (finance, notifications) – acceptable for a modular monolith but needs an outbox before scale (see B4).
6. **Trip fare columns vs pricing engine:** fares exist in `Trip` columns *and* in `PricingRule` actions; two sources of truth for "price".
7. **Config cache is per-process** (single instance only).
8. **admin-web page files are large** (e.g. `trips.tsx`, `bookings.tsx`); additions should be split into sub-components.
9. Leftover empty directory `apps/admin-web/src/pages/finance-parts/` created by an interrupted agent – safe to delete (not done: audit is read-only).
10. `dist/` build output is committed-ignored but stale builds caused false 404s during audit; `npm run build` should be part of `dev:all` or the README.

---

## 10. Missing automated tests

Existing: 12 API suites / 250 tests (auth, search, seats, concurrency, booking, cancellation, payments, pricing, pricing-rules, platform, offline-bookings(+ops)). Finance, integrations, fleet are covered through helper files and the offline/pricing suites, but several have **no dedicated spec**:

| Gap | Priority |
|---|---|
| `finance` – posting balance invariants, refund reversal, settlement lifecycle & idempotency, reconciliation, expense approval, subscription billing, statement totals, immutability triggers | **P0** |
| Owners/agreements (to be built): lifecycle, agreement versions & approvals, calculator for each component type, hybrid agreements, refund treatment, minimum/maximum, tax on commission | **P0** |
| `fleet` – documents upload/permissions/download isolation, maintenance, alerts, assignment conflicts | P1 |
| `integrations` – registry enable/disable/default, template rendering/resolution, mock/Razorpay adapters (signature), analytics, accounting export | P1 |
| Owner isolation matrix test: every `/admin/**` route × (owner A, owner B, platform) automatically | **P0** |
| Permission matrix test: every endpoint's required permission vs each system role | P1 |
| Refresh-token rotation/replay, logout-all, suspended-owner session cutoff | P1 |
| Ticket PDF/QR content (refund text, currency) | P2 |
| Webhook replay/duplicate event handling | P2 |
| Reports: owner forced scope for each report, date/route/bus filters, CSV escaping | P1 |
| Frontend: no unit/component/E2E tests in either web app (Playwright smoke for booking flow and admin flows) | P1 |
| Load/concurrency at scale (k6/artillery) for seat locking | P2 |
| Migration tests (apply on a copy of populated data) | P2 |

---

## 11. State of in-flight work at audit time

- The five original domain agents (owners, pricing, finance, integrations, fleet/offline) and the three UI agents spawned afterwards were **cancelled**. Pricing, finance, integrations, fleet and offline-bookings backends survived and are verified green (250 tests). The three UI agents produced no usable files (only the empty `finance-parts/` dir).
- Two small edits were made just before this audit request and are **not yet wired or tested**:
  - `apps/api/src/owners/commission.calculator.ts` (new, unused) – agreement-driven `AgreementCommissionCalculator`.
  - `apps/api/src/platform/catalog/config-catalog.ts` – three new keys: `registration.document_types`, `registration.document_max_mb`, `commission.require_owner_acceptance` (unused by code; seeded into `PlatformConfiguration` when the API boots). *Phase 0 update:* `registration.document_max_mb` was replaced by the generic `platform.upload_max_mb` and its stale dev-DB row removed; the other two remain unused until Phase 1.
  They are additive and harmless to behaviour; Phase 1A uses them (`registration.document_types`, `commission.require_owner_acceptance`). Say so if you would rather have them reverted.
- Also this session: `apps/api/dist/` was rebuilt for the audit boot test (generated artifact).

---

## 11b. Phase 6 re-audit (2026-12-23)

The platform was re-verified end to end in Phase 6; see [PHASE_6_AUDIT_REPORT.md](./PHASE_6_AUDIT_REPORT.md). Statements elsewhere in this document that describe the pre-Phase-1 state (hardcoded commission, unused calculator, missing owner isolation, 690 unposted bookings as an unexplained gap) are historical: the calculator and ledger exist, 309 routes are authorisation-tested, and the 690 legacy bookings are an intentional, documented `LEGACY` set.

## 12. Recommended order of work

See [IMPLEMENTATION_ROADMAP.md](./IMPLEMENTATION_ROADMAP.md). Phases 0, 1A, 1B and 2 are done. Next phase: **Phase 3A – pricing admin UI** (awaiting review) (it unblocks commission correctness, owner onboarding, finance accuracy, and every owner-facing UI).
