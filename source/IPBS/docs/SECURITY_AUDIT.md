# IPBS – Security audit (Phase 6)

Audit date: 2026-12-23 · Scope: API (`apps/api`), admin and customer web apps, database, local file storage, configuration. Method: code review against the running system, an automated route inventory, and executed tests. **This is an internal engineering audit, not a third-party penetration test.** No external scanner was run; items marked *not executed* below were not tested.

## 1. Authorisation coverage (executed)

`apps/api/test/helpers/route-inventory.ts` enumerates every registered Nest route and classifies it from the guard/decorator metadata. `phase6-security.spec.ts` asserts the result.

| Class | Routes | Check |
|---|---|---|
| Public (decorated `@Public()`) | 21 | allow-listed by name; none under `/admin` |
| Permission-guarded (`@RequirePermissions` / `@RequireAnyPermission`) | 269 | anonymous → 401; a plain customer → 403 on every one |
| Self-service customer routes (authenticated, own data only) | 19 | allow-listed by name; ownership is enforced in the service |
| **Total** | **309** | a new route without a decision fails the test |

Owner isolation is not a UI feature: owner scope is derived from the token (`ownerFilter`, `assertOwnerAccess`) and exercised by `phase3-isolation.spec.ts`, `phase3-fleet-trips.spec.ts` and the E2E script (cross-owner profile, booking and ledger reads → 403).

## 2. Findings fixed in Phase 6

| ID | Sev | Finding | Fix | Test |
|---|---|---|---|---|
| B1 | P1 | Swagger UI always mounted, including production | Off in production unless `SWAGGER_ENABLED=true` | phase6-security |
| B2 | P1 | Production start accepted placeholder/short JWT secrets, equal access/refresh secrets, the local DB password, wildcard/localhost CORS, non-https `WEB_BASE_URL` | Startup refuses (zod `superRefine`) | phase6-security |
| B4 | P2 | Two concurrent refreshes with one refresh token produced two sessions | Atomic `updateMany` claim; a replayed token revokes all sessions | phase6-security |
| B5 | P2 | Password-reset token and OTP reusable under concurrency | Atomic claim | phase6-security |
| B6 | P3 | Login latency revealed whether an e-mail exists | Dummy bcrypt compare for unknown users | phase6-security |
| B7 | P2 | Oversized/malformed JSON body returned 500 | 100 kB limit; 413 / 400 / 415 with codes | phase6-security |
| B8 | P3 | Config write routes enforced permission only inside the controller | Declared with `@RequireAnyPermission` | route inventory |
| B9 | P3 | Reset-mail / OTP text hardcoded its validity (30 / 5 min) | Reads configuration | auth tests |
| B12 | P2 | No request IDs, structured logs, trust-proxy setting or health probes | Added (`x-request-id`, JSON logs, `TRUST_PROXY_HOPS`, `/health/*`) | phase6-security |

## 3. Controls verified present

- **Authentication**: bcrypt (`BCRYPT_ROUNDS` ≥ 4, default 12); short-lived access tokens, rotating refresh tokens stored hashed; password reset tokens and OTPs single-use and expiring.
- **RBAC**: configurable roles/permissions, loaded from the database on every request (`loadPrincipal`), so revoking a permission takes effect immediately.
- **Maker–checker**: owner approval, agreement approval, bus approval, pricing rules, settlements, payouts, refund requests and reconciliation adjustments all refuse approval by the author (`SELF_APPROVAL_FORBIDDEN`); proven in the E2E script (steps 2, 4, 9) and unit suites.
- **Sensitive data**: bank details, PAN/GST and documents are returned only to callers with the matching permission; PAN, GSTIN and bank account numbers are stored AES-256-GCM encrypted (`DATA_ENCRYPTION_KEY`, required in production). Uploaded document *files* are not encrypted at rest by the application – they rely on file mode `0600`, random names and disk/volume encryption (TD-116).
- **Uploads**: one central upload policy (size limit and type allow-list from configuration, type detected from file content rather than the name, random 48-hex storage names, files written with mode `0600` in a private directory).
- **Payments**: provider callbacks are signature-verified and de-duplicated; a booking is never marked paid from a browser response alone; card data is never stored; secrets stay server-side (`FAKE_SECRETS` test proves they never appear in API output); live keys are refused unless `PAYMENTS_LIVE_ENABLED=true`.
- **Ledger**: database triggers block UPDATE/DELETE of finalised ledger rows (integrity check LEDGER-4).
- **Transport headers**: helmet defaults, explicit CORS allow-list, request-ID header, error bodies without stack traces (tested).

## 4. Open items (not fixed – tracked in `TECHNICAL_DEBT.md`)

| ID | Sev | Item |
|---|---|---|
| TD-109 | P2 | No account lockout / progressive delay per account; only per-IP throttling |
| TD-110 | P2 | Rate limiting is in-memory per process – limits multiply across instances and reset on restart. Use a shared store (Redis) before running more than one API instance |
| TD-111 | P2 | Access tokens remain valid until expiry (15 min default) after logout or password change; refresh tokens are revoked immediately |
| TD-112 | P2 | Both SPAs keep tokens in `localStorage` and the API sets no CSP for them – an XSS would expose tokens. Serve the SPAs with a strict `Content-Security-Policy` (see `DEPLOYMENT_GUIDE.md`) and consider httpOnly cookies |
| TD-113 | P2 | `devResetToken` / `devOtp` are returned whenever `NODE_ENV !== 'production'`. **Deploying without `NODE_ENV=production` leaks reset tokens and OTPs.** The deployment guide makes this a launch blocker |
| TD-114 | P3 | No MFA for platform admins |
| TD-115 | P3 | Dependency audit: 5 high findings remain (zod 3, Prisma CLI chain). Only zod runs at runtime; mitigated by the 100 kB body limit. See `DEPENDENCY_AUDIT.md` |
| TD-116 | P3 | Local-disk document storage has no malware scan, object-storage encryption or retention policy (TD-102) |

## 5. Not executed

- Third-party penetration test, DAST/SAST scanner, dependency licence review.
- Load/abuse testing of the throttler under multiple instances.
- Review of any real provider (Razorpay etc.) – only the mock adapter and signature code paths were exercised.
- TLS, WAF, network and OS hardening – there is no deployment to test.

## 6. Verdict

No known P0/P1 security defect remains open in the code. The platform is suitable for a **private staging environment**. Before real users: close TD-109…TD-113, run an independent penetration test, and complete the items in `LAUNCH_CHECKLIST.md`.
