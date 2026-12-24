import { Download } from 'lucide-react';
import { useState } from 'react';
import { Pagination, Table, td, th } from '@/components/admin-ui';
import { OwnerSelect } from '@/components/owner-select';
import { ReasonDialog } from '@/components/reason-dialog';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Alert, Card, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCan } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { api } from '@/lib/api';
import { reconciliationApi, type AdjustmentRequestRow, type ReconException } from '@/lib/clients/payments';
import { fmtAmount, fmtDateTime, titleCase } from '@/lib/format';

const KIND_HELP: Record<string, string> = {
  PAYMENT_NOT_POSTED: 'Run repair to post it.',
  REFUND_NOT_POSTED: 'Run repair to post it.',
  EXPENSE_NOT_POSTED: 'Run repair to post it.',
  DUPLICATE_PAYMENT: 'Refund the extra payment (Payments → refund request).',
  REFUND_FAILED: 'Gateway refund: retry it from Payments & refunds. Counter (cash) refund: once the money has been handed back, record it there with the receipt reference.',
  PAID_BOOKING_NOT_CONFIRMED: 'Re-check the payment with the gateway, or refund it.',
  LEGACY_UNPOSTED_COLLECTIONS: 'Handled only by the controlled legacy process (Legacy reconciliation tab) – never posted automatically.',
};

function AdjustDialog({ exception, onClose, onSaved }: { exception: ReconException | null; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useSubmit();
  const [ownerId, setOwnerId] = useState(exception?.ownerId ?? '');
  const [f, setF] = useState({ direction: 'CREDIT_OWNER' as 'CREDIT_OWNER' | 'DEBIT_OWNER', amount: '', reason: '' });
  const [touched, setTouched] = useState(false);
  const errors: Record<string, string> = {};
  if (!ownerId) errors.owner = 'Choose the owner';
  if (!/^\d+(\.\d{1,2})?$/.test(f.amount) || Number(f.amount) <= 0) errors.amount = 'Enter an amount (up to 2 decimals)';
  if (f.reason.trim().length < 10) errors.reason = 'Explain the adjustment (at least 10 characters)';
  const submit = async () => {
    setTouched(true);
    if (Object.keys(errors).length) return;
    const r = await run(() => reconciliationApi.requestAdjustment({ exceptionId: exception?.id, ownerId, direction: f.direction, amount: Number(f.amount), reason: f.reason.trim() }), { success: 'Adjustment sent for independent approval.' });
    if (r.ok) { onSaved(); onClose(); }
  };
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Request an adjustment" description="Finalised ledger entries are never edited. An adjustment is a new, balanced entry that another authorised user must approve." className="max-w-lg">
      {exception && <p className="mb-3 rounded-lg bg-slate-50 p-3 text-xs">{exception.message}</p>}
      <div className="space-y-4">
        {!exception?.ownerId && <Field label="Owner" htmlFor="adj-owner" error={touched ? errors.owner : undefined}><OwnerSelect id="adj-owner" value={ownerId} onChange={setOwnerId} /></Field>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Effect on the owner's payable" htmlFor="adj-dir"><Select id="adj-dir" value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value as typeof f.direction })}><option value="CREDIT_OWNER">Credit owner (platform owes more)</option><option value="DEBIT_OWNER">Debit owner (platform owes less)</option></Select></Field>
          <Field label="Amount" htmlFor="adj-amt" error={touched ? errors.amount : undefined}><Input id="adj-amt" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        </div>
        <Field label="Reason" htmlFor="adj-reason" error={touched ? errors.reason : undefined}><Textarea id="adj-reason" className="min-h-20" maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
      </div>
      <div className="mt-5 flex justify-end gap-3"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button loading={busy} onClick={submit}>Send for approval</Button></div>
    </Dialog>
  );
}

function ExceptionsPanel() {
  const canManage = useCan('reconciliation.manage');
  const canApprove = useCan('reconciliation.approve');
  const canExport = useCan('reports.export');
  const { run, busy } = useSubmit();
  const [status, setStatus] = useState('OPEN');
  const [severity, setSeverity] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [page, setPage] = useState(1);
  const [adjusting, setAdjusting] = useState<ReconException | null | 'new'>(null);
  const [waiving, setWaiving] = useState<ReconException | null>(null);
  const list = useAsync((s) => reconciliationApi.exceptions({ page, status: status || undefined, severity: severity || undefined, ownerId: ownerId || undefined }, s), [page, status, severity, ownerId]);
  const summary = list.data?.meta.summary ?? {};

  const scan = (provider: boolean) => run(async () => { const r = await reconciliationApi.scan({ ownerId: ownerId || undefined, provider }); list.reload(); return r; }, { success: provider ? 'Scan finished (gateway compared).' : 'Scan finished.' });
  const repair = () => run(async () => { const r = await reconciliationApi.repair({ ownerId: ownerId || undefined }); list.reload(); return r; }, { success: 'Missing postings re-posted and records rescanned.' });
  const exportRows = (format: 'csv' | 'xlsx') => run(() => api.download(`/admin/reconciliation/exceptions?format=${format}${status ? `&status=${status}` : ''}`, `reconciliation-exceptions.${format}`), { success: `${format.toUpperCase()} downloaded.` });

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-48"><label htmlFor="rc-status" className="mb-1 block text-xs font-semibold text-muted">Status</label><Select id="rc-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option>{['OPEN', 'ADJUSTMENT_PENDING', 'RESOLVED', 'WAIVED'].map((s) => <option key={s} value={s}>{titleCase(s)}{summary[s] !== undefined ? ` (${summary[s]})` : ''}</option>)}</Select></div>
        <div className="w-40"><label htmlFor="rc-sev" className="mb-1 block text-xs font-semibold text-muted">Severity</label><Select id="rc-sev" value={severity} onChange={(e) => { setSeverity(e.target.value); setPage(1); }}><option value="">All</option>{['HIGH', 'MEDIUM', 'LOW'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select></div>
        <div className="w-56"><label htmlFor="rc-owner" className="mb-1 block text-xs font-semibold text-muted">Owner</label><OwnerSelect id="rc-owner" allowAll value={ownerId} onChange={(v) => { setOwnerId(v); setPage(1); }} /></div>
        <div className="ml-auto flex flex-wrap gap-2">
          {canExport && <><Button size="sm" variant="outline" disabled={busy} onClick={() => exportRows('csv')}><Download className="mr-1 h-4 w-4" /> CSV</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => exportRows('xlsx')}><Download className="mr-1 h-4 w-4" /> Excel</Button></>}
          {canManage && <><Button size="sm" variant="outline" loading={busy} onClick={() => scan(false)}>Scan now</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => scan(true)} title="Also compares recent payments with the gateway">Scan + compare gateway</Button><Button size="sm" variant="outline" disabled={busy} onClick={repair}>Re-post missing entries</Button><Button size="sm" disabled={busy} onClick={() => setAdjusting('new')}>Request adjustment</Button></>}
        </div>
      </div>
      <Alert tone="info" className="mb-4">Each row is a mismatch between payments, bookings, refunds, the ledger or settlements. Exceptions clear themselves once the records agree; otherwise use the repair, an approved adjustment, or a documented waiver. Nothing here edits a finalised entry.</Alert>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-48 rounded-card" />}
      {list.data?.items.length === 0 && <EmptyState title="No exceptions" description="Run a scan to compare the records. An empty list after a scan means everything agrees." />}
      {list.data && list.data.items.length > 0 && (
        <>
          <Table minWidth={960}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Seen', 'Problem', 'Severity', 'Expected', 'Actual', 'Status', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((e) => (
                <tr key={e.id}>
                  <td className={`${td} whitespace-nowrap text-xs`}>{fmtDateTime(e.firstSeenAt)}<p className="text-muted">last {fmtDateTime(e.lastSeenAt)}</p></td>
                  <td className={`${td} max-w-96 text-xs`}><b>{titleCase(e.kind)}</b><p>{e.message}</p>{KIND_HELP[e.kind] && e.status === 'OPEN' && <p className="mt-1 text-muted">→ {KIND_HELP[e.kind]}</p>}{e.resolutionNote && <p className="mt-1 text-muted">{e.autoResolved ? 'Auto-cleared' : 'Note'}: {e.resolutionNote}</p>}</td>
                  <td className={td}><StatusBadge status={e.severity} /></td>
                  <td className={td}>{e.expectedAmount === null ? '—' : fmtAmount(e.expectedAmount)}</td>
                  <td className={td}>{e.actualAmount === null ? '—' : fmtAmount(e.actualAmount)}</td>
                  <td className={td}><StatusBadge status={e.status} /></td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    {canManage && (e.status === 'OPEN') && e.ownerId && <Button size="sm" variant="outline" disabled={busy} onClick={() => setAdjusting(e)}>Adjust</Button>}{' '}
                    {canApprove && (e.status === 'OPEN' || e.status === 'ADJUSTMENT_PENDING') && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setWaiving(e)}>Waive</Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </>
      )}
      {adjusting && <AdjustDialog exception={adjusting === 'new' ? null : adjusting} onClose={() => setAdjusting(null)} onSaved={list.reload} />}
      <ReasonDialog open={!!waiving} title="Waive exception" danger confirmLabel="Waive" minLength={10} label="Why is this acceptable" message="The difference is accepted without any money movement. The note is kept with your name in the audit trail." success="Exception waived." onConfirm={async (note) => { await reconciliationApi.waive(waiving!.id, note); list.reload(); }} onClose={() => setWaiving(null)} />
    </>
  );
}

function AdjustmentsPanel() {
  const canApprove = useCan('reconciliation.approve');
  const { run, busy } = useSubmit();
  const [status, setStatus] = useState('PENDING_APPROVAL');
  const [page, setPage] = useState(1);
  const [rejecting, setRejecting] = useState<AdjustmentRequestRow | null>(null);
  const list = useAsync((s) => reconciliationApi.adjustments({ page, status: status || undefined }, s), [page, status]);
  return (
    <>
      <div className="mb-4 flex items-end gap-3">
        <div className="w-52"><label htmlFor="ad-status" className="mb-1 block text-xs font-semibold text-muted">Status</label><Select id="ad-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option>{['PENDING_APPROVAL', 'POSTED', 'REJECTED'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select></div>
      </div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-40 rounded-card" />}
      {list.data?.items.length === 0 && <EmptyState title="No adjustment requests" description="Requested adjustments wait here for an independent approver." />}
      {list.data && list.data.items.length > 0 && (
        <>
          <Table minWidth={820}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Requested', 'Effect', 'Amount', 'Reason', 'Status', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((a) => (
                <tr key={a.id}>
                  <td className={`${td} whitespace-nowrap text-xs`}>{fmtDateTime(a.createdAt)}</td>
                  <td className={td}>{a.direction === 'CREDIT_OWNER' ? 'Credit owner' : 'Debit owner'}</td>
                  <td className={`${td} font-semibold`}>{fmtAmount(a.amount)}</td>
                  <td className={`${td} max-w-72 text-xs`}>{a.reason}{a.decisionNote && <p className="mt-1 text-muted">Decision: {a.decisionNote}</p>}</td>
                  <td className={td}><StatusBadge status={a.status} /></td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    {canApprove && a.status === 'PENDING_APPROVAL' && (<><Button size="sm" variant="outline" disabled={busy} onClick={() => run(async () => { await reconciliationApi.approveAdjustment(a.id); list.reload(); }, { success: 'Adjustment approved and posted.' })}>Approve</Button>{' '}<Button size="sm" variant="ghost" className="text-danger hover:bg-red-50" disabled={busy} onClick={() => setRejecting(a)}>Reject</Button></>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </>
      )}
      <ReasonDialog open={!!rejecting} title="Reject adjustment" danger confirmLabel="Reject" label="Reason for rejecting" success="Adjustment rejected." onConfirm={async (note) => { await reconciliationApi.rejectAdjustment(rejecting!.id, note); list.reload(); }} onClose={() => setRejecting(null)} />
    </>
  );
}

export function ReconciliationTab() {
  const [view, setView] = useState<'exceptions' | 'adjustments'>('exceptions');
  return (
    <>
      <div className="mb-4 flex gap-2">
        <Button size="sm" variant={view === 'exceptions' ? 'primary' : 'outline'} onClick={() => setView('exceptions')}>Exceptions</Button>
        <Button size="sm" variant={view === 'adjustments' ? 'primary' : 'outline'} onClick={() => setView('adjustments')}>Adjustment requests</Button>
      </div>
      <Card className="border-0 bg-transparent p-0 shadow-none">{view === 'exceptions' ? <ExceptionsPanel /> : <AdjustmentsPanel />}</Card>
    </>
  );
}
