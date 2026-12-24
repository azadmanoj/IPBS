# IPBS – Database Architecture

PostgreSQL 16-compatible, Prisma 6.19 (`packages/prisma/prisma/schema.prisma`, 55 models, 5 migrations). Reviewed 2026-12-22; no schema changes were made for this document.

## 1. Domain map

```
Identity & access     Role, User, Permission, RolePermission, RefreshToken, PasswordResetToken, OtpCode
Configuration         PlatformConfiguration, ConfigurationVersion
Tenancy / owners      BusOwner, OwnerContact, OwnerBankAccount, OwnerDocument, OwnerStaff
Commercial            OwnerAgreement, AgreementVersion, AgreementComponent
Network               City, Route, BoardingPoint, DroppingPoint
Fleet                 SeatLayout, BusSeat, Bus, BusDocument, MaintenanceSchedule, Driver, Conductor
Operations            Trip, TripSeat, TripAssignment
Booking               Booking, Passenger, BookingPriceSnapshot, Coupon, Payment, Refund, Notification
Pricing               PricingRule, PricingRuleCondition, PricingRuleAction, Holiday
Finance               FinancialTransaction, FinancialTransactionLine, OwnerLedger, OwnerSettlement,
                      SettlementLedgerLink, ExpenseCategory, Expense
Platform services     AuditLog, IntegrationProvider, NotificationTemplate
```

Domains talk through ids and in-process events (`booking.confirmed`, `booking.cancelled`, `refund.processed`, `payment.recorded`, `agreement.activated`), not through shared mutable tables: Finance reads bookings/payments but bookings never import Finance.

## 2. Requested model → existing model (no duplicates created)

| Requested | Implementation | Note |
|---|---|---|
| PlatformConfiguration / ConfigurationVersion | same | scope = GLOBAL/OWNER/ROUTE/BUS/TRIP |
| OwnerConfiguration | `PlatformConfiguration` with `scopeType=OWNER` | no separate table by design |
| OwnerAgreement / AgreementVersion | same + `AgreementComponent` | components give hybrid agreements |
| PricingRule / Condition / Action | same | |
| BusOwner, OwnerStaff | same (+ `OwnerContact`, `OwnerBankAccount`, `OwnerDocument`) | |
| CustomRole / Permission / RolePermission | `Role` (`isSystem`, `scope`) / `Permission` / `RolePermission` | |
| Bus / BusLayout / BusSeat | `Bus` / `SeatLayout` / `BusSeat` | |
| Route / RoutePoint | `Route` / `BoardingPoint` + `DroppingPoint` | pickup/drop split kept for existing code |
| Trip / TripAssignment | same | |
| Booking / BookingPriceSnapshot / Payment / Refund | same | |
| Expense / ExpenseCategory | same | categories are rows (custom ones without code change) |
| FinancialTransaction / OwnerLedger / OwnerSettlement | same (+ `FinancialTransactionLine`, `SettlementLedgerLink`) | |
| AuditLog / IntegrationProvider / NotificationTemplate | same | |

## 2a. Phase 1A additions (owners & agreements) – 2026-12-22

Verified against the schema before changing it: `BusOwner`, `OwnerContact`, `OwnerBankAccount`, `OwnerDocument`, `OwnerStaff`, `OwnerAgreement`, `AgreementVersion` and `AgreementComponent` already existed and were **extended, not duplicated**. Three tables are new.

**Migrations** (both additive; applied to dev after a cold backup, and rehearsed on the test DB by the suite's `migrate deploy`):
1. `20261222100142_owner_status_values` – `ALTER TYPE "OwnerStatus" ADD VALUE` ×4. Split out because PostgreSQL cannot use a new enum value in the transaction that adds it.
2. `20261222100143_owners_agreements` – new enums, columns, tables, indexes, FKs; moves legacy `PENDING_VERIFICATION` rows to `PENDING_APPROVAL`; sets `BusOwner.status` default to `DRAFT`; back-fills one `OwnerStatusHistory` row per existing owner; adds CHECK constraints.

**Enums.** `OwnerStatus` = `DRAFT, PENDING_APPROVAL, ACTIVE, REJECTED, SUSPENDED, INACTIVE` plus the **deprecated** legacy values `PENDING_VERIFICATION` and `TERMINATED` (Postgres cannot drop enum values safely; the application treats `TERMINATED` like `INACTIVE` for sign-in/bus checks). New: `AgreementScope {OWNER, ROUTE, BUS, TRIP}`, `OwnerChangeKind {PROFILE_SENSITIVE, BANK_ACCOUNT_ADD}`. `AgreementStatus` already matched the requested lifecycle.

**`BusOwner` (new columns).** `contactPerson`, `postalCode`, `operatingLocations text[]`, `panEnc/panLast4`, `gstinEnc/gstinLast4` (AES-256-GCM; only the last four characters in clear for masking), `internalNotes` (platform-only), `createdBy/updatedBy/submittedBy/approvedBy/suspendedByUserId`, `submittedAt`, `approvedAt`, `rejectedAt`, `rejectionReason`. Mapping of the requested fields: owner name = `legalName`, business name = `displayName`, contact = `contactPerson/email/phone` (+ `OwnerContact` rows), operating locations = `operatingLocations`, bank/settlement = `OwnerBankAccount` + agreement `settlementTerms`, KYC = `OwnerDocument` + `verificationStatus`.

**New tables.**
- `OwnerStatusHistory(ownerId, fromStatus, toStatus, action, reason, actorUserId, createdAt)` – approval/status history; FK `RESTRICT`.
- `OwnerChangeRequest(ownerId, kind, status ApprovalStatus, payloadEnc, summary, reason, requestedBy, decidedBy, decidedAt, decisionNote)` – sensitive changes awaiting an independent approver. The requested values are **encrypted JSON**; `summary` is a masked, displayable description.
- `AgreementDocument(agreementId, versionId?, type, fileName, mimeType, sizeBytes, storagePath, uploadedBy)` – supporting documents; the path is private to the server.

**Agreement columns.** `OwnerAgreement`: `description`, `scopeType` (default `OWNER`, back-fills existing rows), `routeId/busId/tripId` (FK `RESTRICT`), `createdBy`, `terminatedAt/By/Reason`. `AgreementVersion`: `submittedBy/At`, `rejectedBy/At/Reason`. `AgreementComponent`: `description`. Agreement name = `OwnerAgreement.title`.

**Constraints (DB-level, also enforced when the API is bypassed – tested).**
- `OwnerAgreement_scope_consistent`: the id column matching `scopeType` is set and the other two are null.
- `AgreementVersion_effective_window`: `effectiveTo IS NULL OR effectiveTo > effectiveFrom`.
- `AgreementComponent_rate_range` (0–100), `_amounts_non_negative`, `_min_le_max`.
- Indexes: `(ownerId, scopeType)`, `routeId`, `busId`, `tripId` on agreements; `(ownerId, createdAt)` on history; `(ownerId, status)` on change requests; `createdAt` on owners.

**Overlap protection – and a known gap.** Two approved versions of the *same owner and exact scope* must not overlap in time. The embedded development Postgres ships without `btree_gist`, so a GiST exclusion constraint was not possible; approval instead runs in a transaction holding `pg_advisory_xact_lock(hashtextextended('agreements:<ownerId>'))` and checks for overlaps (a concurrency test fires two simultaneous approvals and expects exactly one winner). A real exclusion constraint (`EXCLUDE USING gist`) remains a hardening item for production Postgres (TD-29).

**Agreement resolution rules** (`AgreementResolutionService`). A version is a candidate when its status is `ACTIVE`, `effectiveFrom <= at < effectiveTo` (end exclusive) and its agreement belongs to the owner and matches the context: `OWNER` always, `ROUTE` if the route matches, `BUS` if the bus matches, `TRIP` if the trip matches. Specificity `TRIP(4) > BUS(3) > ROUTE(2) > OWNER(1)`, mirroring configuration precedence. The most specific level with a candidate decides; **more than one candidate at that level → `422 AGREEMENT_AMBIGUOUS`** (lists them, no tie-break); **no candidate → `409 NO_ACTIVE_AGREEMENT`** (never a default or zero). A trip supplies owner/bus/route itself. Agreement-level status is not consulted – termination/expiry close the *version* windows.

**Versioning.** Terms of an approved version are never edited. A change is a new version (`max+1`) that must start after every earlier approved version; on approval the previous version's `effectiveTo` is set to the new version's `effectiveFrom` (closing the window is the only mutation of history, and is audited). Terminated agreements keep all versions; open versions are withdrawn (`TERMINATED`).

**Sensitive data classification.** PAN, GSTIN, bank account numbers, change-request payloads: encrypted columns, masked output, audited reveal. Owner/agreement documents: private storage, authenticated + owner-isolated + audited download. Internal notes: platform-only. Audit entries never contain plaintext PAN/GSTIN/account numbers (tested).

## 2b. Phase 1B additions (financial finalisation) – 2026-12-22

One additive migration, `20261222121837_financial_finalization` (applied to dev after a cold backup; the suite's `migrate deploy` rehearses it on the test DB). No existing table, column, ledger row or booking/payment status was changed.

**Enums.** `FinancialPostingKind` = `COLLECTION, REFUND, PROFIT_SHARE`. `FinancialPostingStatus` = `PENDING, POSTED, FAILED, NOT_APPLICABLE, LEGACY`.

**`FinancialPosting`** – one row per money event that has to be finalised in the ledger; deliberately separate from `Booking.status` and `Payment.status`.

| Column | Meaning |
|---|---|
| `sourceKey` (UNIQUE) | stable event identity: `payment:<id>:collection`, `refund:<id>`, `profit-share:<versionId>:<componentId>:<period>` – the idempotency anchor, in addition to `FinancialTransaction.idempotencyKey` |
| `kind`, `status` | what is finalised and where it stands |
| `ownerId`, `bookingId`, `paymentId`, `refundId` | nullable FKs (`ON DELETE SET NULL`); `ownerId` drives owner isolation of the API |
| `transactionId` | the posted ledger transaction (no FK: ledger rows are immutable and referenced by id only) |
| `failureCode`, `failureMessage`, `attempts`, `lastAttemptAt`, `nextRetryAt` | the recoverable exception: `NO_ACTIVE_AGREEMENT`, `AGREEMENT_AMBIGUOUS`, `AGREEMENT_CURRENCY_MISMATCH`, `COMMISSION_NOT_CALCULABLE`, `PROFIT_EXPENSES_PENDING`, `UNEXPECTED_ERROR` …; back-off 1, 2, 4 … 360 minutes |
| `postedAt`, `note` | completion time; human-readable explanation (e.g. why `NOT_APPLICABLE`, who released a legacy record) |

Indexes: `sourceKey` (unique), `(status, nextRetryAt)` for the retry scan, `(ownerId, status)`, `bookingId`, `paymentId`, `refundId`.

**Status rules.** `PENDING` → `POSTED` (ledger transaction exists) · `FAILED` (retry by schedule or `POST /admin/finance/postings/:id/retry`) · `NOT_APPLICABLE` (nothing to allocate to an owner, a loss or an explicit 0 % profit share) · `LEGACY` (historical event that predates finalisation tracking: never posted automatically, only through the confirmed per-owner release). A refund of a `LEGACY` payment is `LEGACY` too.

**Data step of the migration.** Inserts `LEGACY` markers for every existing paid collection and processed refund that has no ledger transaction (dev: 690 + 52). It creates **no** ledger entry and invents no agreement.

**Ledger snapshot contract** (`FinancialTransaction.snapshot` of a `TICKET_COLLECTION`): `agreement {agreementId, versionId}`, `components` (paise split used for the postings), `fare`, `paymentShare`, `commissionResult` (lines with rate, basis, base amount, raw amount, min/max applied, tax parts, refund treatment, plus the calculator `snapshot`: calculator version and rounding, agreement id/version/scope/dates/currency, all inputs, bases in paise, settlement terms, excluded components, tax rules used). Refunds read this stored snapshot – never the current agreement – and store `commissionReversal` and `reversed` amounts so later refunds are capped at what is still unreturned.

**Posting model (accounts used).** Collection: debit `CUSTOMER_COLLECTIONS`; credit `OWNER_PAYABLE` (fare), `TAX_PAYABLE`, `PLATFORM_REVENUE` (convenience fee, commission); commission and tax on commission are debited from `OWNER_PAYABLE`; gateway charge to `GATEWAY_FEES`. Refund: the mirrored `…_REVERSAL` lines. Fees: `REGISTRATION_FEE`, `SUBSCRIPTION_FEE`, `PROFIT_SHARE` (kind `PLATFORM_COMMISSION`) debit `OWNER_PAYABLE`, credit `PLATFORM_REVENUE` and `TAX_PAYABLE`. Every transaction must balance in paise; owner postings take a per-owner advisory lock; the unique `idempotencyKey` makes concurrent/retried posting safe.

**Known gaps.** No FK from `transactionId` (by design), no retention policy for `FinancialPosting` (TD-70), profit-share revenue attribution reads JSON/memo text in SQL (TD-67).

## 2c. Phase 2 – no schema change (2026-12-23)

Phase 2 added **no migration and no table**. New read models are SQL / Prisma aggregates over existing tables:

- **Dashboard overview** (`GET /admin/dashboard/overview`): bookings and cancellations from `Booking` (`confirmedAt` / `cancelledAt`, business timezone, bucketed by day or month); refunds from `Refund.processedAt`; seat metrics from `Trip` + `TripSeat` (journey date and "from now"); ledger metrics from `FinancialTransaction` + `FinancialTransactionLine` classified by account and memo tag, netted over debits and credits so reversals cancel correctly; "not in the ledger" from `Payment` / `Refund` left-joined to `FinancialPosting`; owner payable from `LedgerQueryService.balances` (latest `OwnerLedger.balanceAfter` per owner); pending approvals from `BusOwner`, `OwnerChangeRequest`, `AgreementVersion`, `OwnerSettlement`, `Expense`, `ConfigurationVersion`, `Booking` and `FinancialPosting`. Owner users are forced to their own `ownerId` in every query.
- **Commission summary**: ledger lines grouped by owner and by the agreement id stored in the transaction snapshot.
- **Agreement activity**: `AuditLog` rows for the agreement, its versions and its documents.

Known cost / gaps (TD-73, TD-74): `Booking(confirmedAt)`, `Payment(paidAt)` and `Refund(processedAt)` have no index; memo tags and snapshot JSON paths are used as classification keys.

## 2d. Phase 3 additions (bus owner dashboard) – 2026-12-23

One additive migration, `20261223050935_bus_approval_trip_changes`. No existing booking, payment or ledger row is touched.

| Change | Detail |
|---|---|
| `enum BusApprovalStatus` | `PENDING_APPROVAL`, `APPROVED`, `REJECTED` |
| `Bus` + `approvalStatus` (default `PENDING_APPROVAL`), `approvedByUserId`, `approvedAt`, `rejectionReason`, `createdByUserId` | Bus approval is independent of owner approval. **Backfill: every existing bus is set to `APPROVED`** so demo and customer flows keep working. Index on `approvalStatus`. A bus can run trips only when `APPROVED` and `isActive` (`operational`). |
| `BusDocument` + `status` (`VerificationStatus`, default `PENDING`), `reviewedByUserId`, `reviewedAt`, `rejectionReason` | Owners submit documents, the platform verifies. Backfill: existing documents `VERIFIED`. An owner edit resets a document to `PENDING`. |
| `enum TripChangeKind` | `CANCEL`, `RESCHEDULE` |
| `model TripChangeRequest` | `tripId`, `ownerId`, `kind`, `status` (`ApprovalStatus`), `newDepartureTime/newArrivalTime`, `reason`, `requestedByUserId`, `decidedByUserId`, `decidedAt`, `decisionNote`. Relations on `Trip.changeRequests` and `BusOwner.tripChangeRequests`. |

Not a schema change: new permissions (`buses.approve`, `trips.approve`, `passengers.view`, `bookings.view_all`) and the `BOOKING_AGENT` system role are rows in `Permission` / `Role` / `RolePermission`, created by the bootstrap sync. `bookings.view_all` is granted at introduction to every role that already held `bookings.view`, so custom roles lose nothing.

Isolation: every new table carries `ownerId`; every read/write goes through `ownerFilter` / `assertOwnerAccess`, with the owner taken from the authenticated account.

Manual refunds: a refund of a counter-recorded payment (`Payment.provider = 'offline'`) is created `PENDING` (there is no gateway) and moved to `PROCESSED` by `POST /admin/refunds/:id/settle-manual`; that emits `refund.processed`, which posts the ledger reversal as for any other refund. No schema change.

## 2e. Phase 4 additions (pricing, scheduling, seat inventory) – 2026-12-23

One additive migration, `20261223061051_phase4_pricing_scheduling` (dev DB backed up first). No booking, payment or ledger row is touched.

| Change | Detail |
|---|---|
| `PricingRule` + `version` (default 1), `rootRuleId`, `supersedesId` (self FK), `supersededAt` | **Versioning.** Editing an APPROVED rule inserts version n+1 (`PENDING`, `supersedesId` = the live version, same `rootRuleId`) and never overwrites the live row. On approval the predecessor gets `supersededAt` and `effectiveTo` = just before the new version's start (immediately when it has none). History is kept forever. Index on `rootRuleId`; CHECK `version >= 1`. |
| `Coupon` + `perUserLimit`, `routeId` (FK), `createdByUserId` | Per-customer limit and route scope. Limits count live redemptions (confirmed, completed, cancellation-requested and un-expired pending bookings), so cancelled / expired / failed bookings free the use. CHECK `perUserLimit >= 1`. |
| `enum TripSeatStatus` + `RESERVED`; `TripSeat` + `reservedFor`, `reservedUntil` | Seats held back for a named party; staff-sale only; lapse by themselves at `reservedUntil`. |
| `enum ScheduleKind` (ONCE, DAILY, WEEKLY, CUSTOM), `enum ScheduleStatus` | |
| `model TripSchedule` | Pattern only: `kind`, `startDate`, `endDate`, `daysOfWeek[]`, `customDates[]`, `departureLocal` ("HH:mm"), `durationMinutes`, `timezone` (snapshot), fares, crew, `status`, `generatedThrough`. CHECKs: duration > 0, `departureLocal` format. |
| `Trip` + `scheduleId` (FK, nullable) | Generated trips are ordinary `Trip` rows with their own `TripSeat` inventory and fares; they survive the deletion of nothing (`ON DELETE SET NULL`). |

New configuration keys (no schema): `fleet.schedule_max_horizon_days` (how far ahead a schedule generates), `fleet.schedule_max_trips_per_run`.

Fare snapshot (unchanged, relied on): `BookingPriceSnapshot` stores per-seat prices, the rules applied (name, priority), discount, taxes, fee and the configuration values used; the ledger transaction snapshot stores the agreement id / version. Later rule, coupon or agreement edits never change a stored booking.

## 2f. Phase 5 additions (payments, payouts, reconciliation) – 2026-12-23

One additive migration, `20261223070500_phase5_payments_settlements` (dev DB cold-backed-up first). No booking, payment, refund, ledger or settlement row is changed (new columns are nullable / defaulted; the two new `SettlementStatus` values are unused by existing rows).

| Change | Detail |
|---|---|
| `PaymentWebhookEvent` | One row per provider callback: `provider`, `eventId` (**unique together**), `eventType`, `payloadHash`, `status` (RECEIVED / PROCESSED / IGNORED / FAILED), `attempts`, `error`, `paymentId`, `refundId`. Replay protection and an operational feed. No raw payload is stored (only its hash) |
| `Refund` + `idempotencyKey` (unique), `failureReason`, `lastCheckedAt` | `auto:<paymentId>` for automatic refunds, `request:<id>` for approved requests. The refundable amount is `Payment.amount − Σ(PENDING + PROCESSED refunds)`, checked under `SELECT … FOR UPDATE` on the payment |
| `Payment` + `lastCheckedAt`, `checkAttempts` | Gateway re-check bookkeeping for delayed confirmation |
| `RefundRequest` | `bookingId`, `paymentId`, `ownerId`, `amount` (CHECK > 0), `reason`, `status` (PENDING_APPROVAL → PROCESSED / FAILED / REJECTED / CANCELLED), requester / decider, `refundId` (unique). `PROCESSED` = approved and the refund was created; the refund's own status is on `Refund` |
| `SettlementPayout` | `settlementId`, `amount` (CHECK > 0), `status` (INITIATED / CONFIRMED / FAILED / REVERSED), `method`, `reference` (**unique**, bank UTR), masked `bankSnapshot`, initiator / confirmer, `transactionId` (unique → the `SETTLEMENT_PAYOUT` ledger transaction). **CHECK:** a CONFIRMED or REVERSED payout has a reference and a ledger transaction. **Partial unique index:** at most one INITIATED / CONFIRMED payout per settlement |
| `enum SettlementStatus` + `PAYOUT_PENDING`, `REVERSED` | PAID only through a CONFIRMED payout; REVERSED when the bank returns it |
| `ExpenseReceipt` | `expenseId` (cascade), `ownerId`, `fileName`, `mimeType`, `sizeBytes`, `sha256`, private `storagePath` (never returned by the API), uploader |
| `ReconciliationException` | `fingerprint` (**unique**: kind + subject), `kind`, `severity`, subject ids, expected / actual amount, `status` (OPEN / ADJUSTMENT_PENDING / RESOLVED / WAIVED), first / last seen, resolver and note, `autoResolved` |
| `AdjustmentRequest` | Maker-checker wrapper for `PostingService.postAdjustment`: owner, direction (CHECK CREDIT_OWNER / DEBIT_OWNER), amount (CHECK > 0), reason, status (PENDING_APPROVAL → POSTED / REJECTED), requester / decider, `transactionId` (unique), optional `exceptionId` |

**Ledger rules unchanged:** nothing finalised is edited. A paid-out settlement's bank return is a *new* balanced `REVERSAL` transaction plus an owner-ledger entry typed `PAYOUT_REVERSAL` (unsettled, so the next settlement includes it); `SettlementLedgerLink.ledgerEntryId` stays unique, so an entry is never settled twice.

New configuration keys (no schema): `payment.recheck_after_minutes`, `payment.recheck_window_hours`, `payment.refund_pending_alert_hours`, `settlement.payout_methods`, `finance.expense_receipts_required`, `finance.expense_receipt_threshold`, `finance.expense_receipt_max_files`, `finance.direct_adjustments_enabled`. New environment flag: `PAYMENTS_LIVE_ENABLED` (default off).

## 3. Tenancy model

- **Tenant = `BusOwner`.** The pre-existing IPBS-operated fleet was backfilled into the owner `IPBS-PLATFORM` (`isPlatformOwned = true`).
- `ownerId` is `NOT NULL` + FK + index on: `Bus`, `Driver`, `Conductor`, `Trip`, `Booking`, `SeatLayout`, `Expense`, `OwnerSettlement`, `OwnerLedger`.
  Nullable (null = platform-wide): `Coupon`, `PricingRule`, `ExpenseCategory`, `NotificationTemplate`, `FinancialTransaction`, `AuditLog`.
- Denormalised `Booking.ownerId` and `Trip.ownerId` are copied from the bus at creation so list queries filter on an indexed column (`@@index([ownerId, status])`, `@@index([ownerId, journeyDate])`) without joins.
- Staff login: `User` → `OwnerStaff` (1:1, `userId` unique) → `Role(scope=OWNER)`. Application code resolves `ownerId` from `OwnerStaff` for every request (never from the JWT) and forces it into queries (`ownerFilter`, `assertOwnerAccess`).
- **Gap:** isolation is enforced in application code only. Consider PostgreSQL Row-Level Security (RLS) with `SET LOCAL app.owner_id` as defence-in-depth (Technical Debt TD-07).

## 4. Configuration storage

`PlatformConfiguration(key, scopeType, scopeId, value Json?, inherit, isActive, effectiveFrom, effectiveTo, allowOverride, currentVersion, category)` + `ConfigurationVersion` (immutable history: value, status `PENDING/APPROVED/REJECTED/APPLIED`, maker, checker, reason, timestamps).
Typed catalog and validation live in code (`config-catalog.ts`, zod); only values live in the DB.

Findings:
- **DB-1 (Medium):** unique index `(key, scopeType, scopeId, effectiveFrom)` does not prevent duplicate **GLOBAL** rows because `scopeId` is NULL (NULLs are distinct in Postgres). Add a partial unique index `WHERE "scopeId" IS NULL` or use `NULLS NOT DISTINCT` (PG15+). The engine guards in code but a race could still insert twice.
- **DB-2 (Low):** `value` JSON is validated by the app only; no CHECK on `scopeId` presence per `scopeType`.

## 5. Finance storage (auditable ledger)

- `FinancialTransaction` (header: `kind`, `idempotencyKey` UNIQUE, `ownerId`, `busId`, `tripId`, `bookingId`, `paymentId`, `refundId`, `reversalOfId` UNIQUE, `snapshot` JSON with the commission result, pricing, tax and agreement version used) + `FinancialTransactionLine` (double entry: `account`, `direction`, `amount`, `memo`). Lines of one transaction must sum DR = CR (enforced in `LedgerService`).
- `OwnerLedger` – running per-owner payable with `balanceAfter`, `availableOn` (settlement hold) and a link table `SettlementLedgerLink` that prevents one ledger row being settled twice.
- **Immutability:** trigger `ipbs_forbid_mutation` on `FinancialTransaction`, `FinancialTransactionLine`, `OwnerLedger`, `AuditLog` rejects UPDATE/DELETE. Corrections are reversals (`reversalOfId`) and adjustments.
- **Finalisation tracking (Phase 1B):** `FinancialPosting` records the outcome per money event (see §2b); the commission snapshot now holds the real agreement version.
- Owner-level serialisation: `LedgerService.lockOwner()` takes an advisory/row lock in sorted owner order so concurrent postings keep `balanceAfter` consistent.
- Money is `Decimal(10,2)` on booking/payment tables and `Decimal(14,2)` on finance tables; code computes in integer paise (`toPaise/fromPaise`) – no `Float` columns exist.

Findings:
- **DB-3 (Medium):** `Decimal(10,2)` assumes a 2-decimal currency; multi-currency (JPY 0, KWD 3 decimals) needs a currency-aware minor-unit helper and ideally storing `minorUnits BigInt` + `currency` on ledger lines.
- **DB-4 (Medium):** no table for FX rates / per-owner currency; `Booking.currency` exists but payments/ledgers assume one platform currency.
- **DB-5 (Low):** ledger tables will be the largest; plan monthly range partitioning by `occurredAt` and a `(ownerId, occurredAt)` covering index (exists) before >50 M rows.
- **DB-6 (Medium):** no chart-of-accounts table – account names (`CUSTOMER_COLLECTIONS`, `OWNER_PAYABLE`, `PLATFORM_REVENUE`, `TAX_PAYABLE`, `GATEWAY_FEES`, `OWNER_EXPENSES`, `OWNER_INCOME`, `BANK`) are string constants. Fine for now; an `Account` table is needed for accounting-software mapping and custom income/expense categories feeding named accounts.

## 6. Structural limits caused by fixed enums

| Enum / column | Limit | Recommendation |
|---|---|---|
| `BusType {SEATER, SLEEPER, SEATER_SLEEPER}` | Cannot add "Volvo multi-axle", "Semi-sleeper" by configuration | Replace with `BusCategory` lookup table (owner or platform scoped), keep enum as a derived structural flag |
| `SeatType {SEATER, SLEEPER_SINGLE, SLEEPER_DOUBLE}` + `Trip.seaterFare/sleeperSingleFare/sleeperDoubleFare` | Base fare keyed to three fixed seat types; "seat category" pricing relies on `BusSeat.category` string + pricing rules | Introduce `SeatCategory` table and `TripFare(tripId, seatCategoryId, amount)`; migrate the three columns as rows. Keep columns until cut-over |
| `Deck {LOWER, UPPER}` | Fine (physical) | – |
| `BookingSource`, `PaymentMethod`, `BookingStatus` | Config selects which are *enabled*, new values need a migration | Acceptable (behavioural vocabulary) |
| `Route` is global | Owners cannot own a private route | Add nullable `Route.ownerId` + approval status when needed |

## 7. Index and constraint review

Good: composite indexes on hot paths (`TripSeat[tripId,status]`, `TripSeat[status,lockExpiresAt]`, `Booking[status,lockExpiresAt]`, `Booking[tripId,status]`, `Trip[routeId,journeyDate,isActive]`), uniques that guarantee no double booking (`TripSeat[tripId,busSeatId]`, `TripSeat[tripId,seatNumber]`, `Trip[busId,departureTime]`), idempotency uniques (`Booking[userId,idempotencyKey]`, `FinancialTransaction.idempotencyKey`, `Payment.providerOrderId`), `Booking.pnr` unique.

Findings:
- **DB-7 (Medium):** `Trip[busId, departureTime]` unique does not stop overlapping trips of one bus at different start times – overlap/turnaround is checked in application code (`trips.service` `BUS_CONFLICT`/`CREW_CONFLICT`) without a database guarantee, so two concurrent creates could both pass the check. Add an exclusion constraint (`btree_gist`, `tstzrange(departureTime, arrivalTime + turnaround)`) per bus (and per driver/conductor via `TripAssignment`) for hard guarantees under concurrency.
- **DB-8 (Medium):** No CHECK constraints on money/percent ranges (e.g. `rate BETWEEN 0 AND 100`, `amount >= 0`, `balance`) – validation only in DTO/zod.
- **DB-9 (Low):** 25 `onDelete: Cascade` relations. Verify none reach finance/audit/booking history (e.g. deleting an `OwnerAgreement` cascades to its versions/components – should be soft-delete/terminate only, which the planned API will enforce). Prefer `Restrict` on history-bearing parents.
- **DB-10 (Low):** Status fields on `OwnerDocument`, `BusDocument`, `MaintenanceSchedule` use enums; `OwnerDocument.type` and `ExpenseCategory.code` are free strings validated against config.
- **DB-11 (Medium):** Agreements – nothing prevents two `ACTIVE` versions with overlapping `[effectiveFrom, effectiveTo)` for one owner. The calculator picks the latest `effectiveFrom`, but overlap should be rejected by exclusion constraint + service validation.
- **DB-12 (Low):** `OwnerAgreement.status` and `AgreementVersion.status` are both stored; define which is authoritative (version status; agreement status derived) to avoid drift.
- **DB-13 (Low):** `Booking`/`Passenger` have PII (name, phone, age, gender) without retention fields; add `anonymizedAt` and a retention job (config key `platform.audit_retention_days` exists only for audit).

### Phase 6 additions (2026-12-23)

Migration `20261223094500_phase6_integrity_indexes` (additive): 15 foreign-key indexes (`AdjustmentRequest.exceptionId`, `Booking.agentUserId/couponId`, `Coupon.ownerId`, `Expense.categoryId`, `FinancialTransaction.paymentId/refundId/settlementId/expenseId`, `OtpCode.userId`, `OwnerLedger.transactionId`, `OwnerStaff.roleId`, `Passenger.tripSeatId`, `RefundRequest.paymentId`, `TripSeat.busSeatId`) and the partial unique index `PlatformConfiguration_global_key_effective_uniq ON (key, scopeType, effectiveFrom) WHERE scopeId IS NULL` (NULL scope ids are distinct in a normal unique index, so GLOBAL rows were unprotected). Ten foreign keys still lack an index (TD-117). Full results: [DATABASE_INTEGRITY_REPORT.md](./DATABASE_INTEGRITY_REPORT.md). Scheduling uses transaction-scoped advisory locks (`pg_advisory_xact_lock`) on bus and crew keys rather than a table constraint. A PostgreSQL exclusion constraint on the time range (needs `btree_gist`) would add database-level protection and is a candidate hardening step.

## 8. Migrations

| Migration | Content | Notes |
|---|---|---|
| `20261222061457_init` | Phase-1 schema | |
| `20261222081913_platform_foundation` | All platform models; owner backfill; `ADMIN` → `SUPER_ADMIN`; `ownerId NOT NULL`; immutability triggers | Hand-edited SQL; additive except the role rename (breaking for clients that sent `role=ADMIN`) |
| `20261222082831_config_version_lock` | `allowOverride` on `ConfigurationVersion` | |
| `20261222100142_owner_status_values` / `20261222100143_owners_agreements` | Phase 1A – owner statuses, owner/agreement columns, history, change requests, agreement documents, CHECK constraints | Additive (see §2a) |
| `20261222121837_financial_finalization` | Phase 1B – `FinancialPosting` + enums; LEGACY markers for existing unposted payments/refunds | Additive; no ledger rows created (see §2b) |

| `20261223050935_bus_approval_trip_changes` | Phase 3 – bus approval, bus-document review, `TripChangeRequest` | Additive; existing buses `APPROVED`, existing documents `VERIFIED` (see §2d) |
| `20261223061051_phase4_pricing_scheduling` | Phase 4 – rule versions, coupon limits / route scope, `RESERVED` seats, `TripSchedule` + `Trip.scheduleId`, CHECK constraints | Additive (see §2e) |
| `20261223070500_phase5_payments_settlements` | Phase 5 – webhook events, refund requests / idempotency, settlement payouts (+ partial unique index), receipts, reconciliation exceptions, adjustment requests, settlement statuses | Additive (see §2f) |

Rules going forward: additive migrations first (nullable/default), backfill, then constrain; never edit applied migrations; run `prisma migrate dev --create-only`, review SQL, `migrate deploy`, `generate`; every phase lists its migration in the roadmap.

## 9. Data volume and scaling notes

| Table | Growth driver | Strategy |
|---|---|---|
| `TripSeat` | trips × seats (≈40 per trip/day/bus) | Generate lazily or purge after `journeyDate + N` days; partition by `journeyDate` |
| `Booking`, `Passenger`, `Payment` | bookings | Index by `ownerId`; archive after retention |
| `FinancialTransaction(+Line)`, `OwnerLedger` | every payment/refund | Monthly partitions, covering indexes, read replica for reports |
| `AuditLog` | every sensitive change | Partition by month; retention config; optional hash chain |
| `ConfigurationVersion` | edits | small |
| `Notification`, `OtpCode`, `RefreshToken` | per user | TTL purge jobs |

Connection pooling (PgBouncer, transaction mode) is compatible with the code: no session-level state, and `LedgerService.lockOwner` uses `pg_advisory_xact_lock` (transaction-scoped).

## 10. Proposed schema additions (by roadmap phase)

| Phase | Additions |
|---|---|
| 1A Owners & agreements ✅ (done; see §2a) – remaining from the original plan: exclusion constraint for overlap (needs `btree_gist`); `OwnerBankAccount` change-request/approval fields (maker-checker); `OwnerDocument.type` validated by config; `BusOwner.currency` (nullable) |
| 3 Fleet/network | `Region`, `City.regionId`; `BusCategory`, `SeatCategory`, `TripFare`; optional `Route.ownerId` |
| 4 Finance hardening | `Account` (chart of accounts), `OutboxEvent` table (event, payload, attempts, processedAt) |
| 5 Platform scale | RLS policies; `ApiKey` (agents/public API, scoped, hashed), `WebhookEvent` (replay protection), `DataRetentionJob` log, `Translation` / locale columns on templates & static content |
| 6 Reporting | materialised views / summary tables (`DailyOwnerStats`) refreshed by job |
