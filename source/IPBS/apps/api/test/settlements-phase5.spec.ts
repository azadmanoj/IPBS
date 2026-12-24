import { bucketize } from '../src/finance/settlements.service';
import { toXlsx } from '../src/common/utils/xlsx';
import { toCsv } from '../src/common/utils';
import { Fixture, Harness, TestUser, boot, resetAndSeed } from './helpers/harness';
import { makeFinanceKit } from './commission.helpers';
import { pdf } from './owners.helpers';

/** Phase 5 – settlement payouts, statements and exports, expense receipts. */
describe('Settlements, payouts and statements (Phase 5)', () => {
  let h: Harness;
  let fx: Fixture;
  let f: ReturnType<typeof makeFinanceKit>;
  let admin: TestUser;
  let approver: TestUser;
  const prisma = () => h.prisma;
  const api = () => f.k.api;
  const ymd = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    h = await boot();
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    f = makeFinanceKit(h, fx);
    f.k.engine().invalidateAll();
    ({ admin, approver } = await f.k.baseUsers(fx));
    await f.k.setCfg('tax.rules', [{ code: 'GST', name: 'GST', percent: 18, appliesTo: 'FARE' }]);
    await f.k.setCfg('settlement.hold_days', 0);
  });

  /** Owner with an approved 10% agreement, a verified bank account and one paid booking whose earnings are already eligible. */
  const owner = async (code: string, seats: Array<'L1' | 'L2'> = ['L1']) => {
    const w = await f.ownerWithTrip(code);
    await f.seedAgreement(w.owner.id, [{ label: '10% commission', rate: 10, taxCodes: ['GST'] }]);
    await prisma().ownerBankAccount.create({
      data: { ownerId: w.owner.id, accountHolderName: `${code} Travels`, bankName: 'Test Bank', accountNumberEnc: 'enc:SECRET-ACCOUNT', accountLast4: '6789', ifscOrSwift: 'TEST0001234', isPrimary: true, verificationStatus: 'VERIFIED' },
    });
    const { booking } = await f.bookAndPay(w.fx2, fx.customer, seats);
    return { ...w, booking };
  };
  const create = (ownerId: string, from = ymd(-3), to = ymd(1)) => api().post('/admin/finance/settlements', admin.token, { ownerId, periodStart: from, periodEnd: to });
  const approved = async (ownerId: string, from?: string, to?: string) => {
    const s = await create(ownerId, from, to);
    expect(s.status).toBe(201);
    const id = s.body.data.id as string;
    expect((await api().post(`/admin/finance/settlements/${id}/submit`, admin.token, {})).status).toBe(201);
    expect((await api().post(`/admin/finance/settlements/${id}/approve`, approver.token, {})).status).toBe(201);
    return { id, net: s.body.data.netPayable as number };
  };
  const initiate = (id: string, user = admin, method = 'NEFT') => api().post(`/admin/finance/settlements/${id}/payouts`, user.token, { method });
  const confirm = (payoutId: string, reference: string, user = approver) => api().post(`/admin/finance/settlements/payouts/${payoutId}/confirm`, user.token, { reference });
  const ownerBalance = async (ownerId: string) => Math.round(Number((await prisma().ownerLedger.aggregate({ where: { ownerId }, _sum: { amount: true } }))._sum.amount ?? 0) * 100);
  const settlementOf = (id: string) => prisma().ownerSettlement.findUniqueOrThrow({ where: { id } });

  // ───────────────────────── Payout lifecycle ─────────────────────────

  describe('payout lifecycle', () => {
    it('a settlement becomes PAID only through a confirmed payout, and the ledger payout balances the owner to zero', async () => {
      const w = await owner('ST-1');
      const { id, net } = await approved(w.owner.id);
      expect(net).toBeGreaterThan(0);
      expect(await ownerBalance(w.owner.id)).toBe(Math.round(net * 100));

      const init = await initiate(id);
      expect(init.status).toBe(201);
      expect(init.body.data).toMatchObject({ status: 'INITIATED', amount: net, method: 'NEFT', bank: { accountLast4: '6789' } });
      expect((await settlementOf(id)).status).toBe('PAYOUT_PENDING'); // not paid yet
      expect(await prisma().financialTransaction.count({ where: { settlementId: id, kind: 'SETTLEMENT_PAYOUT' } })).toBe(0);

      const done = await confirm(init.body.data.id, 'UTR2026123001');
      expect(done.status).toBe(200);
      expect(done.body.data).toMatchObject({ status: 'CONFIRMED', reference: 'UTR2026123001' });
      expect(await settlementOf(id)).toMatchObject({ status: 'PAID', paymentReference: 'UTR2026123001' });

      const [txn] = await f.txns({ settlementId: id, kind: 'SETTLEMENT_PAYOUT' });
      expect(f.balanced(txn)).toBe(true);
      expect(await ownerBalance(w.owner.id)).toBe(0);
      // every ledger entry of the owner is linked to this settlement exactly once
      expect(await prisma().ownerLedger.count({ where: { ownerId: w.owner.id, settledIn: null } })).toBe(0);

      // replaying the same confirmation is harmless; a different reference is not accepted
      expect((await confirm(init.body.data.id, 'UTR2026123001')).status).toBe(200);
      expect((await confirm(init.body.data.id, 'UTR-OTHER-0002')).status).toBe(409);
      expect(await prisma().financialTransaction.count({ where: { settlementId: id, kind: 'SETTLEMENT_PAYOUT' } })).toBe(1);

      const payables = await api().get('/admin/reports/financial/owner-payables', admin.token, { ownerId: w.owner.id });
      expect(payables.body.data[0]).toMatchObject({ balance: 0, paidToDate: net });
    });

    it('there is no way to mark a settlement paid without a payout record', async () => {
      const w = await owner('ST-2');
      const { id } = await approved(w.owner.id);
      expect((await api().post(`/admin/finance/settlements/${id}/pay`, admin.token, { paymentReference: 'FREE-TEXT-1' })).status).toBe(404);
      expect((await settlementOf(id)).status).toBe('APPROVED');
      // an unapproved settlement cannot be paid out either
      const w2 = await owner('ST-2B');
      const draft = await create(w2.owner.id);
      expect((await initiate(draft.body.data.id)).status).toBe(409);
      expect((await api().post(`/admin/finance/settlements/${id}/payouts`, admin.token, { method: 'CARRIER_PIGEON' })).status).toBe(400);
    });

    it('the person who initiated the payout cannot confirm it; owners cannot pay themselves', async () => {
      const w = await owner('ST-3');
      const { id } = await approved(w.owner.id);
      const init = await initiate(id);
      const self = await confirm(init.body.data.id, 'UTR2026123002', admin);
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');
      expect((await settlementOf(id)).status).toBe('PAYOUT_PENDING');

      const ownerUser = await f.k.staff('BUS_OWNER', 'owner.st3@test.ipbs.dev', w.owner.id);
      expect((await initiate(id, ownerUser)).status).toBe(403);
      expect((await confirm(init.body.data.id, 'UTR2026123003', ownerUser)).status).toBe(403);
    });

    it('a bank reference can be recorded against one payout only', async () => {
      const a = await owner('ST-4A');
      const b = await owner('ST-4B');
      const sa = await approved(a.owner.id);
      const sb = await approved(b.owner.id);
      const pa = await initiate(sa.id);
      const pb = await initiate(sb.id);
      expect((await confirm(pa.body.data.id, 'UTR-SHARED-001')).status).toBe(200);
      const dup = await confirm(pb.body.data.id, 'UTR-SHARED-001');
      expect(dup.status).toBe(409);
      expect(dup.body.error.code).toBe('DUPLICATE_PAYMENT_REFERENCE');
      expect((await settlementOf(sb.id)).status).toBe('PAYOUT_PENDING');
      expect(await prisma().financialTransaction.count({ where: { settlementId: sb.id, kind: 'SETTLEMENT_PAYOUT' } })).toBe(0);
    });

    it('concurrent payout attempts produce one live payout and one ledger payout', async () => {
      const w = await owner('ST-5');
      const { id } = await approved(w.owner.id);
      const inits = await Promise.all(Array.from({ length: 5 }, () => initiate(id)));
      expect(inits.filter((r) => r.status === 201)).toHaveLength(1);
      expect(await prisma().settlementPayout.count({ where: { settlementId: id } })).toBe(1);
      const payoutId = inits.find((r) => r.status === 201)!.body.data.id as string;
      const confirms = await Promise.all(Array.from({ length: 4 }, () => confirm(payoutId, 'UTR2026123005')));
      expect(confirms.every((r) => r.status === 200)).toBe(true);
      expect(await prisma().financialTransaction.count({ where: { settlementId: id, kind: 'SETTLEMENT_PAYOUT' } })).toBe(1);
      expect(await ownerBalance(w.owner.id)).toBe(0);
    });

    it('a failed payout leaves the ledger untouched and the settlement payable again', async () => {
      const w = await owner('ST-6');
      const { id, net } = await approved(w.owner.id);
      const first = await initiate(id);
      const failed = await api().post(`/admin/finance/settlements/payouts/${first.body.data.id}/fail`, admin.token, { reason: 'Beneficiary account closed' });
      expect(failed.body.data).toMatchObject({ status: 'FAILED', failureReason: 'Beneficiary account closed' });
      expect((await settlementOf(id)).status).toBe('APPROVED');
      expect(await ownerBalance(w.owner.id)).toBe(Math.round(net * 100));
      expect((await confirm(first.body.data.id, 'UTR2026123006')).status).toBe(409); // a failed payout cannot be confirmed

      const second = await initiate(id);
      expect(second.status).toBe(201);
      expect((await confirm(second.body.data.id, 'UTR2026123007')).status).toBe(200);
      expect(await ownerBalance(w.owner.id)).toBe(0);
      expect(await prisma().settlementPayout.count({ where: { settlementId: id } })).toBe(2);
    });

    it('a payout returned by the bank is reversed through new entries, and the money flows into the next settlement', async () => {
      const w = await owner('ST-7');
      const { id, net } = await approved(w.owner.id);
      const init = await initiate(id);
      await confirm(init.body.data.id, 'UTR2026123008');
      expect(await ownerBalance(w.owner.id)).toBe(0);

      const rev = await api().post(`/admin/finance/settlements/payouts/${init.body.data.id}/reverse`, admin.token, { reason: 'Returned by beneficiary bank' });
      expect(rev.status).toBe(200);
      expect(rev.body.data.status).toBe('REVERSED');
      expect(await settlementOf(id)).toMatchObject({ status: 'REVERSED' });
      expect(await ownerBalance(w.owner.id)).toBe(Math.round(net * 100)); // owed to the owner again
      const [reversal] = await f.txns({ settlementId: id, kind: 'REVERSAL' });
      expect(f.balanced(reversal)).toBe(true);
      // the original payout transaction is untouched
      expect(await prisma().financialTransaction.count({ where: { settlementId: id, kind: 'SETTLEMENT_PAYOUT' } })).toBe(1);
      // twice is not possible
      expect((await api().post(`/admin/finance/settlements/payouts/${init.body.data.id}/reverse`, admin.token, { reason: 'Again' })).status).toBe(409);

      const next = await create(w.owner.id, ymd(1), ymd(3));
      expect(next.status).toBe(201);
      expect(next.body.data).toMatchObject({ netPayable: net, adjustments: net });
    });

    it('a settlement is created once per owner and period, and no ledger entry is ever settled twice', async () => {
      const w = await owner('ST-8');
      const results = await Promise.all(Array.from({ length: 5 }, () => create(w.owner.id)));
      expect(results.filter((r) => r.body.data.outcome === 'CREATED')).toHaveLength(1);
      expect(await prisma().ownerSettlement.count({ where: { ownerId: w.owner.id } })).toBe(1);
      // a later period overlapping the same entries has nothing left to settle
      const again = await create(w.owner.id, ymd(-3), ymd(2));
      expect(again.body.data).toMatchObject({ outcome: 'NOTHING_TO_SETTLE' });
      const links = await prisma().settlementLedgerLink.findMany({ where: { settlement: { ownerId: w.owner.id } } });
      expect(new Set(links.map((l) => l.ledgerEntryId)).size).toBe(links.length);
    });

    it('cancelling a settlement whose payout failed releases its entries; one with a payout in progress cannot be cancelled', async () => {
      const w = await owner('ST-9');
      const { id } = await approved(w.owner.id);
      const init = await initiate(id);
      expect((await api().post(`/admin/finance/settlements/${id}/cancel`, admin.token, { reason: 'Changed my mind' })).status).toBe(409);
      await api().post(`/admin/finance/settlements/payouts/${init.body.data.id}/fail`, admin.token, { reason: 'Rejected' });
      expect((await api().post(`/admin/finance/settlements/${id}/cancel`, admin.token, { reason: 'Re-issue with fresh period' })).status).toBe(201);
      expect(await prisma().ownerLedger.count({ where: { ownerId: w.owner.id, settledIn: null } })).toBeGreaterThan(0);
      expect((await create(w.owner.id)).status).toBe(201);
    });

    it('records every step in the audit trail', async () => {
      const w = await owner('ST-10');
      const { id } = await approved(w.owner.id);
      const init = await initiate(id);
      await confirm(init.body.data.id, 'UTR2026123010');
      const actions = (await f.k.audits({ ownerId: w.owner.id })).map((a) => a.action);
      expect(actions).toEqual(expect.arrayContaining(['SETTLEMENT_CREATED', 'SETTLEMENT_APPROVED', 'SETTLEMENT_PAYOUT_INITIATED', 'SETTLEMENT_PAID']));
    });
  });

  // ───────────────────────── Statements ─────────────────────────

  describe('statements and exports', () => {
    it('the statement adds up to the net payable and never shows the account number', async () => {
      const w = await owner('SS-1', ['L1', 'L2']);
      const { id, net } = await approved(w.owner.id);
      const res = await api().get(`/admin/finance/settlements/${id}/statement`, admin.token);
      expect(res.status).toBe(200);
      const st = res.body.data;
      const lines = st.lines.reduce((n: number, l: { amount: number }) => n + Math.round(l.amount * 100), 0);
      expect(lines).toBe(Math.round(net * 100));
      const b = st.breakdown;
      expect(Math.round((b.grossCollections - b.commission - b.taxes - b.refunds - b.expensesDeducted + b.adjustments) * 100)).toBe(Math.round(net * 100));
      expect(st.bank).toEqual({ accountHolderName: 'SS-1 Travels', bankName: 'Test Bank', accountLast4: '6789' });
      expect(JSON.stringify(res.body)).not.toMatch(/SECRET-ACCOUNT|accountNumber/);
      expect(st.lines.some((l: { pnr: string | null }) => l.pnr === w.booking.pnr)).toBe(true);
    });

    it('downloads CSV and Excel with the same rows, only with reports.export', async () => {
      const w = await owner('SS-2');
      const { id } = await approved(w.owner.id);
      const csv = await api().binary(`/admin/finance/settlements/${id}/statement?format=csv`, admin.token);
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      expect(csv.body.toString('utf8').split('\n')[0]).toBe('Date,Type,Category,Booking,Description,Amount,Currency');
      const xlsx = await api().binary(`/admin/finance/settlements/${id}/statement?format=xlsx`, admin.token);
      expect(xlsx.status).toBe(200);
      expect(xlsx.headers['content-type']).toContain('spreadsheetml');
      expect(xlsx.body.subarray(0, 2).toString()).toBe('PK');
      expect(xlsx.body.toString('latin1')).toContain('xl/worksheets/sheet2.xml'); // entries + summary

      const viewer = await f.k.customPlatformUser('SettlementViewer', ['settlements.view']);
      expect((await api().get(`/admin/finance/settlements/${id}/statement`, viewer.token)).status).toBe(200);
      expect((await api().binary(`/admin/finance/settlements/${id}/statement?format=csv`, viewer.token)).status).toBe(403);
      expect((await api().binary(`/admin/finance/settlements/${id}/statement?format=xlsx`, viewer.token)).status).toBe(403);
    });

    it('owners read only their own settlements and statements', async () => {
      const A = await owner('SS-3A');
      const B = await owner('SS-3B');
      const sa = await approved(A.owner.id);
      const ownerA = await f.k.staff('BUS_OWNER', 'owner.ss3a@test.ipbs.dev', A.owner.id);
      const ownerB = await f.k.staff('BUS_OWNER', 'owner.ss3b@test.ipbs.dev', B.owner.id);
      expect((await api().get(`/admin/finance/settlements/${sa.id}/statement`, ownerA.token)).status).toBe(200);
      expect((await api().binary(`/admin/finance/settlements/${sa.id}/statement?format=csv`, ownerA.token)).status).toBe(200);
      expect((await api().get(`/admin/finance/settlements/${sa.id}/statement`, ownerB.token)).status).toBe(404);
      expect((await api().get(`/admin/finance/settlements/${sa.id}`, ownerB.token)).status).toBe(404);
      expect((await api().get(`/admin/finance/settlements/${sa.id}/payouts`, ownerB.token)).status).toBe(404);
      expect((await api().binary(`/admin/finance/settlements/${sa.id}/statement?format=xlsx`, ownerB.token)).status).toBe(404);
    });
  });

  describe('rounding and exports', () => {
    it('bucketises to the paisa: the net payable is the exact sum of the entries', () => {
      const entries = [
        { entryType: 'TICKET_FARE', amount: 333.33 }, { entryType: 'TICKET_FARE', amount: 333.33 }, { entryType: 'TICKET_FARE', amount: 333.34 },
        { entryType: 'COMMISSION', amount: -99.99 }, { entryType: 'COMMISSION_TAX', amount: -18 }, { entryType: 'REFUND_FARE', amount: -0.01 }, { entryType: 'ADJUSTMENT', amount: 0.07 },
      ] as never[];
      const b = bucketize(entries);
      expect(b.netPayable).toBe(Math.round(entries.reduce((n: number, e: { amount: number }) => n + Math.round(e.amount * 100), 0)));
      expect(b).toMatchObject({ grossCollections: 100000, commission: 9999, taxes: 1800, refunds: 1, adjustments: 7 });
    });

    it('neutralises spreadsheet formulas in exported text and writes a well-formed workbook', () => {
      const csv = toCsv([{ payee: '=HYPERLINK("http://evil")', note: '+1+1', amount: -5, ok: 'plain' }]);
      expect(csv.split('\n')[1]).toBe(`"'=HYPERLINK(""http://evil"")",'+1+1,-5,plain`);
      const xlsx = toXlsx([{ name: 'A/B:C', rows: [{ a: '=1+1', b: 2, c: new Date('2026-01-02T00:00:00Z') }] }]);
      const text = xlsx.toString('latin1');
      expect(xlsx.subarray(0, 2).toString()).toBe('PK');
      expect(text).toContain('[Content_Types].xml');
      expect(text).toContain('xl/workbook.xml');
    });
  });

  // ───────────────────────── Expenses ─────────────────────────

  describe('expense receipts and P&L', () => {
    const category = async () => (await prisma().expenseCategory.findFirstOrThrow({ where: { kind: 'EXPENSE', isActive: true } })).id;
    const newExpense = async (user: TestUser, amount = 500, extra: Record<string, unknown> = {}) => {
      const res = await api().post('/admin/finance/expenses', user.token, { categoryId: await category(), amount, incurredOn: ymd(0), description: 'Diesel', payee: 'Fuel Station', ...extra });
      expect(res.status).toBe(201);
      return res.body.data as { id: string };
    };
    const upload = (token: string, id: string, file: Buffer = pdf(), name = 'bill.pdf', mime = 'application/pdf') =>
      api().call('post', `/admin/finance/expenses/${id}/receipts`, { token }).attach('file', file, { filename: name, contentType: mime });

    it('stores receipts through the central upload policy and serves them only to the owner', async () => {
      const A = await owner('EX-A');
      const B = await owner('EX-B');
      const ownerA = await f.k.staff('BUS_OWNER', 'owner.exa@test.ipbs.dev', A.owner.id);
      const ownerB = await f.k.staff('BUS_OWNER', 'owner.exb@test.ipbs.dev', B.owner.id);
      const exp = await newExpense(ownerA);

      const ok = await upload(ownerA.token, exp.id);
      expect(ok.status).toBe(201);
      expect(ok.body.data).toMatchObject({ fileName: 'bill.pdf', mimeType: 'application/pdf' });
      expect(ok.body.data.storagePath).toBeUndefined();
      // declared type and name are irrelevant: content decides
      expect((await upload(ownerA.token, exp.id, Buffer.from('MZ\u0090 not a pdf'), 'bill.pdf')).status).toBe(400);
      expect((await upload(ownerA.token, exp.id, Buffer.from('plain text'), 'note.txt', 'text/plain')).status).toBe(400);

      const list = await api().get(`/admin/finance/expenses/${exp.id}/receipts`, ownerA.token);
      expect(list.body.data).toHaveLength(1);
      const dl = await api().binary(`/admin/finance/expenses/${exp.id}/receipts/${ok.body.data.id}/download`, ownerA.token);
      expect(dl.status).toBe(200);
      expect(dl.body.subarray(0, 5).toString()).toBe('%PDF-');

      // another owner cannot list, download, upload or delete
      expect((await api().get(`/admin/finance/expenses/${exp.id}/receipts`, ownerB.token)).status).toBe(404);
      expect((await api().binary(`/admin/finance/expenses/${exp.id}/receipts/${ok.body.data.id}/download`, ownerB.token)).status).toBe(404);
      expect((await upload(ownerB.token, exp.id)).status).toBe(404);
      expect((await api().call('delete', `/admin/finance/expenses/${exp.id}/receipts/${ok.body.data.id}`, { token: ownerB.token })).status).toBe(404);
    });

    it('receipts are required before submission when configured, and are frozen once submitted', async () => {
      const A = await owner('EX-C');
      const ownerA = await f.k.staff('BUS_OWNER', 'owner.exc@test.ipbs.dev', A.owner.id);
      await f.k.setCfg('finance.expense_receipts_required', true);
      await f.k.setCfg('finance.expense_receipt_threshold', 1000);
      const small = await newExpense(ownerA, 999);
      expect((await api().post(`/admin/finance/expenses/${small.id}/submit`, ownerA.token, {})).status).toBe(201); // below the threshold

      const big = await newExpense(ownerA, 1000);
      const blocked = await api().post(`/admin/finance/expenses/${big.id}/submit`, ownerA.token, {});
      expect(blocked.status).toBe(409);
      expect(blocked.body.error.code).toBe('RECEIPT_REQUIRED');
      const rec = await upload(ownerA.token, big.id);
      expect((await api().post(`/admin/finance/expenses/${big.id}/submit`, ownerA.token, {})).status).toBe(201);
      expect((await upload(ownerA.token, big.id)).status).toBe(409);
      expect((await api().call('delete', `/admin/finance/expenses/${big.id}/receipts/${rec.body.data.id}`, { token: ownerA.token })).status).toBe(409);
    });

    it('limits the number of receipts per expense', async () => {
      const A = await owner('EX-D');
      const ownerA = await f.k.staff('BUS_OWNER', 'owner.exd@test.ipbs.dev', A.owner.id);
      await f.k.setCfg('finance.expense_receipt_max_files', 2);
      const exp = await newExpense(ownerA);
      expect((await upload(ownerA.token, exp.id)).status).toBe(201);
      expect((await upload(ownerA.token, exp.id)).status).toBe(201);
      const third = await upload(ownerA.token, exp.id);
      expect(third.status).toBe(409);
      expect(third.body.error.code).toBe('TOO_MANY_RECEIPTS');
    });

    it('approved expenses reduce the owner profit, drafts do not; whether they touch the payable follows the agreement', async () => {
      const A = await owner('EX-E');
      const ownerA = await f.k.staff('BUS_OWNER', 'owner.exe@test.ipbs.dev', A.owner.id);
      await newExpense(ownerA, 111); // stays a draft
      const exp = await newExpense(ownerA, 400);
      await api().post(`/admin/finance/expenses/${exp.id}/submit`, ownerA.token, {});
      expect((await api().post(`/admin/finance/expenses/${exp.id}/approve`, approver.token, {})).status).toBe(201);

      const before = await ownerBalance(A.owner.id);
      const pnl = await api().get('/admin/reports/financial/expenses-pnl', admin.token, { ownerId: A.owner.id, from: ymd(-1), to: ymd(1) });
      expect(pnl.status).toBe(200);
      const row = pnl.body.data[0];
      expect(row.expenses).toBe(400); // only the approved one
      expect(row.profitOrLoss).toBeCloseTo(row.netRevenue - row.commissionAndFees - 400, 2);
      // default agreement terms (deductExpenses: false): an owner-paid expense never changes what the platform owes
      await new Promise((r) => setTimeout(r, 200));
      expect(await ownerBalance(A.owner.id)).toBe(before);
      expect(await prisma().ownerLedger.count({ where: { ownerId: A.owner.id, entryType: 'EXPENSE' } })).toBe(0);
    });
  });
});
