# IPBS – Backup and restore

**Status: procedures only.** The development procedure (§2) was executed and verified on this machine. The production procedures (§3) are recommendations and have **not been executed or tested** – nothing is deployed. A restore drill is a launch-blocking item (`LAUNCH_CHECKLIST.md`).

## 1. What must be backed up

| Asset | Where | Notes |
|---|---|---|
| PostgreSQL database | `DATABASE_URL` | Holds bookings, payments, ledger, agreements, audit log, configuration. The single source of truth for money |
| Uploaded files | `STORAGE_DIR` (`owner-documents/`, `bus-documents/`, `expense-receipts/`) | Referenced by database rows; a database restore without files leaves dangling references |
| Secrets | secret manager / deployment system | `JWT_*`, **`DATA_ENCRYPTION_KEY`**, provider keys. **Losing `DATA_ENCRYPTION_KEY` makes encrypted PAN / GSTIN / bank values unrecoverable** – store it separately from the database backup |
| Source and migrations | version control | This development folder is *not* a git repository (TD-120); put it under version control before staging |

## 2. Local development (verified)

The local database is an embedded PostgreSQL in `.local-postgres/` (`npm run db:local`); there is no `pg_dump` on the machine, so the backup is a **cold copy**.

```bash
# 1. stop the database (find the PID: ps aux | grep -i postgres; stop with: kill <PID>) – never copy a running cluster
mkdir -p ../IPBS-backups
STAMP=$(date +%Y%m%d-%H%M%S)
tar czf ../IPBS-backups/db-$STAMP.tgz .local-postgres
tar czf ../IPBS-backups/src-$STAMP.tgz --exclude=node_modules --exclude=dist --exclude=.local-postgres .
tar tzf ../IPBS-backups/db-$STAMP.tgz | head        # verify the archive lists
# 2. start the database again
( node scripts/local-postgres.mjs & )
```

Executed for Phase 6 on 2026-12-23: `../IPBS-backups/phase6-db-20261223-142809.tgz` and `phase6-src-20261223-142809.tgz` (listings verified; a restore into a scratch directory was not performed).

Restore (development): stop the database, move the damaged `.local-postgres` aside (do not delete it), `tar xzf` the backup, start the database, run `npx prisma migrate status` and `node scripts/db-integrity-report.mjs`.

## 3. Staging / production (recommended – not executed)

1. **Managed PostgreSQL with automated backups and point-in-time recovery (PITR)**, retention ≥ 14–35 days (decide with the business; financial records may have longer statutory retention – ask the accountant). Enable deletion protection.
2. **Logical dump before every release that carries a migration:**
   ```bash
   pg_dump --format=custom --no-owner --file=ipbs-$(date +%Y%m%d-%H%M).dump "$DATABASE_URL"
   ```
   Keep dumps encrypted and off the database host.
3. **Files:** object storage with versioning (S3-compatible) or a volume snapshot schedule matched to the database schedule. The application currently writes to local disk (TD-102) – until object storage support exists, snapshot the volume together with the database.
4. **Restore drill (required before launch)**, at least quarterly afterwards:
   1. Restore the latest backup into a **separate** database (`pg_restore --clean --if-exists --no-owner -d <scratch>`).
   2. Point a scratch API at it (read-only if possible) and run `node scripts/db-integrity-report.mjs` and `node scripts/financial-reconciliation-report.mjs`; both must show no critical violation and the same totals as production.
   3. Open a few bookings, tickets and owner documents to prove files and rows match.
   4. Record the elapsed time (your real RTO) and the age of the data (your real RPO).
5. **Never** restore over a live database without first taking a fresh dump of it.

## 4. Release safety

- Migrations in this project are additive and non-destructive by policy; check each new `migration.sql` for `DROP`, `TRUNCATE`, `ALTER ... TYPE` before applying.
- Apply with `npx prisma migrate deploy` only; never `migrate reset` or `db:seed` outside development.
- Rollback = restore the pre-release dump **and** deploy the previous build; do not hand-edit the ledger. Financial corrections are made with reversal/adjustment transactions (see `FINANCIAL_RECONCILIATION.md`).
