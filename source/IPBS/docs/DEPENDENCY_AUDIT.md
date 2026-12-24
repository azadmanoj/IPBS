# Dependency audit review (`npm audit`)

Reviewed 2026-12-22 against `package-lock.json` as committed. **No dependency was changed in Phase 0** – every fix `npm audit` offers for these findings is a semver-major upgrade (`npm audit fix --force`), and none of the vulnerable code paths is reachable by untrusted input in IPBS today. This document records the analysis and a safe order of work. Tracked as TD-21.

Re-check any time with: `npm audit` · `npm audit --omit=dev` · `npm ls <package>` · `npm view <package> versions`.

## 1. The five high-severity findings

| # | Package (installed) | Advisory | Pulled in by | Fixed in | Upgrade type | Used at runtime? |
|---|---|---|---|---|---|---|
| 1 | `zod` 3.25.76 (**direct**: api, admin-web, customer-web) | GHSA-mrhx-c7xc-m3w5 – memory exhaustion validating oversized *constrained collections* (`<4.6.6`) | our code | 4.6.6 (4.6.7 latest) | **Major** (3 → 4) | **Yes** (API validation, forms) |
| 2 | `prisma` 6.19.3 (CLI, devDependency of `@ipbs/prisma`) | via `@prisma/config` (below) | us | 7.10.1 | **Major** (6 → 7) | No – CLI for `migrate`/`generate` |
| 3 | `@prisma/config` 6.19.3 | via `effect` and `deepmerge-ts` | `prisma` CLI | with prisma 7 | Major | No (CLI) |
| 4 | `effect` 3.21.0 | GHSA-7589-6fvf-x4pw – ReDoS in `Schema.TemplateLiteral` compiled regex (`<=3.22.0`) | `@prisma/config` (exact pin `3.21.0`); optional peer of `@hookform/resolvers` | **3.22.1+** (3.22.6 is the last 3.x) | Minor within 3.x, but pinned exactly by `@prisma/config` ⇒ needs an npm `overrides` entry | No – never imported by our code; not in the web bundles |
| 5 | `deepmerge-ts` 7.1.5 | GHSA-ggr8-5vv4-36mx – stack exhaustion merging recursive object graphs (`<8.0.0`) | `@prisma/config` (exact pin `7.1.5`) | 8.0.0 (8.0.3 latest) | Major, transitive, pinned | No – CLI only; not imported by our code |

Note: `npm audit --omit=dev` still lists #2–#5 because `prisma` is resolved through the workspace; they are not part of the API's production dependency tree (`@prisma/client` does not depend on `effect`/`deepmerge-ts`). The only finding that executes in production is **#1 (zod)**.

### Exposure assessment
1. **zod** – The advisory needs an attacker to submit a very large array/collection to a schema that constrains it. In IPBS zod validates (a) configuration values submitted to `/admin/config` by authenticated users holding `config.edit`/`config.owner.edit`, (b) environment variables at start-up, and (c) browser forms (the user's own machine). Express' default JSON body limit (100 KB, not overridden in `app.setup.ts`) bounds the size of any collection an authenticated caller can send. **Residual risk: low.** Public endpoints use `class-validator` DTOs, not zod.
2–5. **Prisma CLI chain** – runs only on developer/CI machines against our own `schema.prisma`; no attacker-controlled input reaches `effect` or `deepmerge-ts`. **Residual risk: negligible**, but should be cleared with the Prisma 7 upgrade.

## 2. Other findings (not high)
- **Critical, dev-only:** `vitest` ≤ 4.1.10 / `tinypool` ≤ 2.1.1 (prototype-pollution → RCE *when running attacker-controlled test code*). `vitest` is declared in admin-web and customer-web, but **no frontend tests exist yet** (`vitest run --passWithNoTests`). Fix: upgrade to the current vitest major when frontend tests are introduced (roadmap Phase 2), or drop the dependency until then.
- **Moderate (20) / low (1):** jest 30 transitive chain (`babel-plugin-istanbul → test-exclude → glob/minimatch`), `@nestjs/cli` → `glob`/`minimatch` (fix = `@nestjs/cli` 12, major), `esbuild` (Windows dev server file read). All dev/build tooling, none shipped to production.

## 3. Recommended plan (safe order)

| Step | Action | Risk | When |
|---|---|---|---|
| A | Add `overrides: { "effect": "3.22.6" }` to the root `package.json`; run `npm install`, then `npx prisma generate`, `npx prisma migrate status`, the API test suite. Rolls back by deleting the override. Clears finding #4 only. | Low (same major, CLI-only) | Phase 5, or earlier if audit cleanliness is required |
| B | **Prisma 6 → 7** (clears #2, #3, #5 together). Read Prisma 7 upgrade guide (driver adapters/config file changes), run migrations on a copy of the dev DB, run all tests. | Medium | Phase 5 (dedicated task, own branch/backup) |
| C | **zod 3 → 4** (clears #1). Plan: update `@hookform/resolvers` (v5 already supports zod 4), run the official codemod, then fix by hand: `ZodEffects` types (`.refine`/`.superRefine`/`.transform`), `z.ZodIssueCode`, `.email()/.uuid()` helpers, error-format shape, `z.record` signatures. Affected: `api/src/platform/catalog/config-catalog.ts` (+ `config.engine.ts`, `config/env.ts`), customer-web and admin-web form schemas. Validate with `platform.spec.ts`, `phase0-hardening.spec.ts` and a full run. | Medium (broad but mechanical; strongly covered by tests) | Phase 5; do **not** use `npm audit fix --force` |
| D | vitest to current major + remove unused vitest from packages without tests until needed | Low | Phase 2 |
| E | `@nestjs/cli` 11 → 12, jest transitive refreshes (`npm audit fix` without `--force` once available) | Low–medium | Routine maintenance |

Until step C, defence in depth for #1: keep the JSON body limit at the default (or set it explicitly), keep config writes behind permissions + approval (already true), and keep arrays in catalog schemas bounded with `.max(...)` where practical (task for step C).

## 4. Why nothing was upgraded now
- `npm audit fix --force` would install `prisma@7`, `zod@4`, `vitest@5` and `@nestjs/cli@12` at once – four major upgrades with schema/CLI/validation behaviour changes – for vulnerabilities that are not reachable in this application.
- The exact pins inside `@prisma/config` mean even the "small" `effect` fix needs a resolution override, which deserves its own verification (step A).
