# IPBS – Payments, settlements and financial reports (Phase 5)

Operational guide: how money enters, is refunded, is settled to owners, and is checked. **Live payments are not enabled and no real owner or real money is involved.** Everything below works locally with the mock gateway.

## 1. Payment architecture

```
customer / staff ──► Booking (PENDING, seats locked) ──► Payment (CREATED) ──► provider order
                                                                  │
      confirmation is only ever one of:                           ▼
        (a) signed client verification (+ server-side gateway fetch)         PaymentsService.confirm()
        (b) verified provider webhook  ──► PaymentWebhooksService            (row lock on the booking,
        (c) gateway re-check (sweep / admin) ──► PaymentOpsService            idempotent, refunds duplicates
                                                                              and lost seats in full)
```

* **Provider adapter** (`apps/api/src/integrations/adapters/interfaces.ts` → `PaymentGateway`): `createOrder`, `verifySignature`, `fetchPayment`, `fetchOrderPayments`, `refund` (may answer `PENDING`), `fetchRefund`, `verifyWebhook`, `parseWebhook`, `mode()` (`mock` | `sandbox` | `live`). Adapters: `mock` (local only; refused in production) and `razorpay`. A new provider only has to implement this contract; payments, refunds, callbacks and reconciliation are provider-neutral.
* **A booking is never marked paid from a frontend response alone.** `POST /payments/verify` checks the HMAC signature **and** asks the gateway for the payment (order, amount, status). A webhook is verified over the raw body. The amount must equal the server-side booking total; a different amount is recorded as `AMOUNT_MISMATCH` and left for reconciliation – it is never auto-confirmed.
* **Idempotency.** Every provider event is stored once under `(provider, eventId)` (`PaymentWebhookEvent`). Redeliveries and replays are acknowledged (`duplicate: true`) and not processed again; a delivery that failed (HTTP 5xx) is processed on the provider's retry; concurrent identical deliveries are serialised by an atomic claim. `confirm()` is idempotent under a `FOR UPDATE` lock on the booking, so a client verify and a webhook for the same payment converge on one confirmation and one ledger collection.
* **No card data and no secrets.** Only provider ids, status and amounts are stored. Gateway payloads and signatures are never returned by any API (`GET /admin/payments/:id` strips them; covered by a test). Credentials are read from the environment at call time and are never stored, logged or returned.
* **Live payments are gated.** A gateway whose keys are live (`rzp_live_…`) is refused unless the operator explicitly sets `PAYMENTS_LIVE_ENABLED=true`. Sandbox keys (`rzp_test_…`) and the mock need no flag. The mock is forbidden when `NODE_ENV=production`.

### Delayed confirmation and retries

* A customer can close the tab or lose the callback after paying. The sweep (`@Cron */5`, also `POST /admin/payments/sweep`) re-checks every payment still `CREATED` (or marked `FAILED` by the browser) that is older than `payment.recheck_after_minutes` (default 10) and younger than `payment.recheck_window_hours` (default 72) with the gateway (`fetchOrderPayments`). A captured payment of the exact amount is confirmed through the normal `confirm()`; if the seats were taken meanwhile, the money is refunded in full automatically. Older unresolved payments are reported as `PAYMENT_NEVER_CONFIRMED` in reconciliation.
* `POST /admin/payments/:id/recheck` (`payments.manage`, platform) does the same for one payment and returns `CONFIRMED | MARKED_FAILED | STILL_PENDING | AMOUNT_MISMATCH | NO_REMOTE_RECORD | NOT_CHECKABLE`.
* **Customer retry:** after a failed payment `POST /payments/orders` issues a fresh order for the same booking while the seat hold lasts.
* **Refund retry:** a failed gateway refund is retried with `POST /admin/refunds/:id/retry` (or `/admin/refund-requests/:id/retry`). The retry is refused when the gateway may already hold the refund (it asks first) or when it would exceed the refundable amount.

## 2. Provider setup

### Razorpay sandbox (test mode)

1. In the Razorpay dashboard switch to **Test mode**; create API keys (`rzp_test_…`).
2. Set in `.env` (never commit):
   ```
   PAYMENT_MODE=razorpay
   RAZORPAY_KEY_ID=rzp_test_xxxxxxxx
   RAZORPAY_KEY_SECRET=xxxxxxxx
   RAZORPAY_WEBHOOK_SECRET=a-long-random-string
   VITE_RAZORPAY_KEY_ID=rzp_test_xxxxxxxx      # customer site (public key id only)
   ```
3. Dashboard → Webhooks → add `https://<your-public-host>/api/v1/payments/webhook/razorpay` (use a tunnel such as ngrok for local work), secret = `RAZORPAY_WEBHOOK_SECRET`, events: `payment.captured`, `payment.failed`, `refund.processed`, `refund.failed`.
4. In Admin → Integrations make sure the `razorpay` payment provider is enabled and default. Test with Razorpay's test cards/UPI; watch **Payments & refunds → Provider callbacks**.
5. `GET /api/v1/payments/config` shows the active gateway key (`mode` + public key id only).

### Going live (not done – needs explicit approval)

Live keys, `PAYMENTS_LIVE_ENABLED=true`, a production webhook secret, and the checklist in §7. Nothing in the repository enables this.

### Mock gateway (local)

`PAYMENT_MODE=mock` (default). Customer pay buttons call `POST /payments/mock/complete`. To exercise callbacks locally the mock has a signed webhook: `POST /api/v1/payments/webhook/mock` with header `x-mock-signature` (HMAC-SHA256 of the raw body with a secret derived from `JWT_REFRESH_SECRET`) and body `{"id","event":"payment.captured|payment.failed|refund.processed|refund.failed","order_id","payment_id","refund_id","amount"}`; `MockPaymentGateway.simulateWebhook()` builds one (used by the test suite).

## 3. Refunds

| Case | How |
|---|---|
| Cancellation (customer / staff / trip cancellation) | Automatic refund by the configured slabs (`cancellation.*`), one automatic refund per payment (`Refund.idempotencyKey = auto:<paymentId>`). The amount is clamped to what is still refundable. |
| Duplicate payment, seats lost after payment | Automatic full refund of that payment. |
| Partial / goodwill / full refund outside the slabs | **Refund request** (`POST /admin/refund-requests`, `refunds.request`; owners for their own bookings). Pending requests reserve the refundable amount. **Platform finance** approves (`refunds.approve`, a different user than the requester) or rejects. Nothing moves before approval. |
| Counter (cash/UPI at the counter) payments | Refund stays **PENDING** until staff record that the money was handed back (`POST /admin/refunds/:id/settle-manual`). |

* **Cap:** `refundable = paid − (PENDING + PROCESSED refunds)`, checked under a row lock on the payment (so concurrent refunds can never add up to more than was paid) → `422 REFUND_EXCEEDS_REFUNDABLE`. FAILED refunds do not count.
* **Status:** `PENDING` (gateway has not finished / counter refund owed) → `PROCESSED` or `FAILED`. Gateways that settle later finish through the `refund.processed` / `refund.failed` webhook or `POST /admin/refunds/:id/sync`.
* **Ledger:** the `refund.processed` event posts the reversal (customer payout, tax, fee, platform-funded discount, commission and commission-tax reversals; balanced). The original collection and snapshots are never touched; the reversal is its own transaction.

## 4. Owner settlements

Settlement creation, buckets (collections, commission, taxes, refunds, expenses, adjustments), hold days, minimum payout and verified-bank requirement are unchanged from Phase 1B. Phase 5 adds the payout record, failure/reversal handling and statements.

```
DRAFT ─submit→ PENDING_APPROVAL ─approve (≠ creator)→ APPROVED ─initiate payout→ PAYOUT_PENDING ─confirm (bank UTR, ≠ initiator)→ PAID
                                         │                         │                        └─fail→ back to APPROVED (retry or cancel)
                                      cancel ◄─────────────────────┘                                      PAID ─reverse (bank returned)→ REVERSED
```

* **No ledger entry is settled twice:** entries are linked to a settlement when it is created (`SettlementLedgerLink.ledgerEntryId` is unique); concurrent creation is idempotent per owner + period.
* **No settlement is paid without a payment record:** the old free-text `/pay` endpoint is **removed**. `POST /admin/finance/settlements/:id/payouts` (`settlements.payout`, platform) creates an `INITIATED` `SettlementPayout` (method from `settlement.payout_methods`, masked bank snapshot). `POST …/payouts/:payoutId/confirm` records the **bank reference (UTR, unique across payouts)** and posts the ledger payout (DR OWNER_PAYABLE / CR BANK) **in the same database transaction** that marks the payout `CONFIRMED` and the settlement `PAID`. The confirmer must be a different user than the initiator.
* **Failed payout** (`…/fail`): nothing was posted; the settlement is payable again; a new payout can be initiated or the settlement cancelled (entries are released).
* **Reversed payout** (`…/reverse`, after the bank returned a confirmed payout): posts the exact opposite ledger transaction and a `PAYOUT_REVERSAL` owner-ledger entry. The reversal entry is **not** linked to the old settlement, so the **next settlement picks the money up**; the original payout transaction is never edited.
* **Statements:** `GET /admin/finance/settlements/:id/statement` (JSON), `?format=csv|xlsx` (needs `reports.export`). Contains the breakdown, every entry settled (with PNR), payouts and the masked destination (holder, bank, last 4 – never the account number). Owners can only read their own.

### Settlement procedure (runbook)

1. Daily job (or **Generate settlements now**) creates `DRAFT` settlements for owners whose frequency makes today a settlement day.
2. Finance A opens **Finance → Settlements**, reviews the statement, **Submit**s. Finance B **Approve**s.
3. Finance A **Initiate payout** (choose method) and makes the bank transfer outside IPBS.
4. Finance B checks the bank statement and **Confirm payout** with the UTR and date.
5. Bank rejects → **Mark payout failed** (reason). Bank returns a paid transfer → **Reverse payout** (reason). Both are audited.
6. Month end: Finance → Reconciliation → *Scan now* must show no open HIGH exceptions for settlements.

## 5. Expenses

Owner-specific expenses with categories, approval (independent approver) and audit already existed. Phase 5 adds **receipts**: PDF/JPG/PNG through the central upload policy (type by content, size from `platform.upload_max_mb`), stored privately, downloaded only through authenticated, owner-isolated endpoints; editable only while the expense is `DRAFT`/`REJECTED`; optionally **required** before submission (`finance.expense_receipts_required`, `finance.expense_receipt_threshold`, max `finance.expense_receipt_max_files`). Approved expenses are posted to the ledger as before. **Expenses reduce a profit-share charge only when the approved agreement says so** (`ProfitShareBilling` reads approved expenses only for profit-share components; `settlementTerms.deductExpenses` decides whether an expense moves the owner's payable). The *Expenses & profit/loss* report is the owner's own view and does not change either.

## 6. Reports, exports and reconciliation

Financial reports (`GET /admin/reports/financial/*`, `reports.financial`; `?format=csv|xlsx` also needs `reports.export`; owner users are always limited to their own owner and a foreign `ownerId` → 403):

| Report | Date basis |
|---|---|
| `revenue-trends` | bookings by confirmation, cancellations by cancellation, refunds by processed time (`granularity=day|week|month`) |
| `commission` | posted ledger entries by posting time |
| `owner-payables` | ledger position now (held / eligible / in settlements / balance / paid) |
| `refunds`, `refund-details` | refunds by creation; cancellations of paid bookings |
| `occupancy` | seats booked ÷ seats offered, trips by journey date (`groupBy=bus|route`) |
| `expenses-pnl` | ledger by posting time, approved expenses by day incurred (`groupBy=owner|bus`) |
| `settlements` | settlements with their payout reference |

Filters: `from`, `to`, `ownerId`, `routeId`, `busId`. CSV cells that start with `= + - @` are neutralised (formula injection); the Excel export is a dependency-free `.xlsx` writer (inline text, bold header, one sheet per export; the settlement statement has Entries + Summary sheets).

**Reconciliation** (`Finance → Reconciliation`, `/admin/reconciliation/*`) compares payments, bookings, refunds, the ledger and settlements and records each disagreement once as an exception (`POST /scan`, daily at 03:30; `provider: true` also compares recent payments with the gateway):

`PAYMENT_NEVER_CONFIRMED`, `PAID_BOOKING_NOT_CONFIRMED`, `CONFIRMED_BOOKING_NO_PAYMENT`, `DUPLICATE_PAYMENT`, `REFUND_EXCEEDS_PAYMENT`, `REFUND_FAILED`, `REFUND_STUCK_PENDING`, `WEBHOOK_FAILED`, `WEBHOOK_AMOUNT_MISMATCH`, `PAYMENT_PROVIDER_MISMATCH`, `PAYMENT_NOT_POSTED`, `REFUND_NOT_POSTED`, `EXPENSE_NOT_POSTED`, `POSTING_FAILED`, `LEDGER_COLLECTION_MISMATCH`, `LEDGER_REFUND_MISMATCH`, `OWNER_BALANCE_MISMATCH`, `OWNER_BALANCE_CHAIN_BREAK`, `UNBALANCED_TRANSACTION`, `SETTLEMENT_TOTAL_MISMATCH`, `SETTLEMENT_PAID_WITHOUT_PAYOUT`, `PAYOUT_AMOUNT_MISMATCH`, `PAYOUT_LEDGER_MISMATCH`, `PAYOUT_SETTLEMENT_STATE`.

Ways to clear an exception – **never by editing a finalised entry**: (1) the normal fix (re-post missing entries with `POST /repair`, refund the duplicate, retry the refund, re-check the payment) – the exception then clears itself on the next scan; (2) a **maker-checker adjustment** (`POST /adjustment-requests`, `reconciliation.manage`; approved by a different user with `reconciliation.approve`, which posts a balanced `ADJUSTMENT` transaction); (3) a documented **waiver** (`reconciliation.approve`, reason ≥ 10 characters, audited). A resolved exception that is still detected re-opens. Direct single-user adjustments (`POST /admin/finance/adjustments`) are **disabled by default** (`finance.direct_adjustments_enabled = false`).

## 7. Unresolved production requirements

* Live gateway onboarding: live keys, KYC/settlement with the provider, production webhook secret and a public HTTPS endpoint; end-to-end test with real small-value transactions under explicit approval.
* **Gateway settlement reconciliation** against the provider's settlement/payout reports (what the gateway actually paid out to IPBS, gateway fees and chargebacks). Today reconciliation compares IPBS records with each other and, on demand, payment-by-payment with the gateway; `Payment.gatewayFee` is an estimate (`payment.gateway_fee`).
* **Owner payouts are manual** (a bank transfer outside IPBS, confirmed with the UTR). There is no payout-provider integration (RazorpayX / bank API / bulk file) and no import of bank statements to auto-match UTRs.
* Chargebacks / disputes and partial-capture or authorise-then-capture flows are not modelled.
* Refund maker-checker applies to requested refunds; automatic cancellation refunds follow configuration without approval. Owner-initiated refund requests are approved by the platform only.
* Retention, encryption at rest and malware scanning for receipts and other uploads; object storage instead of local disk.
* Alerting (e-mail / pager) on `HIGH` reconciliation exceptions, failed webhooks and stuck refunds – today they are visible in the console and in `GET /admin/reconciliation/exceptions`.
* Rate limiting / IP allow-listing for the webhook endpoint, and webhook secret rotation without downtime.
* Tax invoices / GST filing outputs and statutory TDS on owner payouts are not produced.
