# IPBS – Financial reconciliation (Phase 6)

Generated and verified with `node scripts/financial-reconciliation-report.mjs` (read-only) and the live `GET /admin/finance/reconciliation` / `GET /admin/reconciliation/*` endpoints, 2026-12-23, **local development data only – no real money has ever been processed.**

## 1. Principles checked

| Rule | Evidence |
|---|---|
| Ledger is double-entry and balanced | Trial balance debit = credit (₹11,104.21 at the time of the audit); LEDGER-1 PASS |
| Finalised entries are immutable | DB triggers (LEDGER-4); corrections are new reversal/adjustment transactions |
| Posting is idempotent | One collection per payment, one refund posting per refund (FIN-2/3); concurrent-posting tests |
| Commission comes from the approved agreement version in force, snapshotted | `commission.spec`, `finalization.spec`; E2E steps show 10% of ticket fare |
| A missing agreement blocks finalisation – no zero fallback | `finalization.spec`; recoverable `FinancialPosting` exception, payment is kept |
| Refund never exceeds the paid amount | `RefundsService.refundable` under a payment row lock; FIN-1; phase5 + phase6-regression tests |
| A settlement entry is settled once | `settledIn` claim + LEDGER-6; concurrent-settlement tests |
| A settlement is PAID only after a confirmed payout with a unique UTR | FIN-4; `settlements-phase5.spec` |

## 2. Worked lifecycle (demo owner "Sharma", real ledger rows)

Fare ₹5,290.00 → commission −₹648.30 → refunds −₹103.61 = **₹4,538.09** net payable → one payout confirmed (UTR `UTR20261223001`) → payable ₹0. All three views (ledger, settlement statement, owner balance) agree.

## 3. E2E journey (`scripts/e2e-booking-journey.mjs`, executed)

Two seats at ₹800 with a +10% pricing rule: ticket fare ₹1,760 (+5% GST ₹88, convenience fee ₹20 → customer pays ₹1,868). Owner ledger: `TICKET_FARE 1760`, `COMMISSION −176`. Staff cancellation, configured slab refund 90% of ₹1,868 = ₹1,681.20: `REFUND_FARE −1584`, `COMMISSION_REVERSAL +158.40`. Owner keeps the cancellation charge ₹176 less the commission still due ₹17.60 = ₹158.40. A second confirmed booking (₹1,650 fare, ₹165 commission) gives outstanding payable **₹1,643.40**, all `onHold` because the trip has not run: a settlement for that period correctly returns `NOTHING_TO_SETTLE`.

Tax and convenience fee are not credited to the owner; they appear as platform/tax liabilities (dev totals: platform revenue ₹1,527.01, tax payable ₹622.29).

## 4. Current development data

| Item | Value |
|---|---|
| Payments | 654 SUCCESS (₹1,501,393.05) · 46 REFUNDED · 5 FAILED |
| Refunds | 56 PROCESSED (₹115,429.10) · 1 FAILED (₹1,910, see §5) |
| Settlements | 1 PAID (₹4,538.09) |
| Postings | 10 collections POSTED, 690 LEGACY; 4 refunds POSTED, 52 LEGACY |
| Reconciliation exceptions | `REFUND_FAILED` ×1, `LEGACY_UNPOSTED_COLLECTIONS` ×1 (LOW) |

## 5. Unresolved cases (need a business decision – not auto-fixed)

1. **Legacy collections: 690 bookings / ₹1,589,482.50 and 52 refunds** on owner `IPBS-PLATFORM` pre-date agreements and the ledger. Not back-filled. Controlled process: (a) finance decides which owner and which terms govern each batch and records them as an approved, effective-dated agreement; (b) the legacy-release workflow (maker–checker, TD-66) posts them against that agreement; (c) re-run this report and expect FIN-6 to fall to 0. Until then they are excluded from owner balances and settlements.
2. **Failed refund ₹1,910 on booking `IPSWJZ96BK`** (offline payment). Before Phase 6 it could never be settled. The code now allows staff to record "handed back" with a receipt reference (`POST /admin/refunds/:id/settle-manual`, tested). It was **deliberately not settled** here, because only staff can confirm whether cash was actually returned.
3. **Reconciliation detail is capped at 200 rows per list** in `GET /admin/finance/reconciliation` (`truncated` / `detailLimit` fields); use the exception queue and the report script for full lists.

## 6. Rounding

All money is held and posted in integer paise and rounded half-up to the paisa per component (`HALF_UP_TO_PAISA` is recorded in each calculation snapshot). Refund reversals are proportional to the amount refunded and capped by what is left of each component (`left()` in `PostingService`), so cumulative reversals can never exceed the original posting. Every transaction must still balance to zero (LEDGER-1). Rounding cases are covered in `commission.spec` and `settlements-phase5.spec`.

## 7. Not covered / required before live money

- Comparison with the payment gateway's own settlement/payout reports and fees (TD-97).
- Payout automation, bank-statement import, TDS/GST invoicing and statutory deductions (TD-98).
- Chargebacks and disputes (TD-99). Alerting on HIGH exceptions (TD-101).
- A chartered-accountant review of the accounting treatment (collection on behalf of owners, GST on commission, tax payable) – see `LAUNCH_CHECKLIST.md`.
