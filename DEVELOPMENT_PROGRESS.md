# IPBS Development Progress

_Last updated: 2026-12-23 (roadmap Phases 0–5 delivered; Phase 6 platform audit and production-readiness review completed – verdict **READY FOR STAGING**)_

## Status

| Phase | Scope | Status |
| ----- | ----- | ------ |
| 1 | Structure, configs, Docker/Prisma, README | ✅ |
| 2 | Branding, UI components, home, search, seat selection, passengers | ✅ |
| 3 | Auth, DB models, bus/route/trip APIs, frontend integration | ✅ |
| 4 | Seat locking, booking engine, payments (mock + Razorpay), ticket PDF/QR | ✅ |
| 5 | Admin dashboard, management modules, reports + CSV | ✅ |
| 6 | Tests, TS checks, migrations, run & verify | ✅ API tests · UI verified manually (see below) |

Website-first: no Android/iOS apps were created.

## Multi-owner platform roadmap

Plan: [docs/IMPLEMENTATION_ROADMAP.md](docs/IMPLEMENTATION_ROADMAP.md) · audit: [docs/PROJECT_AUDIT.md](docs/PROJECT_AUDIT.md) · data model: [docs/DATABASE_ARCHITECTURE.md](docs/DATABASE_ARCHITECTURE.md) · debt register: [docs/TECHNICAL_DEBT.md](docs/TECHNICAL_DEBT.md).
Foundation already built before the roadmap: configuration engine, RBAC, audit log, owner isolation, pricing engine, finance ledger/settlements/expenses, integrations/templates, fleet and offline-booking APIs (backend only – most of their admin screens are still to come).

| Roadmap phase | Scope | Status |
| ------------- | ----- | ------ |
| 0 | Hardening & de-hardcoding | ✅ 2026-12-22 (details below) |
| 1A | Owners & agreements **backend** (owner lifecycle, KYC documents, bank accounts, commercial agreements, versioning, approvals, resolution service) | ✅ 2026-12-22 (details below) |
| 1B | Real commission calculator + immutable ledger integration | ✅ 2026-12-22 (details below) – awaiting review |
| 2 | **Super Admin dashboard** (metrics with date filters, owner & agreement screens, fleet, configuration, read-only finance) | ✅ 2026-12-23 (details below) – awaiting review |
| 3–8 | Pricing UI, fleet/network flexibility, finance hardening + UI, integrations UI + security/scale, booking ops UI + reporting, i18n/multi-currency, performance & release | ⏳ planned |

### Phase 0 – what changed (2026-12-22)

- **Currency** – payment orders and payment rows use the booking's own currency (set from `financial.currency` when the booking was priced) instead of a literal `INR`; coupon messages format amounts with the configured currency/locale. Admin web and customer web no longer assume `INR`/`en-IN`/`Asia/Kolkata` before loading: both fetch `/platform/config` first and show an error with *Try again* if currency/locale (and timezone, customer site) are missing. Admin money helpers renamed `inr*` → `money*`.
- **Ticket PDF** – brand name, support e-mail/phone, per-tax lines (from the booking's stored price snapshot), refund policy (generated from `cancellation.refund_slabs`) and boarding advice (new `booking.reporting_minutes_before_boarding`) all come from backend data/configuration; amounts print with the booking currency code; shows *Total fare / Amount paid / Balance due*. Booking API now returns `fare.taxBreakdown`; customer fare summary shows each tax by name. Policy pages and home copy no longer name "GST"/"15 minutes".
- **Pricing-rule authorization** – new permission `pricing.owner.manage`; write endpoints require `pricing.manage` or `pricing.owner.manage` (new `@RequireAnyPermission`); `pricing.view` is read-only. Owner users need the permission **and** `pricing.owners_can_manage_rules`. Bootstrap now grants newly introduced permissions to the system roles that define them (once; admin edits are never undone).
- **Independent approvers** – `security.allow_self_approval` is seeded **off**. One shared check (`ConfigEngine.assertIndependentApprover`, fails closed if the setting is missing) now guards sensitive configuration, pricing rules, expenses and settlements. With it off, platform pricing rules are created `PENDING` (explicit `APPROVED` is refused) and changing what a live rule does re-submits it with the editor as proposer.
- **Uploads** – one `UploadPolicyService` (size `platform.upload_max_mb`, types `platform.upload_allowed_types`, content verified by signature) is used by vehicle documents and the owner document storage. A fixed 10 MB server ceiling remains as abuse protection; the configurable value cannot exceed it. The unused `registration.document_max_mb` key was replaced.
- **Rate limits and dependencies** – reviewed, not changed: see [docs/AUTH_RATE_LIMITING.md](docs/AUTH_RATE_LIMITING.md) and [docs/DEPENDENCY_AUDIT.md](docs/DEPENDENCY_AUDIT.md).
- **Dev data** – a second demo Super Admin `approver@ipbs.local` was added (seed + created in the dev DB via the admin API); self-approval was switched off in the dev DB through the normal propose/approve flow.
- **No database migrations** were needed for Phase 0.

### Phase 1A – owners & commercial agreements backend (2026-12-22)

Backend + database only: **no UI, no change to booking, payment, commission or ledger behaviour** (the zero-commission placeholder is still what Finance calls). Schema details: [docs/DATABASE_ARCHITECTURE.md](docs/DATABASE_ARCHITECTURE.md) §2a. Code: `apps/api/src/owners/`.

**New permissions** (existing ones reused where equivalent: `owners.edit` is the "manage" permission, `agreements.create` covers draft edits): `owners.approve`, `owners.kyc.view`, `owners.documents.view`, `agreements.terminate`. Already existing and now enforced: `owners.view/create/edit/verify/suspend/bank.view/self.edit`, `agreements.view/create/approve/accept`. New permissions go to SUPER_ADMIN only; grant them to custom roles in *Roles & permissions*. `BUS_OWNER` keeps `owners.self.edit`, `agreements.view`, `agreements.accept` and can therefore read/edit only its **own** owner.

**Owner lifecycle** – `DRAFT → PENDING_APPROVAL → ACTIVE | REJECTED (→ edit → resubmit)`, `ACTIVE → SUSPENDED | INACTIVE`, `SUSPENDED/INACTIVE → ACTIVE`. Every move is a single atomic transition recorded in `OwnerStatusHistory` and the audit log (who, what, when, why). Suspended / inactive owners' staff are signed out immediately (401 `OWNER_SUSPENDED`); the platform-operated fleet can never be suspended.
Submission checks completeness against configuration (`registration.required_profile_fields`, `registration.require_bank_account_before_approval`, `registration.required_document_types`). Approval needs `owners.approve`, a **different** person than the submitter/creator (Phase 0 `assertIndependentApprover`), and – when `registration.require_verification_before_activation` is on – verified, unexpired required documents. Owner users can never approve, reject, suspend or reactivate.

**Sensitive changes after approval** – legal name, owner type, PAN, GSTIN, registration number and **new bank accounts** of an approved owner are not applied directly: the API answers `202` and stores an `OwnerChangeRequest` (values encrypted, masked summary shown). A different user with `owners.approve` approves (applies) or rejects it via `/admin/owner-change-requests/:id/approve|reject`. Before first approval (DRAFT/PENDING/REJECTED) the same edits apply immediately.

**Agreement approval flow** – create (DRAFT, version 1) → edit while DRAFT/REJECTED → `submit` → optional owner `accept` (config `commission.require_owner_acceptance`) → `approve` by a platform user with `agreements.approve` who is neither author nor submitter (or `reject` with reason). Approved versions are immutable: a change is a **new version** (same endpoint family) that goes through the same approval and closes the previous version at its start date. Termination (`agreements.terminate`, reason mandatory) ends versions in force at the termination time and withdraws open ones. An hourly sweeper (`AgreementsScheduler`) marks elapsed versions/agreements `EXPIRED`. Backdating is refused unless `agreements.allow_backdating` is switched on.
Validation never guesses: every component carries an explicit **type, calculation basis, frequency, refund treatment** and the matching rate *or* amount; `GET /admin/agreements/meta` returns the exact meaning of each basis (`TICKET_FARE`, `BOOKING_TOTAL`, `NET_OF_DISCOUNT`, `NET_REVENUE`, `PROFIT`, `FIXED`). Settlement frequency, hold days, minimum payout and payment terms are mandatory. Currency and valid tax codes come from configuration; there is **no default commission anywhere** (the earlier `commission.suggested_percentage` / `registration.default_fee` keys were removed).

**Agreement resolution** (`AgreementResolutionService.resolve/resolveOrThrow`, also `GET /admin/agreements/resolve`): candidates are `ACTIVE` versions with `effectiveFrom <= at < effectiveTo` for the owner whose scope matches the context; the most specific scope wins (**TRIP > BUS > ROUTE > OWNER**); two equally specific candidates → `422 AGREEMENT_AMBIGUOUS`; none → `409 NO_ACTIVE_AGREEMENT`. Overlapping approved agreements for the same owner and exact scope are refused at approval (`409 AGREEMENT_CONFLICT`, race-safe via a per-owner advisory lock).

**Endpoints** (all under `/api/v1`, Swagger at `/api/docs`; owner users are confined to their own owner on every route):

| Area | Endpoints |
|---|---|
| Owners | `POST/GET /admin/owners` (list: `q,status,type,verificationStatus,city,state,createdFrom,createdTo,sortBy,order,page,pageSize`) · `GET/PATCH /admin/owners/:id` (`?revealTaxIds=true` needs `owners.kyc.view`) · `POST /admin/owners/:id/{submit,approve,reject,suspend,deactivate,reactivate}` · `GET /admin/owners/:id/{history,activity,change-requests}` |
| Contacts | `POST /admin/owners/:id/contacts` · `PATCH/DELETE /admin/owners/:id/contacts/:contactId` |
| Bank accounts | `GET/POST /admin/owners/:id/bank-accounts` (202 when staged) · `POST …/:bankId/{verify,reject,deactivate}` · `GET …/:bankId/reveal` (`owners.bank.view`, audited) |
| Owner documents | `GET/POST /admin/owners/:id/documents` (multipart `type`, `expiresOn?`, `file`) · `GET …/:docId/download` · `POST …/:docId/{verify,reject}` · `DELETE …/:docId` |
| Change requests | `GET /admin/owner-change-requests` · `POST /admin/owner-change-requests/:id/{approve,reject}` |
| Agreements | `GET /admin/agreements/meta` · `GET /admin/agreements/resolve` · `POST/GET /admin/agreements` · `GET /admin/agreements/:id` |
| Versions | `POST /admin/agreements/:id/versions` · `PATCH …/versions/:n` · `POST …/versions/:n/{submit,accept,approve,reject}` · `POST /admin/agreements/:id/terminate` |
| Agreement documents | `GET/POST /admin/agreements/:id/documents` · `GET …/:docId/download` |

**Security & isolation** – owner isolation is enforced in services (`assertOwnerAccess`, `ownerFilter`) *and* in queries; PAN/GSTIN/bank numbers are AES-256-GCM encrypted at rest and masked in every response and every audit entry; reveals and document downloads are audited; documents are served only through authenticated, owner-checked, `nosniff`/`no-store` streams and never by path; uploads go through the Phase 0 `UploadPolicyService`; every state change writes an audit entry with actor, role, before/after and reason.

**Tests** – `owners.spec.ts` (37), `agreements.spec.ts` (33), `agreement-resolution.spec.ts` (16): registration/validation, listing/search, approval & rejection, self-approval prevention, suspension/reactivation, sensitive-data masking and reveal, documents, change requests, cross-owner access attempts on every route, agreement creation/versioning/approval/rejection, conflict and concurrency, DB CHECK constraints, termination/expiry, effective dates, scope precedence, ambiguity, missing agreement, audit completeness, and that the placeholder commission is unchanged.

**Manual testing (local only)**
1. `npm run db:local` (if Postgres is not running), then `npm run dev:all` – API on `:3000` (Swagger: http://localhost:3000/api/docs).
2. `node scripts/demo-owners.mjs` – creates (idempotently, through the API) `DEMO-SHARMA` (ACTIVE with an ACTIVE 12.5 % agreement), `DEMO-PATEL` (PENDING_APPROVAL) and `DEMO-VERMA` (incomplete DRAFT). Nothing is reset or reseeded.
3. In Swagger *Authorize* as `admin@ipbs.local` / `Admin@12345` (proposer) and, in a second tab/token, `approver@ipbs.local` / `Admin@12345` (independent approver). Try: approve `DEMO-PATEL` as admin (403 `SELF_APPROVAL_FORBIDDEN`) then as approver; submit `DEMO-VERMA` (400 `ONBOARDING_INCOMPLETE` listing what is missing); `GET /admin/owners/{id}?revealTaxIds=true`; suspend/reactivate; `PATCH` a PAN on `DEMO-SHARMA` (202 → approve under `/admin/owner-change-requests`); create a ROUTE-scoped agreement and `GET /admin/agreements/resolve?tripId=…`; create a second overlapping OWNER agreement and approve it (409 `AGREEMENT_CONFLICT`).
4. To act as an owner, create a staff user with role `BUS_OWNER` for the demo owner (Staff users screen or `POST /admin/users` with `ownerId`) and sign in with it: it sees only its own owner, agreements and documents.

**Known limitations (see docs/TECHNICAL_DEBT.md TD-51…TD-63)** – commission calculation and ledger are untouched (Phase 1B); no admin UI yet; termination and reactivation are single-step (audited, reason required); overlap protection is service-level (no `btree_gist` in the embedded Postgres); `trips.service` still uses its owner-wide agreement check; PAN/GSTIN formats are India-specific; no e-mail notifications for approvals; the legacy `PENDING_VERIFICATION`/`TERMINATED` enum values remain in the database enum.

### Phase 1B – commission calculator & financial finalisation (2026-12-22)

Replaces the zero-commission placeholder. Finance (double-entry ledger, idempotency keys, refund reversals, settlements, subscription billing) already existed; 1B adds the real calculator, status tracking and the legacy process. Schema: [docs/DATABASE_ARCHITECTURE.md](docs/DATABASE_ARCHITECTURE.md) §2b. One migration: `20261222121837_financial_finalization` (new table `FinancialPosting` + two enums; additive; the data step only inserts LEGACY markers, no ledger entries).

**Calculator** (`owners/commission.calculator.ts`, `AgreementCommissionCalculator`, the only `CommissionCalculator` provider) – resolves the approved agreement through `AgreementResolutionService` for owner/trip (route, bus, trip scope) at the booking's confirmation time. No agreement → 409 `NO_ACTIVE_AGREEMENT`; ambiguous → 422 `AGREEMENT_AMBIGUOUS`; currency differs from the booking → 409 `AGREEMENT_CURRENCY_MISMATCH`; unusable inputs/components/tax code → 422 `COMMISSION_NOT_CALCULABLE`. There is **no default rate and no silent zero**; an explicitly approved 0 % agreement is valid and posts zero. All maths is integer paise, **half-up** to the paisa on each charge and each tax part.

| Model | Charge | Basis | Due | On refund (per component `refundTreatment`) |
|---|---|---|---|---|
| `PERCENTAGE_COMMISSION`, `REVENUE_SHARE`, `CUSTOM` with rate | `rate % × basis` | `TICKET_FARE` = fare before discount · `NET_OF_DISCOUNT` / `NET_REVENUE` = fare − discount · `BOOKING_TOTAL` = customer-paid total | at booking confirmation / payment | `REVERSE_PROPORTIONAL` = refund ÷ booking total of the charge · `REVERSE_FULL` = all remaining · `RETAIN` = none |
| `FIXED_PER_BOOKING` (or `CUSTOM` per booking) | `amount` | – | at confirmation | same |
| `FIXED_PER_TICKET` (or `CUSTOM` per ticket) | `amount × tickets` | – | at confirmation | same |
| any of the above | clamp the component's per-booking charge to `minAmount`/`maxAmount` | | | |
| tax (`taxCodes`) | each configured `tax.rules` percent × the charge, rounded half-up per code; **exclusive**, owed by the owner on top of the charge | | with the charge | follows the charge |
| `MONTHLY_SUBSCRIPTION` | `amount` per billing period | – | **in advance**, once per agreement + label + period, no proration (daily job) | not per-booking, never reversed by refunds |
| `REGISTRATION_FEE` | `amount` once | – | when the version is approved and in force (event `agreement.version_approved`) and by the daily job; keyed by agreement + label so a new version does not re-bill | none |
| `PROFIT_SHARE` (owner-wide agreements only) | `rate % × profit` of the **completed** period | profit = net ticket revenue of bookings priced under this agreement + approved income − approved expenses | after the period closes; blocked with `PROFIT_EXPENSES_PENDING` while any expense of the period is DRAFT/SUBMITTED; a loss or 0 % → `NOT_APPLICABLE` | refunds are already netted in the revenue |

Partial payments scale the commission by `paid ÷ total`. Refund reversals use the **collection's stored calculation snapshot**, never today's agreement, and are capped at what is still unreturned.

**Posting triggers** – `booking.confirmed`, `payment.recorded` → collection; `refund.processed` → refund; `agreement.version_approved` → registration fee; daily job → subscriptions, registration fees, profit share; 10-minute reconcile → retries missing postings (never LEGACY ones, honours back-off). Every posting is idempotent (ledger `idempotencyKey` + `FinancialPosting.sourceKey`), uses one DB transaction and a per-owner advisory lock, and must balance (debits = credits). The ledger snapshot stores the agreement id/version/scope, every input, bases, result, tax rules and settlement terms.

**Distinct statuses** – booking status, payment status and `FinancialPosting.status` (`PENDING`, `POSTED`, `FAILED`, `NOT_APPLICABLE`, `LEGACY`) are independent. If finalisation fails after a payment succeeded the payment stays `SUCCESS`, the customer is never charged again, and the failure is stored (`failureCode`, `failureMessage`, `attempts`, `nextRetryAt`, back-off 1, 2, 4 … 360 min). The admin booking now shows `financial: { status, postings }`.

**New endpoints** (`/api/v1/admin/finance`, owner users are confined to their own owner): `GET postings` (`finance.view`; filters `status, kind, ownerId, bookingId`) · `POST postings/:id/retry` (`finance.settings`) · `GET reconciliation/legacy` (dry run, `finance.view`) · `POST legacy/release` (`finance.settings`, dry run by default).

**Existing data (verified on the dev DB)** – 690 bookings, 695 payments, 52 refunds, **0 ledger transactions**. The migration marks the 690 collections and 52 refunds `LEGACY`; nothing posts them automatically. Dry run: 690 collections / 52 refunds (₹1,10,285.50 refunded) all belong to `IPBS Platform Fleet`, whose seeded explicit 0 % agreement would resolve all 690 (`wouldPostCleanly: 690`, expected commission ₹0). **Incident:** before the LEGACY markers existed, the 10-minute reconcile job auto-posted 742 entries with the placeholder zero commission while the dev servers ran; the ledger is append-only, so the dev DB was restored from the Phase 1A cold backup (`IPBS-backups/phase1a-20261222-1530`) and the 1A + 1B migrations re-applied. The pre-rollback database is kept in `IPBS-backups/phase1b-20261222-1745/ipbs-postgres-data-BEFORE-ROLLBACK.tar.gz`.

**Controlled process for records without terms** – (1) read the dry-run report per owner; (2) for owners reported `NO_ACTIVE_AGREEMENT`, create an agreement (version `effectiveFrom` back-dated; needs `agreements.allow_backdating` and the independent approval flow) – the system never invents one; (3) `POST /admin/finance/legacy/release` for **one owner**: first `dryRun` (default), then `dryRun=false`, `confirm=true`, `reason` (≥ 10 chars) – collections first, then their refunds, audited as `FINANCE_LEGACY_RELEASED`; failures stay recoverable. Placeholder-era entries (if ever present) are corrected by reversal + repost, never edited.

**Tests** – `commission.spec.ts` (42: each model, basis, rounding, min/max, tax, refund treatments, scope and date resolution, ambiguity, missing, currency, validation, snapshot, authoring rules) and `finalization.spec.ts` (43: posting/snapshots, explicit zero, missing/ambiguous agreement + retry, back-off, duplicate callbacks, concurrency, full/partial refunds, historical snapshots after agreement changes, reversal integrity, append-only ledger, registration/subscription/profit share, cross-owner access, legacy exclusion, dry run, controlled release). `agreement-resolution.spec.ts` lost its obsolete placeholder assertion.

**Manual testing (local only)** – `npm run db:local`, `npm run dev:all`, then in Swagger as `admin@ipbs.local` open **Finance → `GET /admin/finance/reconciliation/legacy`** (dry run) and `GET /admin/finance/postings?status=LEGACY`. With `node scripts/demo-owners.mjs` (DEMO-SHARMA has an ACTIVE 12.5 % agreement) put a trip on a Sharma bus, book and pay with the mock gateway, then open `GET /admin/bookings/:id` (`financial.status = POSTED`) and `GET /admin/finance/owners/:id/ledger`. A bus owner without an agreement shows `FAILED / NO_ACTIVE_AGREEMENT` in `GET /admin/finance/postings?status=FAILED`; approve an agreement, then `POST /admin/finance/postings/:id/retry`.

**Known limitations (TD-52, TD-64…TD-69)** – `trips.service` still uses its scope-blind agreement check; commission may exceed the owner's fare share (owner payable can go negative, not blocked); `REVERSE_FULL` returns all remaining charge on any refund; legacy release is per owner and single-step; expenses approved after a profit-share period is billed do not re-open it; retrying a profit-share posting re-runs the whole profit-share job; no UI yet (Phase 2).

### Phase 2 – Super Admin dashboard (2026-12-23)

Admin web (`apps/admin-web`) plus three small backend additions. **No database migration.** Local URLs: admin http://localhost:5174/admin · customer http://localhost:5173 · API http://localhost:3000/api/v1 (Swagger `/api/docs`). Demo logins (local only): `admin@ipbs.local` / `Admin@12345` and the independent approver `approver@ipbs.local` / `Admin@12345`.

**Shell** – IPBS colours (#123B63 / #F59E0B / #F8FAFC) and tagline; collapsible sidebar (desktop icons-only, remembered; drawer on mobile), breadcrumbs (record names on detail pages), profile menu with log-out confirmation, skeleton / empty / error states, confirmation and reason dialogs. **Navigation shows an item only when a screen exists for it AND the user holds one of its permissions** (`lib/nav-utils.ts`, unit-tested); Pricing, Expenses, Integrations and Templates have no screen yet, so they do not appear. Pages are lazy-loaded (main chunk 948 kB → 479 kB).

**Screens**

| Screen | Path | What it does | Key permissions (server-enforced) |
|---|---|---|---|
| Dashboard | `/` | Metrics for a date range (+ owner and route filters), definitions with date basis on every tile, trends (sales / bookings / cancellations / occupancy), route table, upcoming trips, pending approvals | `dashboard.view`; ledger block needs `finance.view` |
| Owners | `/owners` | Search / filter / paginate, register owner (validated form), change-request queue | `owners.view`, `owners.create`, `owners.approve` |
| Owner detail | `/owners/:id` | Profile, masked PAN / GSTIN with audited reveal, contacts, bank accounts (masked, audited timed reveal, verify / reject), KYC documents (upload, verify / reject, authenticated download), buses, agreements, financial summary (balances, commission by agreement, ledger, CSV), status history + audit trail; submit / approve / reject / suspend / deactivate / reactivate with a written reason | `owners.edit`, `owners.verify`, `owners.approve`, `owners.suspend`, `owners.kyc.view`, `owners.bank.view`, `owners.documents.view` |
| Agreements | `/agreements`, `/agreements/new`, `/agreements/:id` | List / filter; builder with explicit basis, frequency, refund treatment, taxes, min/max and settlement terms; version timeline; edit draft, submit, approve / reject (independent), owner accept, new version, terminate; documents; per-agreement audit trail | `agreements.view / create / approve / accept / terminate` |
| Fleet alerts | `/fleet` | Fleet summary, expiry and maintenance alerts, buses with amenities and layout, per-bus documents (upload / download / delete) and maintenance (schedule / complete / cancel) | `fleet.view`, `fleet.manage` |
| Routes | `/routes` (existing) | Cities, routes, boarding / dropping points; **new:** one-click “Create return route” so Indore → Pune and Pune → Indore are separate routes, and any city pair works | `routes.manage` |
| Configuration | `/config` (existing, extended) | Per-category settings with effective dates, approval status and scope names, **Feature flags** view, **Effective values** explorer (which scope supplies a value for an owner / route / bus / trip), reason dialog instead of `prompt()` | `config.view / edit / approve` |
| Finance | `/finance` | **Read-only**: balances, ledger (+ transaction detail with balanced lines and the commission snapshot), commission by owner and agreement, refunds, settlements, postings (retry failed), legacy dry run | `finance.view`, `settlements.view`, `finance.settings` (retry only) |
| Users / Roles / Audit | existing | unchanged | `users.manage`, `roles.view`, `audit.view` |

**Dashboard metric definitions** (returned by the API with every response): *Bookings* = confirmed in the period (by `confirmedAt`); *Cancellations* = confirmed bookings cancelled in the period (`cancelledAt`); *Booked ticket sales* = customer-paid total of confirmed, non-cancelled bookings (operational, **not** revenue); *Refunds processed* = `PROCESSED` refunds by `processedAt`; *Collections / refunds / commission posted* = ledger lines by `occurredAt`, net of reversals (only POSTED events exist in the ledger); *Not yet in the ledger* = successful payments / refunds whose posting is `LEGACY`, `FAILED`, `PENDING` or not started – shown as a warning and never counted as settled revenue; *Owner payable* = latest running owner balances **as of now** (ignores the date and route filter); *Occupancy* = booked ÷ bookable seats of active trips by journey date; *Available seats / upcoming trips* = as of now. Long ranges (> 92 days) switch to monthly buckets. Pending approvals list only areas the user may see.

**Backend additions** (no schema change): `GET /admin/dashboard/overview` (`DashboardOverviewService`, owner-isolated, `finance.view` gates the ledger block); `GET /admin/finance/commission/summary`; `GET /admin/agreements/:id/activity` (audit trail of an agreement, its versions and documents). `LedgerQueryService` is now exported by the Finance module.

**Typed clients and quality** – `lib/clients/{dashboard,owners,agreements,finance,fleet}.ts`; forms use react-hook-form + zod rules that mirror the backend DTOs (the API validates again); `useSubmit` ignores a second submission while one is in flight; every consequential action asks for a reason that lands in the audit log.

**Tests** – API: `dashboard-overview.spec.ts` (14: metrics vs stored records, definitions, validation, route/date filters, posted vs unposted, owner payable, pending approvals, owner isolation, commission summary, no edit/delete route on the ledger) and `phase2-console.spec.ts` (7: owner onboarding with self-approval refusal, agreement approval + audit trail, restricted tax-id / bank / document access, no secrets in configuration, effective configuration). Existing owners / agreements / finance suites cover the rules themselves. Admin web: Vitest `nav-utils.test.ts` and `agreement-form.test.ts` (17). Totals: **20 API suites / 463 tests, 17 admin-web tests, all passing**; `tsc` clean for api, admin-web, customer-web, prisma, shared-types; `npm run build` succeeds.

**Browser smoke test (done on the dev servers)** – login → dashboard (real numbers, ledger warning for the 742 legacy events) → owners list → DEMO-PATEL detail → *Approve* as the submitter (refused, 403 `SELF_APPROVAL_FORBIDDEN`) → log out → sign in as `approver@ipbs.local` → approve (owner becomes ACTIVE) → agreement detail → *New version* form validation → finance commission tab (₹312.50 on ₹2,645.00 for a DEMO-SHARMA booking) → ledger transaction dialog (balanced lines + commission snapshot) → fleet alerts (insurance + maintenance due) → mobile menu.

**Manual testing (local only)**
1. `npm run db:local` (if needed) and `npm run dev:all`; open http://localhost:5174/admin.
2. Sign in as `admin@ipbs.local`. Dashboard: change the dates, owner and route; open “What is this?” on a tile.
3. *Bus owners* → **Register owner** (try an invalid PAN to see validation) → on the new owner upload an identity and a bank proof, verify them, **Submit for approval**, try **Approve** (refused), then log in as `approver@ipbs.local` and approve.
4. *Agreements* → **New agreement** for that owner (pick a basis and refund treatment; they are never defaulted) → submit → approve as the other admin → **New version**.
5. *Fleet alerts* → *Buses…* tab → add an insurance document expiring soon → the alert appears.
6. *Routes* → **Create return route** where one is missing.
7. *Configuration* → *Effective values* → pick `seat_lock.payment_window_minutes`, choose an owner.
8. *Finance* → Ledger / Commission / Postings / Legacy reconciliation.
Demo data created for the smoke test (dev DB only, mock payment): bus `MP09SH0001`, one Indore → Pune trip and one paid booking for DEMO-SHARMA, an insurance document and a maintenance task; DEMO-PATEL was approved during the test.

**Known limitations (TD-71…TD-80)** – Pricing, Expenses, Integrations, Templates and settlement actions have no screen (Phases 3A / 4 / 5); finance screens are read-only by design; the legacy release is API-only; no Playwright E2E suite (manual smoke only); no component tests for the pages themselves; the dashboard does not break revenue down by agreement model; owner-portal screens for `BUS_OWNER` reuse the admin pages (an owner opening `/owners` is sent to their own record).

### Phase 3 – Bus Owner dashboard (2026-12-23)

Backend + admin web. **One additive migration:** `20261223050935_bus_approval_trip_changes` (bus approval, bus-document review, `TripChangeRequest`; existing buses `APPROVED`, existing documents `VERIFIED`; dev DB backed up first to `../IPBS-backups/phase3-*`). URLs unchanged (admin http://localhost:5174/admin · customer :5173 · API :3000/api/v1). **Local demo logins:** owner `owner.sharma@ipbs.local` / `Owner@12345` (Demo Sharma Travels), booking agent `agent.sharma@ipbs.local` / `Agent@12345`, platform `admin@ipbs.local` and `approver@ipbs.local` / `Admin@12345`.

**Owner screens** (same console, filtered by permission and owner)

| Screen | Path | Notes |
|---|---|---|
| Dashboard | `/` | Owner name in the title, date / bus / route filters, payable balance, **settlement history**, upcoming trips, pending items |
| My business | `/owners` → own record | Profile, KYC documents, bank-change requests (staged for approval), read-only agreements (owner can only accept), finance summary, statement CSV |
| Buses | `/buses` | Register bus (starts *Pending approval*, cannot be activated), approval filter, resubmit after rejection; platform approves / rejects with a reason |
| Fleet alerts | `/fleet?tab=buses` | Document expiry **and review status**; platform verifies / rejects |
| Trips | `/trips` | Create only on approved, active buses; overlap / turnaround refused; **Change requests** tab; per-trip *Request cancellation or reschedule*; manifest link |
| New booking | `/sell` | Counter / walk-in / agent sale: trip → seat map → passengers → server-side quote → payment received (cash, UPI, card…); same booking service as online; ticket download |
| Manifest | `/trips/:id/manifest` | Passengers, boarding / dropping, payment due, boarded; print |
| Bookings | `/bookings` | Masked passenger data without `passengers.view`; ticket download; *Cancellation requests* filter; *Mark refund paid* for counter payments |
| Expenses | `/expenses` | Record → submit → independent approval; reject with reason |
| Staff users | `/users` | Role picker from `/admin/staff-roles` (only roles the owner may grant and holds the permissions of) |
| Finance | `/finance` | Own ledger, commission, refunds, settlements, postings; legacy reconciliation is platform-only |

**Workflows**

1. *Bus*: owner registers → uploads documents → platform verifies documents and approves bus (approver ≠ creator) → owner creates trips. Rejection keeps it out of service; owner corrects and resubmits.
2. *Trip change*: owner requests CANCEL / RESCHEDULE with a reason → platform approves (requester cannot) → CANCEL cancels and fully refunds every active booking, then deactivates the trip; RESCHEDULE re-checks bus and crew availability. Reject needs a reason.
3. *Counter refund*: a cash/UPI-recorded payment has no gateway; the refund stays `PENDING` until staff record the hand-back (`POST /admin/refunds/:id/settle-manual`), which posts the ledger reversal.

**New API**: `POST /admin/buses/:id/approve|reject|resubmit`; `POST /admin/buses/:busId/documents/:id/verify|reject`; `POST /admin/trips/:id/change-requests`; `GET /admin/trip-change-requests`; `POST /admin/trip-change-requests/:id/approve|reject`; `GET /admin/staff-roles`; `POST /admin/refunds/:id/settle-manual`; `GET /admin/dashboard/overview?busId=`.

**New permissions**: `buses.approve` and `trips.approve` (Super Admin only), `passengers.view` (owner, operations manager, conductor, booking agent), `bookings.view_all` (owner, operations manager, accountant, conductor; added to every role that held `bookings.view`). New system role **`BOOKING_AGENT`** (sell tickets, sees only its own bookings). Owners may appoint it once `staff.owner_assignable_roles` lists it (done on the dev DB through propose → independent approve).

**Isolation and escalation tests** (`phase3-isolation.spec.ts`): agent sees only own bookings; masking and manifest / ticket refusal; staff ceilings, self role change, owner-account protection; owner A attacking owner B across bookings, manifests, tickets, buses, documents, change requests, owner profile / bank, agreements, ledger, statements, balances, settlements, expenses, reports, users; forged `ownerId`; bus-filter leakage. `phase3-fleet-trips.spec.ts`: bus approval / self-approval, document review, overlap, change requests (cancel + refund, reschedule clash, validation), manual refunds.

**Browser smoke test (done)**: owner login → dashboard → register bus (pending) → platform approved → owner created trip → counter sale of two seats (₹1,910 server-priced) → manifest → cancel request → platform approved → booking cancelled and refunded. Agent login: finance / buses / users / owners / manifest refused (403), booking list limited to own sales.

**Found during the smoke test and fixed**: quote call sent without credentials; counter-paid refunds were created `FAILED` (manual settlement added); pending buses showed an "active" switch. Dev-data notes: the demo booking `IPSWJZ96BK` was cancelled before the refund fix and keeps a `FAILED` refund; dev `BUS_OWNER` role was aligned by hand (TD-82).

**Known limitations (TD-81…TD-88)** – see [docs/TECHNICAL_DEBT.md](docs/TECHNICAL_DEBT.md).

### Phase 4 – Pricing, trip scheduling and booking (2026-12-23)

Backend + admin web + customer web. **One additive migration:** `20261223061051_phase4_pricing_scheduling` (dev DB cold-backed-up first to `../IPBS-backups/phase4-*`). Live payments stay disabled (mock gateway). URLs unchanged (admin :5174/admin · customer :5173 · API :3000/api/v1).

**Reused (not rebuilt):** the pricing engine and preview, `BookingPriceSnapshot`, transactional seat locking, booking / payment / ledger finalisation and agreement snapshots.

| Area | What changed |
|---|---|
| Dynamic pricing | Already supported route / owner / bus / trip scope, AC, bus type, berth type, deck, seat category, weekday / weekend / holiday / season (date range), lead time, occupancy, boarding / dropping point, coupon, convenience fee and taxes – all stored in the database / configuration. **New:** quotes accept the boarding / dropping point so the displayed price equals the booked price |
| Rule versions | Editing an approved rule creates version n+1 (PENDING). Version n stays live until n+1 is approved (or until n+1's start date), then is superseded and kept. `GET /admin/pricing-rules/:id/versions` |
| Precedence | `priority` ascending → more specific scope first (TRIP, BUS, ROUTE, OWNER, GLOBAL) → older rule. An EXCLUSIVE rule stops every rule with a higher priority number. (A few old tie-break results changed: equal-priority rules of different scope now run specific-first.) |
| Conflicts | `GET /admin/pricing-rules/conflicts` and `/:id/conflicts`. **Blocking:** same priority + same scope level + order-sensitive actions (EXCLUSIVE, SET_PRICE, or percent mixed with amount) on rules that can meet (scope, dates and conditions overlap; provably disjoint conditions such as Monday vs Tuesday do not). Approval returns 409 `PRICING_RULE_CONFLICT`. **Warnings:** identical rules, rules shadowed by an unconditional exclusive rule |
| Coupons | `admin/coupons` (list / create / edit). Fields: percent or flat, cap, minimum fare, validity, total and per-customer limits, route and owner scope, who funds it. Limits count live redemptions and are re-checked under a row lock inside the booking transaction |
| Price revalidation | `POST /bookings` accepts `expectedTotal`; a different current price → 409 `PRICE_CHANGED` with the new fare |
| Schedules | `admin/trip-schedules`: ONCE, DAILY, WEEKLY, CUSTOM; `dryRun`; per-date outcome (created / would create / already exists / conflict / not allowed + reason); horizon and per-run limit from `fleet.schedule_*` configuration; wall-clock departure in the business timezone; overnight trips end the next day; pause / resume / cancel (optionally switching off future trips without bookings) |
| Trips | `POST /admin/trips/:id/duplicate` (same local time and duration on other dates); `POST /admin/trips/:id/cancel` (`trips.approve`: cancels and fully refunds every active booking); one rule set (`TripsService.prepare`) for manual, generated and duplicated trips incl. the new stop-sequence check |
| Seats | `RESERVED`: `POST /admin/trips/:id/seats/reserve|unreserve` (`seats.manage`). Customers see reserved seats as unavailable; counter / agent sales can sell them; they lapse at `reservedUntil` |
| Customer checkout | Re-quotes on boarding / dropping change, shows refund slabs and policy links, requires consent, handles `PRICE_CHANGED` |

**Admin screens** – `/pricing` (Rules: list, filters, history, new rule builder, detail with conflicts + versions + approve / reject / switch on-off; Fare simulator; Coupons; Holidays), Trips → **Schedules** tab (+ preview, generate more, pause, resume, cancel), per-trip *Duplicate* and *Cancel trip now*, seat map **Reserve / Un-reserve**, dashboard chip *Pricing rules awaiting approval*.

**Permissions** – unchanged names: `pricing.view`, `pricing.manage` (platform), `pricing.owner.manage` (owners, also needs the platform switch `pricing.owners_can_manage_rules`), `pricing.approve`, `trips.manage` (schedules, duplicate), `trips.approve` (cancel now), `seats.manage` (reserve).

**Tests** – `phase4-pricing.spec.ts` (19: precedence, conflicts, versions incl. future-dated, boarding-point pricing, `PRICE_CHANGED`, coupons incl. race and per-customer, owner isolation, approval queue), `phase4-scheduling.spec.ts` (15: recurrence maths, DST, generation, dry run, conflicts, horizon / limits, timezone, lifecycle, duplication, platform cancel + refunds, cross-owner), `phase4-booking-flow.spec.ts` (8: reserved seats, expiry, 6-way seat race, expired hold, hold-vs-agent race, full journey: search → seats → coupon → quote → book → pay with replayed callbacks → ticket → one balanced ledger collection with agreement snapshot → cancel → one refund posting), admin-web condition-editor tests (4). Three older tests were updated for the new semantics. **API: 25 suites / 537 tests.**

**Browser smoke test (done)** – as `admin@ipbs.local` created the rule *Weekend surge* (+10 % when the journey is on a weekend) → simulator showed ₹900 → ₹990 (+₹94.50 with GST) → approved by `approver@ipbs.local`; as the owner created the schedule *Morning express* (daily 06:00, 4 trips on Sharma Night Rider); as `customer@ipbs.local` searched Indore → Pune for Sat 26 Dec, picked Sharma Express seat L5 (₹990 after the weekend rule), applied `WELCOME10` (−₹99), was stopped by the terms checkbox until ticked, paid with the mock gateway (₹955.55) and landed on the confirmation page with the ticket button.

**Not delivered / limitations** – booking reschedule (moving a booking to another trip) is **not** implemented (TD-89); search results show base fares (TD-90); schedules are generated on demand (TD-91); see TD-89…TD-96 in [docs/TECHNICAL_DEBT.md](docs/TECHNICAL_DEBT.md).

### Phase 5 – Payments, settlements and financial reports (2026-12-23)

Backend + admin web. **One additive migration:** `20261223070500_phase5_payments_settlements` (dev DB cold-backed-up first to `../IPBS-backups/phase5-*`). **Live payments stay disabled**; real keys (`rzp_live_…`) are refused unless `PAYMENTS_LIVE_ENABLED=true`. Full operating guide: [docs/PAYMENTS_AND_SETTLEMENTS.md](docs/PAYMENTS_AND_SETTLEMENTS.md).

| Area | What changed |
|---|---|
| Provider adapter | `PaymentGateway` gained `mode()`, `parseWebhook`, `fetchOrderPayments`, `fetchRefund` and an async-capable `refund()`. The webhook route is generic: `POST /payments/webhook/:provider` (`razorpay`, `mock`). The mock now has a signed webhook (`simulateWebhook`) so callbacks can be tested locally |
| Callbacks | Signature verified over the raw body; each event stored once (`PaymentWebhookEvent`, unique `(provider,eventId)`); replays/concurrent redeliveries are no-ops; amount must equal the server-side total (else `AMOUNT_MISMATCH`, never auto-confirmed); a frontend response alone never marks a booking paid |
| Delayed confirmation | Sweep every 5 min + `POST /admin/payments/:id/recheck`: asks the gateway about payments still `CREATED`/`FAILED` and confirms captured ones (seats gone → full refund). Config `payment.recheck_after_minutes`, `payment.recheck_window_hours` |
| Refunds | `RefundsService` is the only place refunds are created: cap = paid − (PENDING + PROCESSED) under a row lock (422 `REFUND_EXCEEDS_REFUNDABLE`), idempotency keys, async gateway refunds (PENDING → webhook / `sync`), retry of failed ones. **Refund requests** (`admin/refund-requests`): full / partial / goodwill, independent platform approver, nothing moves before approval |
| Settlements | `/pay` **removed**. `SettlementPayout` (INITIATED → CONFIRMED with unique bank reference → REVERSED, or FAILED); the ledger payout is posted in the same transaction as the confirmation; initiator ≠ confirmer; failed payout → payable again; reversed payout → opposite ledger transaction + `PAYOUT_REVERSAL` entry that the next settlement picks up. Settlement statements (JSON / CSV / Excel). Cancelling an `APPROVED` settlement (after a failed payout) releases its entries |
| Expenses | Receipts (central upload policy, private storage, owner-isolated download, frozen after submit, optional requirement by config). Profit share still uses approved expenses only where the agreement says so (re-verified, `ProfitShareBilling`) |
| Reports | `admin/reports/financial/*`: revenue trends, commission, owner payables, refunds & cancellations (+details), occupancy (bus / route), expenses & P&L, settlement history; filters date / owner / route / bus; `?format=csv|xlsx` (dependency-free `.xlsx` writer; CSV formula-injection guard) with the same owner scoping, `reports.export` required |
| Reconciliation | `ReconciliationException` (24 kinds, one row per problem, auto-clear), daily scan + `POST /admin/reconciliation/scan` (`provider:true` compares with the gateway), `repair`, waiver, and **maker-checker adjustment requests** (`AdjustmentRequest`). Direct `POST /admin/finance/adjustments` is disabled by default (`finance.direct_adjustments_enabled=false`). Pre-finalisation (LEGACY) bookings appear as **one** low-severity line per owner |

**Admin screens** – `/payments` (Payments with details + re-check, Refunds, Refund requests, Provider callbacks), Finance → **Settlements** (open a settlement: breakdown, payouts, entries, CSV / Excel, workflow buttons per status and permission) and **Reconciliation** (exceptions, adjustment requests, scan / repair / waive), Reports → **Financial reports** (9 reports, filters, CSV / Excel), Expenses → **Receipts**.

**Permissions (new)** – `payments.view`, `payments.manage`, `refunds.view`, `refunds.request`, `refunds.approve`, `settlements.payout`, `reconciliation.view`, `reconciliation.manage`, `reconciliation.approve`. Owner (`BUS_OWNER`) defaults: `payments.view`, `refunds.view`, `refunds.request`; accountants: `payments.view`, `refunds.view`. Platform-only: approving refunds, payouts, re-checks, reconciliation.

**Config keys (new)** – `payment.recheck_after_minutes`, `payment.recheck_window_hours`, `payment.refund_pending_alert_hours`, `settlement.payout_methods`, `finance.expense_receipts_required`, `finance.expense_receipt_threshold`, `finance.expense_receipt_max_files`, `finance.direct_adjustments_enabled`.

**Tests** – `payments-phase5.spec.ts` (22), `settlements-phase5.spec.ts` (19), `reports-reconciliation-phase5.spec.ts` (17); 7 admin-web unit tests (`lib/phase5.test.ts`). Covered: duplicate / concurrent callbacks, forged signatures, amount mismatch, payment failure + customer retry, delayed confirmation (re-check, sweep, late money for lost seats), partial refunds and the cap (including concurrent), async gateway refunds and failures, counter refunds, concurrent payout / confirm / settlement creation, failed and reversed payouts, double-settlement, duplicate bank references, rounding to the paisa, owner isolation on payments / refunds / settlements / statements / receipts / every report and export, export permission, reconciliation detection + auto-clear + repair, adjustment maker-checker (self-approval, concurrent approval), audit trail.

**Browser smoke test (done, local)** – as `admin@ipbs.local` requested a ₹100 goodwill refund on `IPPM6E7DUA` (the self-approval attempt got 403); as `approver@ipbs.local` approved → refund processed, reversal posted. Created a settlement for Demo Sharma Travels (verified the demo owner's primary bank account first), submitted and approved it, initiated a payout (approver), the same user could not confirm it (403), `admin@ipbs.local` confirmed it with UTR `UTR20261223001` → settlement **Paid**, owner payable back to ₹0.00, "Paid to date" ₹4,538.09 in *Owner payables*. Financial reports table + Excel download, Reconciliation tab (1 failed refund of the old cancelled booking + 1 legacy summary), receipt upload as `owner.sharma@ipbs.local`.

**Not delivered / limitations** – see TD-97…TD-106 (payout provider integration, gateway settlement reconciliation, chargebacks, alerting, receipts storage, no booking reschedule yet (TD-89 unchanged)).

### Phase 6 – Platform audit, bug fixing and production readiness (2026-12-23)

Audit of everything built so far; **verdict: READY FOR STAGING, not production** (`docs/PRODUCTION_READINESS.md`). One additive migration: `20261223094500_phase6_integrity_indexes` (15 foreign-key indexes + partial unique index for GLOBAL configuration rows). Dev DB and sources cold-backed-up first to `../IPBS-backups/phase6-*`. No data reset or deleted; no live payments.

| Area | What changed |
|---|---|
| Defects fixed (14) | B1 Swagger off in production · B2 production env validation (secrets, CORS, base URL, DB password) · **B3 trip/crew double-booking race** (advisory locks + re-check inside the write transaction) · B4 refresh rotation race · B5 reset/OTP single use · B6 login timing · B7 413/400/415 instead of 500 · B8 config routes declare permissions · B9 TTL text from config · B10/B11 indexes + GLOBAL config uniqueness · B12 `/health/live` + `/health/ready`, `x-request-id`, JSON logs, `TRUST_PROXY_HOPS`, body limits · B13 reconciliation N+1 (278 ms → 29 ms) and a 200-row detail cap · B14 failed counter refund can be settled |
| New env vars | `SWAGGER_ENABLED`, `TRUST_PROXY_HOPS`, `LOG_FORMAT` (see `.env.example`) |
| New scripts | `scripts/db-integrity-report.mjs`, `scripts/financial-reconciliation-report.mjs` (read-only), `scripts/e2e-booking-journey.mjs` (local only; 32 checks), `scripts/create-platform-user.mjs` (first admin in staging/production) |
| Front end | Vendor chunk splitting in both apps; customer routes lazy-loaded; reconciliation help text for failed counter refunds |
| Documents | `PHASE_6_AUDIT_REPORT`, `PRODUCTION_READINESS`, `SECURITY_AUDIT`, `FINANCIAL_RECONCILIATION`, `END_TO_END_TEST_REPORT`, `DATABASE_INTEGRITY_REPORT`, `DEPLOYMENT_GUIDE`, `BACKUP_AND_RESTORE`, `LAUNCH_CHECKLIST` (all in `docs/`); `TECHNICAL_DEBT.md` TD-109…TD-130 |

**Tests** – `phase6-security.spec.ts` (31: all 309 routes authorised, sessions/tokens, headers/CORS/errors, health, production env), `phase6-concurrency.spec.ts` (6), `phase6-regression.spec.ts` (7). Results: API **31 suites / 639 tests pass**, admin-web 31, typecheck 0 errors, all four workspaces build, integrity script 0 critical violations, E2E script 32/32.

**Not done / still open** – no browser click-through of all 18 scenario steps (API-level script + spot checks only), no load test, no penetration test, no gateway sandbox run, no restore drill, no lint config, compliance not assessed. Highest-priority debt: TD-97, 98, 101, 109–113, 120, 121, 130.

## What exists

- **API (`apps/api`)** – Auth (register/login/refresh rotation/logout/forgot+reset password/OTP-ready), Users, Routes & Cities, Buses/Layouts/Drivers/Conductors, Trips (search + admin CRUD), Seats (lock/unlock/map, admin block/release), Bookings (quote, create, idempotency, my bookings, cancel/cancellation request, PDF ticket, QR verification), Payments (orders, verify, failure, mock checkout, Razorpay webhook, refunds), Admin (dashboard, bookings), Reports (daily/monthly revenue, route-wise, bus occupancy, payments, CSV), Notifications (+ contact form), scheduler.
- **Customer site (`apps/customer-web`)** – Home, results with filters/sort, interactive seat map (decks, single/double berths, statuses, live refresh), passengers (RHF+Zod), mock/Razorpay payment, confirmation (QR + PDF), My Bookings (tabs, details, cancellation request, resume payment), auth (password + OTP, forgot/reset), contact, policies, ticket verification page.
- **Admin (`apps/admin-web`)** – Dashboard, bookings (search by PNR/name, filters, detail, cancel with refund override), trips (create/edit/activate, crew, pricing), seat management (block/release, occupancy), buses, seat-layout builder, routes with boarding/dropping points, drivers/conductors, reports with charts and CSV export.
- **Data** – Seed creates 5 demo buses (one AC sleeper "Coach 01" plus twin night sleepers and twin day seaters so filters/sorting are testable; delete extras in admin if you want a single-bus fleet), both routes, 37 days of trips (-7…+30), ~680 demo bookings, demo customers, coupons.

## Verification performed

- `npm run typecheck` and `npm run build`: all workspaces pass.
- `npm test -w @ipbs/api`: **31 suites / 639 tests pass** (Phase 6 added 44; Phase 5 added 58; Phase 4 added 42; Phase 3 added 32; Phase 2 added 21; Phase 1B added 84 net; Phase 1A added 86; before that 13 suites / 272) (auth, search, seats, concurrency, booking, payments, cancellation, pricing, pricing rules, platform/RBAC, offline bookings, plus `phase0-hardening.spec.ts` with 22 Phase 0 regression tests).
- Phase 0: `tsc --noEmit` clean for api, admin-web, customer-web; `npm run build` builds shared-types, API, customer site and admin site.
- Scripted API flow (login → search → lock → quote → book → pay → ticket → cancel → admin refund → reports/CSV): all checks pass; 8 concurrent lock requests for one seat → exactly 1 winner.
- Both web apps are served and were exercised in the browser during development; the booking flow (search → seats → login → passengers → mock payment → confirmation → cancellation request → admin review) works end to end.

## Bugs found by the test suite and fixed

- Ticket endpoint labelled JSON errors as `application/pdf` (Content-Type now set only on success).
- Concurrent `POST /bookings` with the same `idempotencyKey` returned 409 for the losers (now returns the winning booking).

## Environment notes

- Docker/psql were unavailable on the dev machine, so the DB ran via `npm run db:local` (embedded PostgreSQL). `docker compose up -d postgres` is the documented default.
- Behind a corporate TLS proxy, set `NODE_EXTRA_CA_CERTS` to a valid CA bundle for Prisma engine downloads.
- `apps/api/tsconfig.json` must not enable `incremental` (conflicts with Nest's `deleteOutDir`).

## Not covered / future work

- `PAYMENT_MODE=razorpay`, webhook, OTP login and admin CRUD endpoints lack automated tests (implemented, manually exercised where possible).
- No automated browser (E2E) test suite; front-end unit tests not written (so the Phase 0 frontend changes were verified by typecheck/build only – please click through the customer and admin sites).
- Still open after Phase 0: see [docs/TECHNICAL_DEBT.md](docs/TECHNICAL_DEBT.md) (IST-specific date entry in admin trip form, fixed auth rate limits, 5 high `npm audit` findings, config-uniqueness constraint).
- Real SMS/email/FCM providers (stubs log locally); Google Maps embedding on boarding points (key variable reserved).
- Code-splitting of the web bundles; Prisma 7 migration (`prisma.config.ts`).
