/**
 * Read-only database integrity report (SELECT statements only – never writes).
 *
 *   node scripts/db-integrity-report.mjs            # uses DATABASE_URL from the environment / .env
 *   node scripts/db-integrity-report.mjs --json     # machine-readable
 *
 * Exit code 1 when any check marked "critical" finds a violation.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.DATABASE_URL) {
  const env = path.join(root, '.env');
  if (fs.existsSync(env)) {
    for (const line of fs.readFileSync(env, 'utf8').split('\n')) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}
const require = createRequire(path.join(root, 'packages/prisma/package.json'));
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

/** [id, title, severity, sql returning the offending rows (empty = OK), explanation] */
const CHECKS = [
  ['LEDGER-1', 'Every financial transaction balances (debits = credits)', 'critical',
    `SELECT t.id, t.kind FROM "FinancialTransaction" t JOIN "FinancialTransactionLine" l ON l."transactionId" = t.id
     GROUP BY t.id, t.kind HAVING COALESCE(SUM(l.amount) FILTER (WHERE l.direction='DEBIT'),0) <> COALESCE(SUM(l.amount) FILTER (WHERE l.direction='CREDIT'),0) LIMIT 20`],
  ['LEDGER-2', 'Owner statement running balance is an unbroken chain', 'critical',
    `SELECT "ownerId", count(*)::int AS breaks FROM (SELECT "ownerId", amount, "balanceAfter", COALESCE(LAG("balanceAfter") OVER (PARTITION BY "ownerId" ORDER BY "createdAt", id),0) AS prev FROM "OwnerLedger") x WHERE prev + amount <> "balanceAfter" GROUP BY "ownerId"`],
  ['LEDGER-3', 'Owner statement total equals the OWNER_PAYABLE ledger lines', 'critical',
    `WITH s AS (SELECT "ownerId", SUM(amount) AS v FROM "OwnerLedger" GROUP BY 1),
          l AS (SELECT "ownerId", SUM(CASE WHEN direction='CREDIT' THEN amount ELSE -amount END) AS v FROM "FinancialTransactionLine" WHERE account='OWNER_PAYABLE' AND "ownerId" IS NOT NULL GROUP BY 1)
     SELECT COALESCE(s."ownerId", l."ownerId") AS "ownerId", s.v AS statement, l.v AS lines FROM s FULL JOIN l ON l."ownerId" = s."ownerId" WHERE COALESCE(s.v,0) <> COALESCE(l.v,0)`],
  ['LEDGER-4', 'Immutability triggers protect finalised ledger tables', 'critical',
    `SELECT t.table_name FROM (VALUES ('FinancialTransaction'),('FinancialTransactionLine'),('OwnerLedger')) t(table_name)
     WHERE NOT EXISTS (SELECT 1 FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid WHERE c.relname = t.table_name AND NOT g.tgisinternal)`],
  ['LEDGER-5', 'A transaction is reversed at most once (reversal chain)', 'critical',
    `SELECT "reversalOfId", count(*)::int FROM "FinancialTransaction" WHERE "reversalOfId" IS NOT NULL GROUP BY 1 HAVING count(*) > 1`],
  ['LEDGER-6', 'No ledger entry is settled twice', 'critical',
    `SELECT "ledgerEntryId", count(*)::int FROM "SettlementLedgerLink" GROUP BY 1 HAVING count(*) > 1`],
  ['FIN-1', 'Refunds (pending + processed) never exceed the payment', 'critical',
    `SELECT p.id, p.amount, SUM(r.amount) AS refunded FROM "Payment" p JOIN "Refund" r ON r."paymentId" = p.id AND r.status IN ('PENDING','PROCESSED') GROUP BY p.id, p.amount HAVING SUM(r.amount) > p.amount`],
  ['FIN-2', 'At most one posted collection per payment', 'critical',
    `SELECT "paymentId", count(*)::int FROM "FinancialTransaction" WHERE kind='TICKET_COLLECTION' AND "paymentId" IS NOT NULL AND "reversalOfId" IS NULL GROUP BY 1 HAVING count(*) > 1`],
  ['FIN-3', 'At most one posted refund transaction per refund', 'critical',
    `SELECT "refundId", count(*)::int FROM "FinancialTransaction" WHERE kind='REFUND' AND "refundId" IS NOT NULL GROUP BY 1 HAVING count(*) > 1`],
  ['FIN-4', 'A PAID settlement has exactly one confirmed payout of the same amount', 'critical',
    `SELECT s.id FROM "OwnerSettlement" s LEFT JOIN "SettlementPayout" p ON p."settlementId" = s.id AND p.status='CONFIRMED' WHERE s.status='PAID' GROUP BY s.id, s."netPayable" HAVING count(p.id) <> 1 OR COALESCE(SUM(p.amount),0) <> s."netPayable"`],
  ['FIN-5', 'Settlement net payable equals the sum of its settled entries', 'critical',
    `SELECT s.id, s."netPayable", COALESCE(x.v,0) AS entries FROM "OwnerSettlement" s LEFT JOIN LATERAL (SELECT SUM(l.amount) AS v FROM "SettlementLedgerLink" k JOIN "OwnerLedger" l ON l.id = k."ledgerEntryId" WHERE k."settlementId" = s.id AND l."entryType" <> 'SETTLEMENT_PAYOUT') x ON true WHERE s.status <> 'CANCELLED' AND s."netPayable" <> COALESCE(x.v,0)`],
  ['FIN-6', 'Money received for a booking is in the ledger (confirmed + paid, not LEGACY)', 'info',
    `SELECT count(*)::int AS paid_without_ledger FROM "Payment" p JOIN "Booking" b ON b.id = p."bookingId" WHERE p.status IN ('SUCCESS','REFUNDED') AND b."confirmedAt" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "FinancialTransaction" t WHERE t."paymentId" = p.id AND t.kind='TICKET_COLLECTION')
     HAVING count(*) > 0`],
  ['INV-1', 'A BOOKED seat belongs to a live (confirmed / completed / cancellation-requested) booking', 'critical',
    `SELECT s.id, s."seatNumber", b.status FROM "TripSeat" s LEFT JOIN "Booking" b ON b.id = s."bookingId" WHERE s.status='BOOKED' AND (b.id IS NULL OR b.status NOT IN ('CONFIRMED','COMPLETED','CANCELLATION_REQUESTED')) LIMIT 20`],
  ['INV-2', 'Every passenger of a confirmed booking holds its seat as BOOKED', 'critical',
    `SELECT b.pnr, ts."seatNumber", ts.status FROM "Booking" b JOIN "Passenger" p ON p."bookingId" = b.id JOIN "TripSeat" ts ON ts.id = p."tripSeatId" WHERE b.status IN ('CONFIRMED','COMPLETED') AND (ts.status <> 'BOOKED' OR ts."bookingId" IS DISTINCT FROM b.id) LIMIT 20`],
  ['INV-3', 'A seat is never held by two live passengers', 'critical',
    `SELECT p."tripSeatId", count(*)::int FROM "Passenger" p JOIN "Booking" b ON b.id = p."bookingId" WHERE b.status IN ('CONFIRMED','COMPLETED','CANCELLATION_REQUESTED','PENDING') GROUP BY 1 HAVING count(*) > 1 LIMIT 20`],
  ['INV-4', 'Expired seat locks are not left LOCKED for long (older than 1 hour)', 'warning',
    `SELECT count(*)::int AS stale_locks FROM "TripSeat" WHERE status='LOCKED' AND "lockExpiresAt" < now() - interval '1 hour' HAVING count(*) > 0`],
  ['INV-5', 'One bus is never on two overlapping active trips', 'critical',
    `SELECT a.id AS trip_a, b.id AS trip_b FROM "Trip" a JOIN "Trip" b ON a."busId" = b."busId" AND a.id < b.id AND a."isActive" AND b."isActive" AND a."departureTime" < b."arrivalTime" AND b."departureTime" < a."arrivalTime" LIMIT 20`],
  ['INV-6', 'Booking owner equals the trip owner', 'critical',
    `SELECT b.id FROM "Booking" b JOIN "Trip" t ON t.id = b."tripId" WHERE b."ownerId" <> t."ownerId" LIMIT 20`],
  ['INV-7', 'Trip owner equals the bus owner', 'critical',
    `SELECT t.id FROM "Trip" t JOIN "Bus" bu ON bu.id = t."busId" WHERE t."ownerId" <> bu."ownerId" LIMIT 20`],
  ['INV-8', 'Trips run only on approved buses', 'warning',
    `SELECT t.id FROM "Trip" t JOIN "Bus" bu ON bu.id = t."busId" WHERE t."isActive" AND t."departureTime" > now() AND bu."approvalStatus" <> 'APPROVED' LIMIT 20`],
  ['AGR-1', 'No two ACTIVE agreement versions overlap for the same owner and scope', 'critical',
    `SELECT a1.id AS agreement_a, a2.id AS agreement_b FROM "OwnerAgreement" a1 JOIN "OwnerAgreement" a2 ON a1."ownerId" = a2."ownerId" AND a1.id < a2.id AND a1."scopeType" = a2."scopeType"
       AND a1."routeId" IS NOT DISTINCT FROM a2."routeId" AND a1."busId" IS NOT DISTINCT FROM a2."busId" AND a1."tripId" IS NOT DISTINCT FROM a2."tripId"
     JOIN "AgreementVersion" v1 ON v1."agreementId" = a1.id AND v1.status='ACTIVE' JOIN "AgreementVersion" v2 ON v2."agreementId" = a2.id AND v2.status='ACTIVE'
       AND v1."effectiveFrom" < COALESCE(v2."effectiveTo", 'infinity') AND v2."effectiveFrom" < COALESCE(v1."effectiveTo", 'infinity') LIMIT 20`],
  ['AGR-2', 'Agreement versions are numbered uniquely per agreement', 'critical',
    `SELECT "agreementId", version, count(*)::int FROM "AgreementVersion" GROUP BY 1,2 HAVING count(*) > 1`],
  ['CFG-1', 'One configuration row per (key, scope) – including GLOBAL rows with a NULL scope id', 'critical',
    `SELECT key, "scopeType", "scopeId", count(*)::int FROM "PlatformConfiguration" GROUP BY 1,2,3 HAVING count(*) > 1`],
  ['CFG-2', 'Every configuration row has an applied current version', 'warning',
    `SELECT c.key FROM "PlatformConfiguration" c WHERE NOT EXISTS (SELECT 1 FROM "ConfigurationVersion" v WHERE v."configurationId" = c.id AND v.version = c."currentVersion") LIMIT 20`],
  ['TEN-1', 'Staff belong to exactly one owner and hold an OWNER-scoped role', 'critical',
    `SELECT s."userId" FROM "OwnerStaff" s JOIN "Role" r ON r.id = s."roleId" WHERE r.scope <> 'OWNER' LIMIT 20`],
  ['TEN-2', 'Ledger rows reference an owner that exists (FK) and the owner of the transaction', 'critical',
    `SELECT l.id FROM "OwnerLedger" l JOIN "FinancialTransaction" t ON t.id = l."transactionId" WHERE t."ownerId" IS NOT NULL AND t."ownerId" <> l."ownerId" LIMIT 20`],
  ['SCH-1', 'Every table has a primary key', 'critical',
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relname <> '_prisma_migrations' AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype='p')`],
  ['SCH-2', 'Foreign-key columns are covered by an index (leading column) – performance of joins and deletes', 'warning',
    `SELECT c.conrelid::regclass::text AS "table", a.attname AS "column" FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype='f' AND array_length(c.conkey,1) = 1 AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1]) ORDER BY 1,2`],
  ['SCH-3', 'All migrations are applied and none failed', 'critical',
    `SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL`],
];

const FACTS = [
  ['Tables', `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'`],
  ['Foreign keys', `SELECT count(*)::int AS n FROM pg_constraint WHERE contype='f'`],
  ['Unique constraints / indexes', `SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname='public' AND indexdef LIKE 'CREATE UNIQUE%'`],
  ['CHECK constraints', `SELECT count(*)::int AS n FROM pg_constraint WHERE contype='c'`],
  ['Indexes', `SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname='public'`],
  ['Migrations applied', `SELECT count(*)::int AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL`],
  ['Financial transactions', `SELECT count(*)::int AS n FROM "FinancialTransaction"`],
  ['Owner ledger entries', `SELECT count(*)::int AS n FROM "OwnerLedger"`],
  ['Bookings', `SELECT count(*)::int AS n FROM "Booking"`],
];

const json = process.argv.includes('--json');
const out = { generatedAt: new Date().toISOString(), facts: {}, checks: [] };
let critical = 0;
try {
  for (const [name, sql] of FACTS) out.facts[name] = (await prisma.$queryRawUnsafe(sql))[0].n;
  for (const [id, title, severity, sql] of CHECKS) {
    let rows;
    try {
      rows = JSON.parse(JSON.stringify(await prisma.$queryRawUnsafe(sql), (_k, v) => (typeof v === 'bigint' ? Number(v) : v)));
    } catch (e) {
      rows = [{ error: String(e.message).split('\n').pop() }];
    }
    const ok = rows.length === 0;
    if (!ok && severity === 'critical') critical += 1;
    out.checks.push({ id, title, severity, ok, violations: rows.length, sample: rows.slice(0, 5) });
  }
} finally {
  await prisma.$disconnect();
}
if (json) console.log(JSON.stringify(out, null, 2));
else {
  console.log(`IPBS database integrity report – ${out.generatedAt}\n`);
  for (const [k, v] of Object.entries(out.facts)) console.log(`  ${k.padEnd(32)} ${v}`);
  console.log('');
  for (const c of out.checks) {
    console.log(`${c.ok ? 'PASS' : c.severity === 'critical' ? 'FAIL' : c.severity === 'warning' ? 'WARN' : 'INFO'}  ${c.id.padEnd(9)} ${c.title}${c.ok ? '' : `  → ${c.violations} row(s)`}`);
    if (!c.ok) console.log(`      ${JSON.stringify(c.sample).slice(0, 400)}`);
  }
  console.log(`\n${critical === 0 ? 'No critical violations.' : `${critical} CRITICAL check(s) failed.`}`);
}
process.exit(critical ? 1 : 0);
