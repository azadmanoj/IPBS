import { Download } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Pagination, Table, td, th } from '@/components/admin-ui';
import { OwnerSelect } from '@/components/owner-select';
import { ReasonDialog } from '@/components/reason-dialog';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Alert, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCan, useOwnerScope } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { financeApi } from '@/lib/clients/finance';
import { settlementsApi, type Payout, type SettlementStatement } from '@/lib/clients/payments';
import { fmtAmount, fmtDate, fmtDateTime, titleCase, todayIst } from '@/lib/format';
import { settlementActions, type SettlementActionId } from '@/lib/settlement-actions';

const STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PAYOUT_PENDING', 'PAID', 'CANCELLED', 'REVERSED'];

function InitiateDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useSubmit();
  const methods = useAsync((s) => settlementsApi.payoutMethods(s), []);
  const [method, setMethod] = useState('');
  const chosen = method || methods.data?.[0] || '';
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Initiate payout" description="Records the intent to transfer the net payable to the owner's verified bank account. The settlement is not marked paid until the bank reference is confirmed." className="max-w-md">
      {methods.error && <ErrorState message={methods.error} onRetry={methods.reload} />}
      <Field label="Payout method" htmlFor="po-method"><Select id="po-method" value={chosen} onChange={(e) => setMethod(e.target.value)}>{(methods.data ?? []).map((m) => <option key={m} value={m}>{titleCase(m)}</option>)}</Select></Field>
      <div className="mt-5 flex justify-end gap-3">
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button loading={busy} disabled={!chosen} onClick={async () => { const r = await run(() => settlementsApi.initiatePayout(id, chosen), { success: 'Payout initiated – confirm it once the bank has paid.' }); if (r.ok) { onDone(); onClose(); } }}>Initiate payout</Button>
      </div>
    </Dialog>
  );
}

function ConfirmPayoutDialog({ payout, onClose, onDone }: { payout: Payout; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useSubmit();
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(todayIst());
  const [touched, setTouched] = useState(false);
  const valid = /^[A-Za-z0-9][A-Za-z0-9\-_/]{5,59}$/.test(reference);
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Confirm payout" description={`Enter the bank's reference for the transfer of ${fmtAmount(payout.amount, payout.currency)} to ${payout.bank.bankName ?? 'the owner'} ****${payout.bank.accountLast4 ?? ''}. A different user than the one who initiated the payout must confirm it.`} className="max-w-md">
      <div className="space-y-4">
        <Field label="Bank reference (UTR)" htmlFor="po-ref" error={touched && !valid ? '6–60 letters, digits, - _ /' : undefined}><Input id="po-ref" value={reference} onChange={(e) => setReference(e.target.value.trim())} autoFocus /></Field>
        <Field label="Paid on" htmlFor="po-date"><Input id="po-date" type="date" max={todayIst()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
      </div>
      <div className="mt-5 flex justify-end gap-3">
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button loading={busy} onClick={async () => { setTouched(true); if (!valid) return; const r = await run(() => settlementsApi.confirmPayout(payout.id, reference, paidOn || undefined), { success: 'Payout confirmed – settlement marked paid.' }); if (r.ok) { onDone(); onClose(); } }}>Confirm payout</Button>
      </div>
    </Dialog>
  );
}

const ACTION_LABEL: Record<SettlementActionId, string> = { submit: 'Submit for approval', approve: 'Approve', initiate: 'Initiate payout', confirm: 'Confirm payout', fail: 'Mark payout failed', reverse: 'Reverse payout', cancel: 'Cancel settlement' };

function SettlementDialog({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { isPlatform } = useOwnerScope();
  const canManage = useCan('settlements.manage');
  const canApprove = useCan('settlements.approve');
  const canPayout = useCan('settlements.payout') && isPlatform;
  const canExport = useCan('reports.export');
  const { run, busy } = useSubmit();
  const st = useAsync((s) => settlementsApi.statement(id, s), [id]);
  const [dialog, setDialog] = useState<SettlementActionId | null>(null);
  const d: SettlementStatement | null = st.data ?? null;
  const live = d?.payouts.find((p) => p.status === 'INITIATED' || p.status === 'CONFIRMED') ?? null;
  const actions = d ? settlementActions(d.settlement.status, { manage: canManage, approve: canApprove, payout: canPayout }, live?.status ?? null) : [];
  const done = () => { st.reload(); onChanged(); };
  const direct = async (a: 'submit' | 'approve') => { await run(async () => { await (a === 'submit' ? settlementsApi.submit(id) : settlementsApi.approve(id)); done(); }, { success: a === 'submit' ? 'Submitted for approval.' : 'Settlement approved.' }); };
  const download = (format: 'csv' | 'xlsx') => run(() => settlementsApi.downloadStatement(id, format, `settlement-${d?.settlement.owner.code ?? id}`), { success: `${format.toUpperCase()} downloaded.` });

  return (
    <Dialog open onClose={onClose} title={d ? `Settlement – ${d.settlement.owner.displayName}` : 'Settlement'} description={d ? `${fmtDate(d.settlement.periodStart)} – ${fmtDate(d.settlement.periodEnd)} · ${titleCase(d.settlement.frequency)}` : undefined} className="max-w-3xl">
      {st.error && <ErrorState message={st.error} onRetry={st.reload} />}
      {!d && !st.error && <Skeleton className="h-64 rounded-card" />}
      {d && (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap items-center gap-3"><StatusBadge status={d.settlement.status} />{d.settlement.paymentReference && <span className="text-xs text-muted">Bank ref {d.settlement.paymentReference}</span>}{d.bank && <span className="text-xs text-muted">to {d.bank.bankName} ****{d.bank.accountLast4}</span>}</div>
          <dl className="grid gap-2 rounded-xl bg-slate-50 p-4 sm:grid-cols-3">
            {([['Ticket collections', d.breakdown.grossCollections, 1], ['Commission & fees', d.breakdown.commission, -1], ['Taxes on commission', d.breakdown.taxes, -1], ['Refunds', d.breakdown.refunds, -1], ['Expenses / income via platform', d.breakdown.expensesDeducted, -1], ['Adjustments', d.breakdown.adjustments, 1]] as const).map(([label, v, sign]) => (
              <div key={label}><dt className="text-xs font-semibold uppercase text-muted">{label}</dt><dd className="font-semibold">{sign < 0 && v !== 0 ? '− ' : ''}{fmtAmount(Math.abs(v), d.settlement.currency)}</dd></div>
            ))}
            <div className="sm:col-span-3 border-t border-line pt-2"><dt className="text-xs font-semibold uppercase text-muted">Net payable</dt><dd className="text-xl font-extrabold text-brand">{fmtAmount(d.breakdown.netPayable, d.settlement.currency)}</dd></div>
          </dl>

          <div>
            <p className="mb-1 text-xs font-bold uppercase text-muted">Payouts</p>
            {d.payouts.length === 0 ? <p className="text-muted">No payout yet.</p> : d.payouts.map((p) => (
              <div key={p.id} className="mb-2 rounded-lg border border-line p-3">
                <p className="flex flex-wrap items-center gap-2"><StatusBadge status={p.status} /><b>{fmtAmount(p.amount, p.currency)}</b> <span className="text-xs text-muted">{titleCase(p.method)} · initiated {fmtDateTime(p.createdAt)}</span></p>
                {p.reference && <p className="text-xs">Bank reference <span className="font-mono">{p.reference}</span>{p.paidOn ? ` · paid ${fmtDate(p.paidOn)}` : ''}</p>}
                {p.failureReason && <p className="text-xs text-danger">Failed: {p.failureReason}</p>}
                {p.reversalReason && <p className="text-xs text-danger">Reversed: {p.reversalReason}</p>}
              </div>
            ))}
          </div>

          <div>
            <p className="mb-1 text-xs font-bold uppercase text-muted">Entries settled ({d.lines.length})</p>
            <div className="max-h-56 overflow-auto rounded-lg border border-line">
              <table className="w-full text-xs"><thead className="sticky top-0 bg-slate-50"><tr><th className="px-3 py-2 text-left">Date</th><th className="px-3 py-2 text-left">Type</th><th className="px-3 py-2 text-left">Booking</th><th className="px-3 py-2 text-right">Amount</th></tr></thead>
                <tbody className="divide-y divide-line">{d.lines.map((l, i) => <tr key={i}><td className="px-3 py-1.5 whitespace-nowrap">{fmtDate(l.date)}</td><td className="px-3 py-1.5">{titleCase(l.type)}</td><td className="px-3 py-1.5 font-mono">{l.pnr ?? '—'}</td><td className="px-3 py-1.5 text-right">{fmtAmount(l.amount, d.settlement.currency)}</td></tr>)}</tbody></table>
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            {canExport && <><Button variant="outline" size="sm" disabled={busy} onClick={() => download('csv')}><Download className="mr-1 h-4 w-4" /> CSV</Button><Button variant="outline" size="sm" disabled={busy} onClick={() => download('xlsx')}><Download className="mr-1 h-4 w-4" /> Excel</Button></>}
            {actions.map((a) => (
              <Button key={a} size="sm" variant={a === 'cancel' || a === 'fail' || a === 'reverse' ? 'ghost' : 'primary'} className={a === 'cancel' || a === 'fail' || a === 'reverse' ? 'text-danger hover:bg-red-50' : ''} disabled={busy}
                onClick={() => (a === 'submit' || a === 'approve' ? direct(a) : setDialog(a))}>{ACTION_LABEL[a]}</Button>
            ))}
          </div>
        </div>
      )}
      {dialog === 'initiate' && <InitiateDialog id={id} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === 'confirm' && live && <ConfirmPayoutDialog payout={live} onClose={() => setDialog(null)} onDone={done} />}
      <ReasonDialog open={dialog === 'cancel'} title="Cancel settlement" danger confirmLabel="Cancel settlement" message="Its entries are released so the next settlement picks them up again." success="Settlement cancelled." onConfirm={async (r) => { await settlementsApi.cancel(id, r); done(); }} onClose={() => setDialog(null)} />
      <ReasonDialog open={dialog === 'fail' && !!live} title="Mark payout failed" danger confirmLabel="Mark failed" label="What did the bank report" message="Nothing is posted to the ledger. The settlement becomes payable again." success="Payout marked failed." onConfirm={async (r) => { await settlementsApi.failPayout(live!.id, r); done(); }} onClose={() => setDialog(null)} />
      <ReasonDialog open={dialog === 'reverse' && !!live} title="Reverse payout" danger confirmLabel="Reverse payout" label="Why was it returned" message="Use when the bank returned a payout that was already confirmed. A reversing ledger transaction is posted and the amount flows into the owner's next settlement." success="Payout reversed." onConfirm={async (r) => { await settlementsApi.reversePayout(live!.id, r); done(); }} onClose={() => setDialog(null)} />
    </Dialog>
  );
}

export function SettlementsTab({ initialStatus }: { initialStatus: string }) {
  const { isPlatform } = useOwnerScope();
  const canManage = useCan('settlements.manage');
  const { run, busy } = useSubmit();
  const [status, setStatus] = useState(initialStatus);
  const [ownerId, setOwnerId] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const list = useAsync((s) => financeApi.settlements({ page, status: status || undefined, ownerId: ownerId || undefined }, s), [page, status, ownerId]);
  const generate = () => run(async () => { const r = await settlementsApi.generate(ownerId || undefined); list.reload(); return r; }, { success: 'Settlement generation finished.' });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-52"><label htmlFor="st-status" className="mb-1 block text-xs font-semibold text-muted">Status</label><Select id="st-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option>{STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select></div>
        {isPlatform && <div className="w-56"><label htmlFor="st-owner" className="mb-1 block text-xs font-semibold text-muted">Owner</label><OwnerSelect id="st-owner" allowAll value={ownerId} onChange={(v) => { setOwnerId(v); setPage(1); }} /></div>}
        {canManage && isPlatform && <Button variant="outline" className="ml-auto" loading={busy} onClick={generate}>Generate settlements now</Button>}
      </div>
      <Alert tone="info" className="mb-4">Workflow: <b>submit → approve</b> (different person) <b>→ initiate payout → confirm with the bank reference</b> (different person from the initiator). A settlement is only <b>Paid</b> once a payout is confirmed with its bank reference.</Alert>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-48 rounded-card" />}
      {list.data?.items.length === 0 && <EmptyState title="No settlements" description="Settlements appear once an owner's earnings are settled for a period." />}
      {list.data && list.data.items.length > 0 && (
        <>
          <Table minWidth={1000}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Owner', 'Period', 'Gross', 'Commission', 'Taxes', 'Refunds', 'Expenses', 'Adjustments', 'Net payable', 'Status', ''].map((h, i) => <th key={`${h}${i}`} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((s) => (
                <tr key={s.id}>
                  <td className={`${td} font-semibold`}>{isPlatform ? <Link to={`/owners/${s.ownerId}`} className="text-brand hover:underline">{s.owner?.displayName ?? s.ownerId.slice(0, 8)}</Link> : s.owner?.displayName}</td>
                  <td className={`${td} whitespace-nowrap`}>{fmtDate(s.periodStart)} – {fmtDate(s.periodEnd)}<p className="text-xs text-muted">{titleCase(s.frequency)}</p></td>
                  <td className={td}>{fmtAmount(s.grossCollections, s.currency)}</td>
                  <td className={td}>{fmtAmount(s.commission, s.currency)}</td>
                  <td className={td}>{fmtAmount(s.taxes, s.currency)}</td>
                  <td className={td}>{fmtAmount(s.refunds, s.currency)}</td>
                  <td className={td}>{fmtAmount(s.expensesDeducted, s.currency)}</td>
                  <td className={td}>{fmtAmount(s.adjustments, s.currency)}</td>
                  <td className={`${td} font-bold`}>{fmtAmount(s.netPayable, s.currency)}</td>
                  <td className={td}><StatusBadge status={s.status} />{s.paymentReference && <p className="text-xs text-muted">Ref {s.paymentReference}</p>}</td>
                  <td className={`${td} text-right`}><Button size="sm" variant="outline" onClick={() => setOpen(s.id)}>Open</Button></td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </>
      )}
      {open && <SettlementDialog id={open} onClose={() => setOpen(null)} onChanged={list.reload} />}
    </>
  );
}
