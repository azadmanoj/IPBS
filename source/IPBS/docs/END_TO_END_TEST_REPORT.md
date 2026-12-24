# IPBS – End-to-end test report (Phase 6)

Date: 2026-12-23 · Environment: local development (API :3000, customer :5173, admin :5174), mock payments, demo data. **Be precise about what ran:** the journey below was executed **through the same HTTP endpoints the web apps call** by `scripts/e2e-booking-journey.mjs`; the browser was used for spot checks of specific screens, not to click through all 18 steps. Where a step was not executed in a browser it is marked.

## 1. Scripted journey – `node scripts/e2e-booking-journey.mjs` (executed, 32/32 checks passed)

The script adds an `E2E-<timestamp>` owner each run (additive only; it never edits existing records) and refuses to run against a non-local API.

| # | Requested scenario step | Executed as | Result |
|---|---|---|---|
| 1 | Register bus owner | `POST /admin/owners` + documents uploaded and verified + submit | PASS |
| 2 | Independent approval | Submitter tries to approve own owner → **403**; a different approver → ACTIVE | PASS |
| 3 | Agreement + approval | Draft (10% of ticket fare, weekly, hold 0 days), submit; self-approval → **403**; second person approves. Back-dating refused (`BACKDATING_NOT_ALLOWED`) | PASS |
| 4 | Register and approve bus | Created by platform staff → APPROVED (owner-registered buses go through approval – `phase3-fleet-trips.spec`) | PASS |
| 5 | Create route | Existing Indore→Pune and Pune→Indore routes with boarding/dropping points verified (creating a *new* route was not part of this run) | PASS (verified, not re-created) |
| 6 | Create trip | `POST /admin/trips`; an overlapping trip on the same bus → **409 BUS_CONFLICT** | PASS |
| 7 | Create pricing rule + approval | Owner-scoped +10% rule created PENDING; author approval → **403**; independent approval → APPROVED | PASS |
| 8 | Customer search | `GET /trips/search` finds the new trip | PASS |
| 9 | Seat selection | Seat map; lock; a second customer cannot lock the same seat (**409**) | PASS |
| 10 | Quote | Base 2 × ₹800 + 10% = ₹1,760; GST ₹88; fee ₹20; total ₹1,868; rule name shown | PASS |
| 11 | Booking | A stale displayed total → **409 PRICE_CHANGED**; correct total → booking PENDING | PASS |
| 12 | Mock payment | Creating the order alone leaves it PENDING; mock success → CONFIRMED; repeat confirmation is harmless | PASS |
| 13 | Ticket | `GET /bookings/:id/ticket` → valid PDF (`%PDF`, ~7 kB) | PASS |
| 14 | Commission + ledger | `TICKET_FARE 1760`, `COMMISSION −176`; second booking ₹1,650 / ₹165 | PASS |
| 15 | Owner sees booking / isolation | Another owner: profile **403**, booking **403**, ledger query **403 OWNER_ISOLATION** | PASS |
| 16 | Cancel + refund | Customer request → CANCELLATION_REQUESTED; staff cancel → CANCELLED; refund ₹1,681.20 (configured 90% slab) PROCESSED; ledger `REFUND_FARE −1584`, `COMMISSION_REVERSAL +158.40` | PASS |
| 17 | Settlement | Proceeds of a trip that has not run are not settleable (`NOTHING_TO_SETTLE`); owner balance ₹1,643.40 all *on hold* | PASS |
| 18 | Reconciliation | Reconciliation summary balanced, no unbalanced transactions | PASS |

The **full settlement → approval → payout → PAID** path cannot be run for a future trip, by design. It is covered by `settlements-phase5.spec` and by the pre-existing demo owner's PAID settlement (₹4,538.09, UTR `UTR20261223001`).

## 2. Browser spot checks (executed)

| Screen | Result |
|---|---|
| Customer `/buses?from=Indore&to=Pune&date=…` (after route-level code splitting) | Loads, lists buses including the E2E trips with from-prices |
| Customer `/bus/:tripId/seats` | Seat map renders (lower/upper deck, legend, held/booked states, 10-minute hold notice, running total) |
| Admin `/admin/` as Bus Owner (Demo Sharma) | Dashboard loads with real figures: bookings, cancellations, refunds, occupancy, ledger totals, settlement history (PAID ₹4,538.09), trend chart, upcoming trips, routes. Owner sees only Sharma's buses |

## 3. Not executed in a browser (planned only)

Registration → payment → ticket as a customer through the UI in this session; the admin approval screens; mobile viewport / responsive layout; keyboard-only and screen-reader accessibility pass; cross-browser (only Chromium-family automation was available); session-expiry UX; duplicate-submit behaviour of each button. Phase 2–5 browser smoke tests did cover most admin screens earlier; re-run them in staging (checklist in `LAUNCH_CHECKLIST.md`). TD-126 tracks adding a Playwright suite.

## 4. Automated test results (executed)

| Suite | Result |
|---|---|
| API (`npx jest`, 31 suites) | **639 passed / 639** (595 before Phase 6 + 44 new) |
| Phase 6 new suites | `phase6-security` 31, `phase6-concurrency` 6, `phase6-regression` 7 |
| Admin-web (`vitest run`) | 31 passed (4 files) |
| `npm run typecheck` (all workspaces) | 0 errors |
| `npm run build` (shared-types, API, customer-web, admin-web) | success |

Known noise: during the API run, background finance listeners log a Prisma error when a spec resets the database while posting is in flight (TD-129); no test fails because of it.

## 5. What the new tests prove (defect → test)

- Trip/driver/bus double-booking race: 6 tests (4 fail if the fix is removed).
- Refresh-token rotation, reset-token and OTP single use under concurrency; login timing; headers/CORS/errors; 413 handling; production env validation; Swagger gate; health probes; all 309 routes authorised.
- Failed counter-refund can be settled once (concurrent attempts → exactly one 200), refuses to exceed the refundable amount, still refuses PROCESSED refunds.
- Provider outage (e-mail/SMS/WhatsApp adapter throws) never breaks a business flow.

## 6. Coverage of the other requested test areas

Concurrent seat selection, expired locks, price changes, coupons, overnight trips, cancellation/refund policy, owner isolation, duplicate callbacks, delayed confirmation, partial refunds, concurrent settlements, rounding and ledger reconciliation are covered by the Phase 1B–5 suites that were re-run in full above (`concurrency`, `seats`, `phase4-*`, `cancellation`, `payments-phase5`, `settlements-phase5`, `reports-reconciliation-phase5`, `phase3-isolation`, `commission`, `finalization`). **Not executed:** load/stress tests beyond the single-user latency probe; soak test; failover; real-gateway sandbox (no sandbox keys configured).
