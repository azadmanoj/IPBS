# IPBS Platform Evolution – Architecture & Migration Plan

Scope: evolve IPBS from a single-operator booking site into a configurable, multi-owner platform (modular monolith) without rewriting working booking/seat/payment code.

## 1. Findings from the code review

### 1.1 Hardcoded business rules / values (to be moved to configuration)

| Where | Value | Target configuration key |
| --- | --- | --- |
| `pricing.service.ts` | tax % (`TAX_PERCENT` env), convenience fee (`CONVENIENCE_FEE` env), currency `INR`, rounding | `tax.rules`, `pricing.convenience_fee`, `pricing.currency` |
| `pricing.service.ts#refundPercentFor` | 90% ≥24h, 50% ≥12h, 0% below | `cancellation.refund_slabs` |
| `seats.service.ts`, `bookings.service.ts` | `SEAT_LOCK_MINUTES`, `MAX_SEATS_PER_BOOKING` (env) | `booking.seat_lock_minutes`, `booking.max_seats_per_booking` |
| `bookings.service.ts` | departed-trip rule, customer cancellation allowed only for CONFIRMED, QR base URL | `booking.min_departure_buffer_minutes`, `cancellation.allow_customer_request` |
| `auth.service.ts` | OTP TTL (5 min), OTP attempts (5), reset TTL (30 min), bcrypt rounds, token lifetimes (env) | `security.*` |
| `trips.service.ts#slotOf` | departure slots MORNING/AFTERNOON/… hours | `platform.search_departure_slots` |
| `common/utils`, `reports.service.ts`, `ticket.service.ts` | `Asia/Kolkata`, +05:30, `en-IN` | `platform.timezone`, `platform.locale` |
| controllers | `@Roles('ADMIN')` everywhere | permission checks (`@RequirePermissions`) |
| `passengers` DTO | age 1–110 | `customer.passenger_age_min/max` |
| Throttle decorators | fixed per-route limits | `security.rate_limits` (global default stays env-bootstrapped) |
| Trip model | exactly three fare columns | pricing rules + per-seat price snapshot (columns kept as base fares) |
| Seed/tests | demo owner = none | default owner migrated |

Env variables stay for **infrastructure/bootstrap only** (DB URL, secrets, ports). Business values are seeded once into global configuration and edited in the Super Admin UI afterwards; runtime never falls back to env/code for them.

### 1.2 Missing capabilities
Owners/tenancy, agreements and commissions, configuration engine, RBAC beyond a 2-value role table, pricing rules, ledger/settlements/expenses, audit log, integration registry/adapters, notification templates, fleet documents/maintenance/assignment conflicts, booking sources/offline payments.

### 1.3 Existing models that already cover requested ones (no duplicates)

| Requested | Existing / decision |
| --- | --- |
| BusLayout | `SeatLayout` (+ `ownerId`, `isActive`) |
| BusSeat | `BusSeat` (+ `category`) |
| RoutePoint | `BoardingPoint` + `DroppingPoint` (kept) |
| CustomRole | `Role` (+ `isSystem`, `isActive`, `scope`) |
| OwnerConfiguration | `PlatformConfiguration` with `scopeType = OWNER` |
| OwnerStaff | new `OwnerStaff` (login members); `Driver`/`Conductor` (crew) gain `ownerId` |
| Payment / Refund / Booking / Trip | extended in place |

## 2. Configuration engine

- **Catalog in code** (`platform/config/catalog.ts`): key, category (18 categories), JSON-schema/zod value type, allowed scopes, `sensitive` (needs approval), description, unit. Unknown keys / invalid values are rejected.
- **Storage**: `PlatformConfiguration` (key, scopeType GLOBAL|OWNER|ROUTE|BUS|TRIP, scopeId, value, isActive, effectiveFrom/To, `inherit`, `allowOverride`, `currentVersion`) and immutable `ConfigurationVersion` (value, who, why, approval status, approver).
- **Precedence**: Trip > Bus > Route > Owner > Global. A row with `inherit = true` explicitly defers to the next level; a GLOBAL row with `allowOverride = false` locks lower levels. Resolution considers only active, approved, currently effective rows.
- **No silent substitution**: if nothing resolves, `ConfigurationMissingError` (HTTP 422 `CONFIGURATION_MISSING`) names the key and context.
- **Approval workflow**: sensitive keys create a `PENDING` version; applied only when approved by a user with `config.approve` (maker ≠ checker unless `security.allow_self_approval_of_config` is true – on by default in dev only).
- Every change is audited (who, what, when, why).

## 3. Tenancy and RBAC

- `BusOwner` is the tenant. `OwnerStaff` links users to an owner; every scoped API derives `ownerId` from the authenticated user and **forces** it on queries (owner users can never name another owner). Super Admin / platform roles are unscoped.
- `Permission` (code, module) ↔ `Role` via `RolePermission`. System roles: SUPER_ADMIN, BUS_OWNER, OPERATIONS_MANAGER, ACCOUNTANT, CONDUCTOR, CUSTOMER. Super Admin can create custom roles. The permission catalog lives in code and is synced on boot; role→permission assignments live in the DB.
- Guards: `@RequirePermissions('x.y')` (replaces `@Roles('ADMIN')`); JWT carries role; permissions and `ownerId` are loaded per request (cached briefly).

## 4. Domain modules (modular monolith, in-process events)

`platform` (config, RBAC, audit, integrations registry) · `owners` (+agreements) · `pricing` · `finance` (ledger, expenses, settlements) · `fleet` (buses, documents, maintenance, assignments) · existing `bookings` / `payments` / `seats` / `trips` / `routes`. Cross-domain coupling uses events (`booking.confirmed`, `booking.cancelled`, `payment.refunded`) via `@nestjs/event-emitter`; finance subscribes, booking never imports finance.

## 5. Pricing engine

`PricingRule` (+`PricingRuleCondition`, `PricingRuleAction`) with scope, priority, stacking and validity. Conditions: day-of-week/weekend/holiday (table `Holiday`), date range (peak season), advance days, occupancy % (demand), seat type/deck/category, bus type/AC, route, boarding/dropping point, departure hour. Actions: add/subtract %/amount, set price, cap. Base = `TripSeat.price`; rules are evaluated on the backend in quote **and** booking creation, and the result is persisted in `BookingPriceSnapshot` (per-seat breakdown, rules applied, config values used).

## 6. Commercial agreements & finance

- `OwnerAgreement` → `AgreementVersion` (immutable history, approval) → `AgreementComponent[]` (PERCENT / FIXED_PER_BOOKING / FIXED_PER_TICKET / SUBSCRIPTION / REGISTRATION_FEE / REVENUE_SHARE / PROFIT_SHARE / CUSTOM; basis, rate/amount, min/max, taxes, frequency, refund treatment). Multiple components combine.
- `FinancialTransaction` + `FinancialTransactionLine` (double-entry: every transaction balances) + `OwnerLedger` (per-owner statement with running balance). Rows are **append-only** (database triggers reject UPDATE/DELETE); corrections are reversals. `idempotencyKey` guarantees exactly-once posting.
- `OwnerSettlement` (period, components, status workflow, idempotent per owner+period), `Expense`/`ExpenseCategory` (custom categories, income or expense), booking confirmation/cancellation post transactions through events.

## 7. Migration plan (additive, no data loss)

1. Migration `platform_foundation`: new tables/enums; `Role` gains columns; `ADMIN` role renamed `SUPER_ADMIN`; default owner "IPBS Platform Fleet" created; existing buses/trips/bookings/drivers/conductors back-filled with it; `Bus.ownerId` then `NOT NULL`; append-only triggers installed.
2. Seed/bootstrap: permission catalog + system roles; global configuration values (copied from the former env defaults) for every required key; default agreement for the platform owner; default expense categories; integration providers (mock adapters enabled).
3. Code switches from env/constants to the config engine module by module, keeping behaviour identical with the seeded values (existing 121 tests remain the regression net; the test harness is extended to bootstrap permissions/config).

## 8. Breaking changes

- Role name `ADMIN` → `SUPER_ADMIN` (JWT role claim, admin web guard, tests/harness).
- `@Roles('ADMIN')` replaced by permission guards; a new non-customer role may now sign into the admin site with a subset of screens.
- Env `TAX_PERCENT`, `CONVENIENCE_FEE`, `SEAT_LOCK_MINUTES`, `MAX_SEATS_PER_BOOKING` become *seed defaults only*.
- `Bus.ownerId` mandatory; trips require an owner with an active agreement when `fleet.require_active_agreement_for_trips` is enabled.
- Booking responses gain `source`, `currency`, `priceSnapshot` (additive).

## 9. Delivery phases

P1 Foundation (schema, RBAC, config engine, audit, bootstrap, hardcode removal) → P2 Owners + agreements + bus ownership → P3 Pricing engine + snapshots → P4 Finance (ledger, expenses, settlements, owner-scoped reports) → P5 Integrations/adapters, notification templates → P6 Fleet ops (documents, maintenance, assignments) + booking sources/offline/walk-in → P7 Super Admin UI for all of the above → P8 tests + docs. Progress is tracked in `DEVELOPMENT_PROGRESS.md`.
