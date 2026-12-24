# IPBS – Launch checklist

Tick each item with an owner and a date. **This checklist is an engineering aid, not legal or tax advice.** Items marked ⚖ need a qualified professional (lawyer, chartered accountant, or the relevant transport/regulatory authority) – the platform does not claim compliance with any law or licence condition.

## A. Blockers before a public/staging launch (engineering)

- [ ] `NODE_ENV=production` set; confirm `devResetToken`/`devOtp` are absent from `POST /auth/forgot-password` and OTP responses (TD-113)
- [ ] All production environment variables set per `DEPLOYMENT_GUIDE.md` §2; the API starts (it refuses weak/placeholder values)
- [ ] First Super Admin created with `scripts/create-platform-user.mjs`; second distinct approver created; all demo accounts (`*@ipbs.local`) absent
- [ ] Demo/E2E scripts and seed never run against this database
- [ ] HTTPS everywhere, HSTS, CSP and security headers on both SPAs (`DEPLOYMENT_GUIDE.md` §5)
- [ ] Single API instance (TD-110, TD-121) *or* shared rate-limit store and cron job lock implemented
- [ ] Source under version control with CI running typecheck, tests and build (TD-120)
- [ ] **Backup restore drill performed and timed** (`BACKUP_AND_RESTORE.md`); `DATA_ENCRYPTION_KEY` escrowed separately
- [ ] Monitoring and alerts live: uptime on `/health/ready`, 5xx rate, database, backup success, HIGH reconciliation exceptions, failed webhooks (TD-101)
- [ ] `node scripts/db-integrity-report.mjs` run on the target database – no critical violation
- [ ] Independent penetration test completed; high findings fixed (TD-109…TD-112)
- [ ] Account lockout / MFA decision made for admins (TD-109, TD-114)
- [ ] Time zone, currency, tax rules, convenience fee, cancellation slabs, seat-lock minutes, settlement frequency set in configuration and approved

## B. Before real payments (do not enable until all are ticked)

- [ ] Payment gateway account approved after provider KYC ⚖ (business entity, bank account, settlement cycle, fees, refund and dispute terms)
- [ ] Sandbox end-to-end run with `rzp_test_…` keys: order → checkout → webhook → refund → webhook (never exercised in Phase 6 – no keys)
- [ ] Webhook secret configured; callback URL reachable only over HTTPS; replay/duplicate behaviour re-tested against the real provider
- [ ] Reconcile gateway settlement reports against the ledger (TD-97) – automated or a documented manual procedure
- [ ] Chargeback/dispute process defined (TD-99)
- [ ] Explicit written approval to set `PAYMENTS_LIVE_ENABLED=true`; first live transactions limited and monitored
- [ ] Payment, refund and cancellation terms displayed to customers and approved ⚖

## C. Before onboarding real owners

- [ ] Owner agreement template and commercial terms reviewed by a lawyer ⚖ (commission basis, taxes on commission, refund treatment, termination, liability, data processing)
- [ ] KYC and document requirements defined ⚖ (identity, PAN, GSTIN, bank proof, bus registration/permit/fitness/insurance) and the verification procedure documented
- [ ] Transport permits and route/operating authorisations for the buses and for operating a booking marketplace verified with the transport authority ⚖ – IPBS does not check legal permit validity, only recorded expiry dates
- [ ] Accounting treatment (money collected on behalf of owners, GST on commission and on tickets, TCS/TDS, invoices, credit notes) confirmed by a chartered accountant ⚖; an internal PDF booking invoice exists (`InternalInvoiceProvider`, `INV-<PNR>`) but has **not** been reviewed against GST tax-invoice rules; credit notes for refunds are not implemented
- [ ] Settlement and payout procedure rehearsed (`PAYMENTS_AND_SETTLEMENTS.md`); who initiates, who confirms the UTR; statutory deductions (TD-98)
- [ ] Legacy demo bookings (690) kept out of owner balances; no real owner assigned to them (`FINANCIAL_RECONCILIATION.md` §5)
- [ ] Owner staff accounts created by owners; role scopes reviewed

## D. Customer-facing and regulatory content ⚖

- [ ] Terms of service, privacy policy, cancellation/refund policy, contact/grievance details published. **The current pages are placeholder text hardcoded in `customer-web/src/pages/misc.tsx`** (they include a "Demo notice" and describe IPBS as operating its own buses) – replace with lawyer-reviewed text, and decide whether they should be managed from the admin console (TD-130)
- [ ] Grievance redressal officer and complaint process
- [ ] Data protection: what personal data is held (name, age, gender, phone, e-mail, travel history), lawful basis and consent, retention and deletion policy, data-subject requests, breach procedure – **not implemented** (no automated retention/erasure)
- [ ] Consumer-protection and e-commerce obligations for ticket sellers; passenger insurance information if required
- [ ] SMS/WhatsApp sender registration and template approval where the telecom regulator requires it; e-mail domain SPF/DKIM/DMARC

## E. Operational readiness

- [ ] Support process: who answers customers, owners; escalation; refund approval roles and limits (TD-100)
- [ ] On-call and incident procedure; runbook for stuck payments, failed postings, failed refunds, failed settlements
- [ ] Release/rollback rehearsed in staging (`DEPLOYMENT_GUIDE.md` §7)
- [ ] Capacity test with realistic data volumes (only a single-user latency probe was run)
- [ ] Browser/device matrix tested; mobile layout and accessibility pass (not executed in Phase 6)
- [ ] User acceptance test with business staff using the manual scenario in `END_TO_END_TEST_REPORT.md`

## F. Explicitly not implemented (decide scope)

Android/iOS apps (out of scope by instruction); live payment provider certification; payout automation; GST-compliant invoices and credit notes; booking reschedule/transfer (TD-89); automated data retention/erasure; object storage and malware scanning for uploads; Playwright suite in CI; MFA; alerting integrations.
