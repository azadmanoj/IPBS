# IPBS – Indore Pune Bus Service

> **Indore to Pune, Comfortably Connected.**

A bus booking platform for IPBS's own fleet on the Indore ⇄ Pune corridor: customer website, admin dashboard and a NestJS REST API with a concurrency-safe seat booking engine. Original branding and implementation.

## Local URLs

| App | URL |
| --- | --- |
| Customer website | http://localhost:5173 |
| Admin dashboard | http://localhost:5174/admin |
| REST API | http://localhost:3000/api/v1 |
| Swagger docs | http://localhost:3000/api/docs |

### Demo accounts (local development only – seeded, never use in production)

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@ipbs.local` | `Admin@12345` |
| Admin (second approver) | `approver@ipbs.local` | `Admin@12345` |
| Customer | `customer@ipbs.local` | `Customer@12345` |

Sensitive changes (configuration, pricing rules, expenses, settlements) need an **independent approver**: propose as `admin@ipbs.local`, approve as `approver@ipbs.local`.

(Values come from `SEED_ADMIN_PASSWORD` / `SEED_CUSTOMER_PASSWORD`. The seed refuses to run when `NODE_ENV=production`.)

### Owners and commercial agreements (backend)

Owner onboarding and commercial agreements are available through the API (Swagger at `/api/docs`; no UI yet). With the servers running, `node scripts/demo-owners.mjs` creates three demo owners through the API. See `DEVELOPMENT_PROGRESS.md` ("Phase 1A") for endpoints, permissions and a manual test script.

### Super Admin dashboard (admin web)

http://localhost:5174/admin – dashboard with date filters, owner / agreement / fleet / configuration / read-only finance screens. Sign in as `admin@ipbs.local` (and `approver@ipbs.local`, the independent approver; both `Admin@12345`, local only). Navigation shows only screens that exist and that your role may use. Walkthrough: `DEVELOPMENT_PROGRESS.md` ("Phase 2").

### Bus Owner dashboard (admin web)

The owner uses the same console at http://localhost:5174/admin, showing only their own data. Local demo logins (created in the dev DB, not by the seed): `owner.sharma@ipbs.local` / `Owner@12345` (Demo Sharma Travels) and `agent.sharma@ipbs.local` / `Agent@12345` (booking agent). To create your own: as `admin@ipbs.local` open *Staff users* → create an account with role *Bus Owner* for an owner; the owner then creates agents / managers under *Staff users*. `BOOKING_AGENT` must be listed in the `staff.owner_assignable_roles` setting (propose in *Configuration*, approve as `approver@ipbs.local`; new databases include it).

Walk-through: *Buses* → register (pending) → platform approves under *Buses* → *Trips* → create → *New booking* (counter sale) → *Trips* → manifest → request cancel / reschedule → platform decides under *Trips → Change requests*.

### Pricing, schedules and booking (admin web + customer web)

- **Pricing** – http://localhost:5174/admin/pricing (needs `pricing.view`). Create a rule as `admin@ipbs.local`, open it → *Simulate fare* to see the full breakdown with and without the rule, then approve it as `approver@ipbs.local`. Editing a live rule creates a new version; the live one keeps applying until the new one is approved. Rules that give order-dependent results at the same priority and scope cannot both be approved. The *Coupons* tab manages discount codes (`WELCOME10` is seeded); *Holidays* feeds the "public holiday" condition.
- **Schedules** – *Trips → Schedules → New schedule* (daily / weekly / custom / one-time). *Preview dates* shows what would be created and why a date cannot be. Existing trips can be duplicated to other dates; platform users can cancel a trip outright (all bookings are refunded).
- **Reserved seats** – on a trip's seat map select free seats, enter who they are for, *Reserve*. They disappear from online sale; the *New booking* screen can still sell them.
- **Customer flow** – http://localhost:5173 → search Indore → Pune → choose seats → passenger details (coupon, refund terms, consent) → mock payment → confirmation and PDF ticket. If the fare changes while the customer is checking out, they are shown the new total and must confirm again.

### Payments, refunds, settlements and financial reports (admin web)

Guide, provider setup, sandbox testing and settlement runbook: [docs/PAYMENTS_AND_SETTLEMENTS.md](docs/PAYMENTS_AND_SETTLEMENTS.md).

- **Payments & refunds** – http://localhost:5174/admin/payments: payments (details, *Re-check with gateway*), refunds, **refund requests** (request as `admin@ipbs.local`, approve as `approver@ipbs.local` – you cannot approve your own request; the amount can never exceed what is still refundable), provider callbacks.
- **Settlements** – *Finance → Settlements → Open*: submit → approve (different user) → *Initiate payout* → *Confirm payout* with the bank reference (a different user than the one who initiated). Only a confirmed payout marks a settlement **Paid**. CSV / Excel statements. Demo owner *Demo Sharma Travels* now has a verified bank account.
- **Reconciliation** – *Finance → Reconciliation*: *Scan now* lists mismatches between payments, bookings, refunds, ledger and settlements; fix, *Re-post missing entries*, request an adjustment (second approver) or waive with a reason.
- **Financial reports** – *Reports → Financial reports*: nine reports, date / owner / route / bus filters, CSV and Excel export (needs `reports.export`).
- **Expense receipts** – *Expenses → paperclip*: attach PDF / JPG / PNG receipts to a draft expense.
- Local callbacks: the mock gateway has a signed webhook (`POST /api/v1/payments/webhook/mock`, see the guide). **Live payments are not enabled** – real Razorpay keys (`rzp_live_…`) are refused unless `PAYMENTS_LIVE_ENABLED=true`.

### Audit, readiness and operations (Phase 6)

Verdict: **ready for staging, not for production** – see [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md). Start with [docs/PHASE_6_AUDIT_REPORT.md](docs/PHASE_6_AUDIT_REPORT.md); then [SECURITY_AUDIT](docs/SECURITY_AUDIT.md), [FINANCIAL_RECONCILIATION](docs/FINANCIAL_RECONCILIATION.md), [DATABASE_INTEGRITY_REPORT](docs/DATABASE_INTEGRITY_REPORT.md), [END_TO_END_TEST_REPORT](docs/END_TO_END_TEST_REPORT.md), [DEPLOYMENT_GUIDE](docs/DEPLOYMENT_GUIDE.md), [BACKUP_AND_RESTORE](docs/BACKUP_AND_RESTORE.md), [LAUNCH_CHECKLIST](docs/LAUNCH_CHECKLIST.md).

```bash
node scripts/e2e-booking-journey.mjs      # scripted booking journey against the LOCAL API (adds labelled E2E-* data)
node scripts/db-integrity-report.mjs      # read-only database checks
node scripts/financial-reconciliation-report.mjs   # read-only ledger/payments/settlements summary
NEW_USER_PASSWORD='…' node scripts/create-platform-user.mjs --email you@example.com --name "You"   # first admin outside development
```

### Commission and financial finalisation (backend)

Commission comes only from the owner's approved agreement (no default rate; a missing agreement is a recoverable `FAILED` posting, never zero). Payment, booking and ledger-finalisation statuses are separate: see `GET /admin/finance/postings`. The 690 demo bookings are marked `LEGACY` and are **not** posted automatically – `GET /admin/finance/reconciliation/legacy` is a read-only dry run. Formulas and the controlled release process: `DEVELOPMENT_PROGRESS.md` ("Phase 1B"). **Do not leave dev servers running against a database whose historical payments are unmarked** – the 10-minute reconcile job would back-post them.

## Monorepo layout

```
apps/
  customer-web/   React 19 + Vite + TS + Tailwind v4 + Redux Toolkit + RHF/Zod (port 5173)
  admin-web/      Separate admin SPA, served under /admin (port 5174)
  api/            NestJS 11 REST API (port 3000)
packages/
  shared-types/   Enums, API envelope types, brand constants (tsup: CJS + ESM)
  prisma/         Prisma schema, migrations, seed
docs/             Architecture notes
scripts/          local-postgres.mjs (Docker-free DB), dev-all.mjs
```

## Prerequisites

Node.js ≥ 20, npm ≥ 10, PostgreSQL 16+ (Docker **or** the bundled Docker-free helper).

## Quick start

```bash
cp .env.example .env            # set strong JWT secrets / DB password
npm install

# 1. Database (choose one)
docker compose up -d postgres   # recommended
# npm run db:local              # Docker-free alternative (embedded PostgreSQL; keep it running)

# 2. Schema + demo data
npm run db:generate
npm run db:deploy               # apply migrations
npm run db:seed                 # demo fleet, routes, trips (-7…+30 days), bookings, accounts

# 3. Run everything
npm run build -w @ipbs/shared-types
npm run dev:all                 # API + customer site + admin, one terminal
# or individually: npm run dev:api | dev:web | dev:admin
```

## Testing the complete booking flow (mock payments)

1. Open http://localhost:5173, search **Indore → Pune** for any upcoming date.
2. Filter/sort results, click **View Seats**, pick seats (lower/upper sleeper decks, single/double berths).
3. Sign in (`customer@ipbs.local`) – seats are **held for 10 minutes** once you continue.
4. Fill passenger details (coupons `WELCOME10`, `FLAT100` work), proceed to payment.
5. Payment runs in **mock mode**: choose *Pay successfully* or *Simulate failure* (retry allowed until the hold expires).
6. See the confirmation with PNR + QR code, download the PDF ticket, review it under **My Bookings**, and request a cancellation.
7. In the admin dashboard, open **Bookings → Cancel requested**, approve (refund per policy or custom %), and watch the seats become available again under **Trips → Seats**.

## Payments

- `PAYMENT_MODE=mock` (default; blocked when `NODE_ENV=production`): the backend creates a mock order and the checkout is simulated. Signatures are still HMAC-verified server-side using a private derived secret.
- `PAYMENT_MODE=razorpay`: set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`. Orders are created by the backend, the checkout signature **and** the captured amount are verified server-side, and `POST /api/v1/payments/webhook/razorpay` (signature-verified) confirms bookings idempotently. Point the Razorpay webhook at that URL for `payment.captured` / `payment.failed`.
- Webhooks are generic: `POST /api/v1/payments/webhook/:provider` (`razorpay`, `mock`). Each event is stored once (replays are no-ops) and the captured amount must equal the server-side total. Payments whose callback was lost are re-checked with the gateway every 5 minutes. `PAYMENTS_LIVE_ENABLED=true` is required before live (`rzp_live_…`) keys are accepted; sandbox keys (`rzp_test_…`) work without it.
- The client never decides success or totals – fares are recomputed on the server from seat prices, tax and fee settings.

## Booking engine guarantees

- Selecting seats creates a temporary lock (`SEAT_LOCK_MINUTES`, default 10) via a single conditional `UPDATE` – exactly one of N concurrent requests wins a seat.
- Booking creation re-validates the hold, recomputes totals, and is idempotent (`idempotencyKey`).
- Confirmation happens only after verified payment, under a row lock on the booking (`FOR UPDATE`); repeats/webhooks are no-ops. If seats were lost after payment, the booking expires and a full refund is issued.
- A minute-interval job frees expired holds, expires unpaid bookings and marks finished journeys completed.

## Environment variables

See [.env.example](.env.example). Groups: database, API/CORS/throttling, JWT (access + rotating refresh), booking (`SEAT_LOCK_MINUTES`, `MAX_SEATS_PER_BOOKING`, `TAX_PERCENT`, `CONVENIENCE_FEE`), payments, optional FCM/OTP/Google Maps, frontend (`VITE_*`). Config is validated at start-up. **Never commit `.env`.**

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev:all` | Start API + both web apps |
| `npm run typecheck` | Type-check every workspace |
| `npm run build` | Build everything |
| `npm test -w @ipbs/api` | 121 API integration tests (uses a separate `ipbs_test` database) |
| `npm run db:migrate` / `db:deploy` / `db:reset` / `db:seed` | Database lifecycle |

## API conventions

- URI versioning `/api/v1`; success `{ success: true, data, meta? }`; error `{ success: false, error: { statusCode, code, message, details? } }`.
- JWT access tokens (15 min) + rotating refresh tokens (reuse detection); RBAC via `ADMIN` / `CUSTOMER` roles; rate limiting; Helmet; validated DTOs.
- OTP login is architecture-ready (`/auth/otp/*`, SMS stub logs to console); FCM push is stubbed behind `FCM_ENABLED`.

See [DEVELOPMENT_PROGRESS.md](DEVELOPMENT_PROGRESS.md) and [docs/architecture.md](docs/architecture.md).
