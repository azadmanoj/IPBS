/**
 * Read-only financial reconciliation report for the current database (SELECT statements only).
 *
 *   node scripts/financial-reconciliation-report.mjs          # human readable
 *   node scripts/financial-reconciliation-report.mjs --json
 *
 * It reports what IS in the ledger and separately what is NOT (legacy, unposted, pending) – it never estimates or invents history.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.DATABASE_URL && fs.existsSync(path.join(root, '.env'))) {
  for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const { PrismaClient } = createRequire(path.join(root, 'packages/prisma/package.json'))('@prisma/client');
const prisma = new PrismaClient();
const q = async (sql) => JSON.parse(JSON.stringify(await prisma.$queryRawUnsafe(sql), (_k, v) => (typeof v === 'bigint' ? Number(v) : v && v.constructor?.name === 'Decimal' ? Number(v) : v)));
const n = (x) => Math.round(Number(x ?? 0) * 100) / 100;

try {
  const trial = await q(`SELECT account, COALESCE(SUM(amount) FILTER (WHERE direction='DEBIT'),0) AS debit, COALESCE(SUM(amount) FILTER (WHERE direction='CREDIT'),0) AS credit FROM "FinancialTransactionLine" GROUP BY account ORDER BY account`);
  const owners = await q(`
    SELECT o.code, o."displayName" AS owner,
      COALESCE(SUM(l.amount) FILTER (WHERE l."entryType"='TICKET_FARE'),0) AS fare,
      COALESCE(-SUM(l.amount) FILTER (WHERE l."entryType" IN ('COMMISSION','COMMISSION_REVERSAL','REGISTRATION_FEE','SUBSCRIPTION_FEE','PROFIT_SHARE')),0) AS commission,
      COALESCE(-SUM(l.amount) FILTER (WHERE l."entryType" IN ('COMMISSION_TAX','COMMISSION_TAX_REVERSAL','FEE_TAX')),0) AS tax_on_commission,
      COALESCE(-SUM(l.amount) FILTER (WHERE l."entryType"='REFUND_FARE'),0) AS refunds,
      COALESCE(-SUM(l.amount) FILTER (WHERE l."entryType" IN ('EXPENSE','INCOME')),0) AS expenses_via_platform,
      COALESCE(SUM(l.amount) FILTER (WHERE l."entryType" IN ('ADJUSTMENT','PAYOUT_REVERSAL')),0) AS adjustments,
      COALESCE(-SUM(l.amount) FILTER (WHERE l."entryType"='SETTLEMENT_PAYOUT'),0) AS paid_out,
      COALESCE(SUM(l.amount),0) AS payable_balance
    FROM "BusOwner" o LEFT JOIN "OwnerLedger" l ON l."ownerId"=o.id GROUP BY o.id ORDER BY o.code`);
  const legacy = await q(`SELECT o.code, count(*)::int AS payments, COALESCE(SUM(p.amount),0) AS amount FROM "FinancialPosting" fp JOIN "Payment" p ON p.id = fp."paymentId" JOIN "Booking" b ON b.id = p."bookingId" JOIN "BusOwner" o ON o.id = b."ownerId" WHERE fp.status='LEGACY' AND fp.kind='COLLECTION' GROUP BY o.code ORDER BY o.code`);
  const postings = await q(`SELECT kind, status, count(*)::int AS n FROM "FinancialPosting" GROUP BY 1,2 ORDER BY 1,2`);
  const settlements = await q(`SELECT status, count(*)::int AS n, COALESCE(SUM("netPayable"),0) AS net FROM "OwnerSettlement" GROUP BY 1 ORDER BY 1`);
  const refunds = await q(`SELECT status, count(*)::int AS n, COALESCE(SUM(amount),0) AS amount FROM "Refund" GROUP BY 1 ORDER BY 1`);
  const payments = await q(`SELECT status, count(*)::int AS n, COALESCE(SUM(amount),0) AS amount FROM "Payment" GROUP BY 1 ORDER BY 1`);
  const platform = await q(`SELECT COALESCE(SUM(amount) FILTER (WHERE account='PLATFORM_REVENUE' AND direction='CREDIT'),0) - COALESCE(SUM(amount) FILTER (WHERE account='PLATFORM_REVENUE' AND direction='DEBIT'),0) AS platform_revenue,
      COALESCE(SUM(amount) FILTER (WHERE account='TAX_PAYABLE' AND direction='CREDIT'),0) - COALESCE(SUM(amount) FILTER (WHERE account='TAX_PAYABLE' AND direction='DEBIT'),0) AS tax_payable FROM "FinancialTransactionLine"`);
  const report = { generatedAt: new Date().toISOString(), trialBalance: trial.map((t) => ({ account: t.account, debit: n(t.debit), credit: n(t.credit) })), owners: owners.map((o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? n(v) : v]))), legacyUnposted: legacy.map((l) => ({ ...l, amount: n(l.amount) })), postings, settlements: settlements.map((s) => ({ ...s, net: n(s.net) })), refunds: refunds.map((s) => ({ ...s, amount: n(s.amount) })), payments: payments.map((s) => ({ ...s, amount: n(s.amount) })), platform: { revenue: n(platform[0].platform_revenue), taxPayable: n(platform[0].tax_payable) } };
  const totalDebit = report.trialBalance.reduce((a, t) => a + t.debit, 0);
  const totalCredit = report.trialBalance.reduce((a, t) => a + t.credit, 0);
  report.trialBalanceTotals = { debit: n(totalDebit), credit: n(totalCredit), balanced: Math.round(totalDebit * 100) === Math.round(totalCredit * 100) };
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else {
    const t = (rows) => console.table(rows);
    console.log(`IPBS financial reconciliation – ${report.generatedAt}\n\nTrial balance (all ledger lines)`);
    t(report.trialBalance);
    console.log(`Totals: debit ${report.trialBalanceTotals.debit}  credit ${report.trialBalanceTotals.credit}  → ${report.trialBalanceTotals.balanced ? 'BALANCED' : 'NOT BALANCED'}`);
    console.log('\nOwner payable lifecycle (posted ledger only)'); t(report.owners);
    console.log('\nPayments'); t(report.payments); console.log('Refunds'); t(report.refunds); console.log('Settlements'); t(report.settlements);
    console.log('\nFinancial postings by state'); t(report.postings);
    console.log('\nNOT in the ledger – legacy bookings (pre-finalisation, released only through the controlled process)'); t(report.legacyUnposted);
    console.log(`Platform revenue ${report.platform.revenue}, tax payable ${report.platform.taxPayable}`);
  }
  process.exit(report.trialBalanceTotals.balanced ? 0 : 1);
} finally {
  await prisma.$disconnect();
}
