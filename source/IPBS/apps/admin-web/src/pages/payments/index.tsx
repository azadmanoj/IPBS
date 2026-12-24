import { Info, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageHeader, Pagination, Table, td, th } from '@/components/admin-ui';
import { OwnerSelect } from '@/components/owner-select';
import { ReasonDialog } from '@/components/reason-dialog';
import { StatusBadge } from '@/components/status-badge';
import { Tabs, type TabItem } from '@/components/tabs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Alert, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCan, useOwnerScope } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { paymentsApi, type PaymentRow, type RefundRequestRow, type RefundRow } from '@/lib/clients/payments';
import { fmtAmount, fmtDateTime, titleCase } from '@/lib/format';

type TabId = 'payments' | 'refunds' | 'requests' | 'webhooks';

const RECHECK_TEXT: Record<string, string> = {
  CONFIRMED: 'The gateway had captured this payment – the booking is now confirmed (or refunded if its seats were gone).',
  MARKED_FAILED: 'The gateway reports the payment failed.',
  STILL_PENDING: 'The gateway has no completed payment for this order yet.',
  AMOUNT_MISMATCH: 'The gateway captured a different amount than the booking total – nothing was confirmed. See reconciliation.',
  NO_REMOTE_RECORD: 'This gateway keeps no remote record to compare with (mock / offline).',
  NOT_CHECKABLE: 'Only payments that are still waiting for confirmation can be re-checked.',
};

function PaymentDialog({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const canManage = useCan('payments.manage');
  const { run, busy } = useSubmit();
  const detail = useAsync((s) => paymentsApi.get(id, s), [id]);
  const [note, setNote] = useState<string | null>(null);
  const d = detail.data;

  const recheck = async () => {
    const r = await run(() => paymentsApi.recheck(id));
    if (r.ok) { setNote(RECHECK_TEXT[r.data.outcome] ?? r.data.outcome); detail.reload(); onChanged(); }
  };

  return (
    <Dialog open onClose={onClose} title={d ? `Payment for ${d.pnr}` : 'Payment'} description="Gateway payloads and signatures are never shown." className="max-w-2xl">
      {detail.error && <ErrorState message={detail.error} onRetry={detail.reload} />}
      {!d && !detail.error && <Skeleton className="h-48 rounded-card" />}
      {d && (
        <div className="space-y-4 text-sm">
          <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
            <div><dt className="text-xs font-semibold uppercase text-muted">Amount</dt><dd className="font-bold">{fmtAmount(d.amount, d.currency)}</dd></div>
            <div><dt className="text-xs font-semibold uppercase text-muted">Status</dt><dd><StatusBadge status={d.status} /> <span className="text-xs text-muted">booking {titleCase(d.bookingStatus)}</span></dd></div>
            <div><dt className="text-xs font-semibold uppercase text-muted">Provider</dt><dd>{d.provider} · {titleCase(d.method)}</dd></div>
            <div><dt className="text-xs font-semibold uppercase text-muted">Created</dt><dd>{fmtDateTime(d.createdAt)}</dd></div>
            <div><dt className="text-xs font-semibold uppercase text-muted">Order id</dt><dd className="break-all font-mono text-xs">{d.providerOrderId}</dd></div>
            <div><dt className="text-xs font-semibold uppercase text-muted">Payment id</dt><dd className="break-all font-mono text-xs">{d.providerPaymentId ?? '—'}</dd></div>
            <div><dt className="text-xs font-semibold uppercase text-muted">Last gateway check</dt><dd>{d.lastCheckedAt ? `${fmtDateTime(d.lastCheckedAt)} (${d.checkAttempts}×)` : 'Never'}</dd></div>
            {d.failureReason && <div><dt className="text-xs font-semibold uppercase text-muted">Failure</dt><dd>{d.failureReason}</dd></div>}
          </dl>
          {d.refundable && (
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="mb-1 text-xs font-bold uppercase text-muted">Refundable balance</p>
              <p>Paid {fmtAmount(d.refundable.paid, d.currency)} · refunded {fmtAmount(d.refundable.refunded, d.currency)} · pending {fmtAmount(d.refundable.pending, d.currency)} · <b>can still refund {fmtAmount(d.refundable.refundable, d.currency)}</b></p>
            </div>
          )}
          <div>
            <p className="mb-1 text-xs font-bold uppercase text-muted">Refunds</p>
            {d.refunds.length === 0 ? <p className="text-muted">None.</p> : d.refunds.map((r) => (
              <p key={r.id} className="flex items-center gap-2">{fmtAmount(r.amount, d.currency)} <StatusBadge status={r.status} /> <span className="text-xs text-muted">{r.reason ?? ''}{r.failureReason ? ` – ${r.failureReason}` : ''}</span></p>
            ))}
          </div>
          <div>
            <p className="mb-1 text-xs font-bold uppercase text-muted">Provider callbacks</p>
            {d.webhookEvents.length === 0 ? <p className="text-muted">None received.</p> : d.webhookEvents.map((w) => (
              <p key={w.id} className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs">{w.eventType}</span><StatusBadge status={w.status} /><span className="text-xs text-muted">{fmtDateTime(w.receivedAt)}{w.error ? ` – ${w.error}` : ''}</span></p>
            ))}
          </div>
          <div>
            <p className="mb-1 text-xs font-bold uppercase text-muted">Ledger</p>
            <p className="text-xs">{d.financialPostings.length ? d.financialPostings.map((p) => `${titleCase(p.kind)}: ${titleCase(p.status)}${p.failureCode ? ` (${p.failureCode})` : ''}`).join(' · ') : 'No posting recorded.'} {d.transactions.length > 0 && `· ${d.transactions.length} ledger transaction(s)`}</p>
          </div>
          {note && <Alert tone="info">{note}</Alert>}
          <div className="flex justify-end gap-3">
            <Button variant="ghost" onClick={onClose}>Close</Button>
            {canManage && (d.status === 'CREATED' || d.status === 'FAILED') && d.provider !== 'offline' && <Button variant="outline" loading={busy} onClick={recheck}><RefreshCw className="mr-1 h-4 w-4" /> Re-check with gateway</Button>}
          </div>
        </div>
      )}
    </Dialog>
  );
}

function PaymentsTab({ isPlatform }: { isPlatform: boolean }) {
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const list = useAsync((s) => paymentsApi.list({ page, status: status || undefined, q: query || undefined, ownerId: ownerId || undefined }, s), [page, status, query, ownerId]);
  return (
    <>
      <form className="mb-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); setPage(1); }}>
        <div className="w-44"><label htmlFor="pm-status" className="mb-1 block text-xs font-semibold text-muted">Status</label><Select id="pm-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option>{['CREATED', 'SUCCESS', 'FAILED', 'REFUNDED'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select></div>
        {isPlatform && <div className="w-56"><label htmlFor="pm-owner" className="mb-1 block text-xs font-semibold text-muted">Owner</label><OwnerSelect id="pm-owner" allowAll value={ownerId} onChange={(v) => { setOwnerId(v); setPage(1); }} /></div>}
        <div className="w-60"><label htmlFor="pm-q" className="mb-1 block text-xs font-semibold text-muted">PNR or gateway id</label><Input id="pm-q" value={q} placeholder="IPXXXXXXXX" onChange={(e) => setQ(e.target.value)} /></div>
        <Button type="submit" variant="outline">Search</Button>
        {(query || status || ownerId) && <Button type="button" variant="ghost" onClick={() => { setQ(''); setQuery(''); setStatus(''); setOwnerId(''); setPage(1); }}>Clear</Button>}
      </form>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-48 rounded-card" />}
      {list.data?.items.length === 0 && <EmptyState title="No payments" description="Payments appear when customers or staff pay for bookings." />}
      {list.data && list.data.items.length > 0 && (
        <>
          <Table minWidth={900}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Created', 'Booking', 'Provider', 'Amount', 'Payment', 'Gateway check', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((p: PaymentRow) => (
                <tr key={p.id}>
                  <td className={`${td} whitespace-nowrap`}>{fmtDateTime(p.createdAt)}</td>
                  <td className={`${td} font-mono text-xs`}>{p.pnr}<p className="font-sans text-muted">{titleCase(p.bookingStatus)}</p></td>
                  <td className={td}>{p.provider}<p className="text-xs text-muted">{titleCase(p.method)}</p></td>
                  <td className={`${td} font-semibold`}>{fmtAmount(p.amount, p.currency)}</td>
                  <td className={td}><StatusBadge status={p.status} />{p.failureReason && <p className="max-w-48 truncate text-xs text-muted" title={p.failureReason}>{p.failureReason}</p>}</td>
                  <td className={`${td} text-xs`}>{p.lastCheckedAt ? fmtDateTime(p.lastCheckedAt) : '—'}</td>
                  <td className={`${td} text-right`}><Button size="sm" variant="outline" onClick={() => setOpen(p.id)}>Details</Button></td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </>
      )}
      {open && <PaymentDialog id={open} onClose={() => setOpen(null)} onChanged={list.reload} />}
    </>
  );
}

function RefundsTab({ isPlatform }: { isPlatform: boolean }) {
  const canManage = useCan('payments.manage');
  const canSettle = useCan('bookings.manage');
  const { run, busy } = useSubmit();
  const [status, setStatus] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [page, setPage] = useState(1);
  const [settling, setSettling] = useState<RefundRow | null>(null);
  const list = useAsync((s) => paymentsApi.refunds({ page, status: status || undefined, ownerId: ownerId || undefined }, s), [page, status, ownerId]);
  const act = (fn: () => Promise<unknown>, success: string) => run(async () => { await fn(); list.reload(); }, { success });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-44"><label htmlFor="rf-status" className="mb-1 block text-xs font-semibold text-muted">Status</label><Select id="rf-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option>{['PENDING', 'PROCESSED', 'FAILED'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select></div>
        {isPlatform && <div className="w-56"><label htmlFor="rf-owner" className="mb-1 block text-xs font-semibold text-muted">Owner</label><OwnerSelect id="rf-owner" allowAll value={ownerId} onChange={(v) => { setOwnerId(v); setPage(1); }} /></div>}
      </div>
      <Alert tone="info" className="mb-4"><Info className="mr-1 inline h-4 w-4" /> A refund is <b>Pending</b> until the gateway confirms it (or, for counter payments, until staff hand the money back). The ledger reversal is posted when it is processed.</Alert>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-48 rounded-card" />}
      {list.data?.items.length === 0 && <EmptyState title="No refunds" description="Cancellations and approved refund requests create refunds." />}
      {list.data && list.data.items.length > 0 && (
        <>
          <Table minWidth={900}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Created', 'Booking', 'Amount', 'Via', 'Status', 'Reason', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((r: RefundRow) => (
                <tr key={r.id}>
                  <td className={`${td} whitespace-nowrap`}>{fmtDateTime(r.createdAt)}</td>
                  <td className={`${td} font-mono text-xs`}>{r.pnr}</td>
                  <td className={`${td} font-semibold`}>{fmtAmount(r.amount, r.currency)}<p className="text-xs font-normal text-muted">of {fmtAmount(r.paymentAmount, r.currency)}</p></td>
                  <td className={td}>{r.manual ? 'Counter (manual)' : r.provider}{r.requestId && <p className="text-xs text-muted">Refund request</p>}</td>
                  <td className={td}><StatusBadge status={r.status} />{r.failureReason && <p className="max-w-48 truncate text-xs text-danger" title={r.failureReason}>{r.failureReason}</p>}</td>
                  <td className={`${td} max-w-60 text-xs`}>{r.reason ?? '—'}</td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    {canManage && r.status === 'PENDING' && !r.manual && r.providerRefundId && <Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => paymentsApi.syncRefund(r.id), 'Asked the gateway for the latest status.')}>Check status</Button>}
                    {canManage && r.status === 'FAILED' && !r.manual && <Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => paymentsApi.retryRefund(r.id), 'Refund retried.')}>Retry</Button>}
                    {canSettle && r.status === 'PENDING' && r.manual && <Button size="sm" variant="outline" disabled={busy} onClick={() => setSettling(r)}>Mark handed back</Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </>
      )}
      <ReasonDialog open={!!settling} title="Record counter refund" label="How was it paid back (receipt no. / UPI ref)" minLength={3} confirmLabel="Record" success="Refund recorded." message={settling && <>Confirm that {fmtAmount(settling.amount, settling.currency)} for <b>{settling.pnr}</b> was handed back to the customer.</>} onConfirm={async (ref) => { await paymentsApi.settleManualRefund(settling!.id, ref); list.reload(); }} onClose={() => setSettling(null)} />
    </>
  );
}

function RequestDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useSubmit();
  const [f, setF] = useState({ pnr: '', amount: '', reason: '' });
  const [touched, setTouched] = useState(false);
  const lookup = useAsync(async (s) => (f.pnr.trim().length >= 6 ? (await paymentsApi.list({ q: f.pnr.trim() }, s)).items.filter((p) => p.status === 'SUCCESS' || p.status === 'REFUNDED') : []), [f.pnr]);
  const payment = lookup.data?.[0];
  const errors: Record<string, string> = {};
  if (!payment) errors.pnr = 'Enter the PNR of a paid booking';
  if (!/^\d+(\.\d{1,2})?$/.test(f.amount) || Number(f.amount) <= 0) errors.amount = 'Enter an amount (up to 2 decimals)';
  if (f.reason.trim().length < 5) errors.reason = 'Give a reason (at least 5 characters)';
  const submit = async () => {
    setTouched(true);
    if (Object.keys(errors).length) return;
    const r = await run(() => paymentsApi.createRequest({ bookingId: payment!.bookingId, amount: Number(f.amount), reason: f.reason.trim() }), { success: 'Refund request sent for approval.' });
    if (r.ok) { onSaved(); onClose(); }
  };
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Request a refund" description="Full, partial or goodwill refunds need an independent approver. Nothing moves until it is approved." className="max-w-lg">
      <div className="space-y-4">
        <Field label="Booking PNR" htmlFor="rr-pnr" error={touched ? errors.pnr : undefined}>
          <Input id="rr-pnr" value={f.pnr} onChange={(e) => setF({ ...f, pnr: e.target.value.toUpperCase() })} placeholder="IPXXXXXXXX" />
        </Field>
        {payment && <p className="text-xs text-muted">Paid {fmtAmount(payment.amount, payment.currency)} via {payment.provider} – the amount cannot exceed what is still refundable.</p>}
        <Field label="Amount to refund" htmlFor="rr-amt" error={touched ? errors.amount : undefined}><Input id="rr-amt" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Reason" htmlFor="rr-reason" error={touched ? errors.reason : undefined}><Textarea id="rr-reason" className="min-h-20" maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
      </div>
      <div className="mt-5 flex justify-end gap-3"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button loading={busy} onClick={submit}>Send for approval</Button></div>
    </Dialog>
  );
}

function RequestsTab({ isPlatform }: { isPlatform: boolean }) {
  const canRequest = useCan('refunds.request');
  const canApprove = useCan('refunds.approve') && isPlatform;
  const canRetry = useCan('payments.manage');
  const { run, busy } = useSubmit();
  const [status, setStatus] = useState('PENDING_APPROVAL');
  const [ownerId, setOwnerId] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [rejecting, setRejecting] = useState<RefundRequestRow | null>(null);
  const list = useAsync((s) => paymentsApi.requests({ page, status: status || undefined, ownerId: ownerId || undefined }, s), [page, status, ownerId]);
  const act = (fn: () => Promise<unknown>, success: string) => run(async () => { await fn(); list.reload(); }, { success });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-52"><label htmlFor="rq-status" className="mb-1 block text-xs font-semibold text-muted">Status</label><Select id="rq-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option>{['PENDING_APPROVAL', 'PROCESSED', 'FAILED', 'REJECTED', 'CANCELLED'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select></div>
        {isPlatform && <div className="w-56"><label htmlFor="rq-owner" className="mb-1 block text-xs font-semibold text-muted">Owner</label><OwnerSelect id="rq-owner" allowAll value={ownerId} onChange={(v) => { setOwnerId(v); setPage(1); }} /></div>}
        {canRequest && <Button className="ml-auto" onClick={() => setCreating(true)}>Request a refund</Button>}
      </div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-48 rounded-card" />}
      {list.data?.items.length === 0 && <EmptyState title="No refund requests" description="Partial and goodwill refunds are requested here and approved by platform finance." />}
      {list.data && list.data.items.length > 0 && (
        <>
          <Table minWidth={900}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Requested', 'Booking', 'Amount', 'Reason', 'Status', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((r: RefundRequestRow) => (
                <tr key={r.id}>
                  <td className={`${td} whitespace-nowrap`}>{fmtDateTime(r.createdAt)}</td>
                  <td className={`${td} font-mono text-xs`}>{r.pnr ?? r.bookingId.slice(0, 8)}</td>
                  <td className={`${td} font-semibold`}>{fmtAmount(r.amount)}</td>
                  <td className={`${td} max-w-64 text-xs`}>{r.reason}{r.decisionNote && <p className="mt-1 text-muted">Decision: {r.decisionNote}</p>}</td>
                  <td className={td}><StatusBadge status={r.status} />{r.refundStatus && <p className="text-xs text-muted">Refund {titleCase(r.refundStatus)}</p>}</td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    {canApprove && r.status === 'PENDING_APPROVAL' && (<><Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => paymentsApi.approveRequest(r.id), 'Refund approved and issued.')}>Approve</Button>{' '}<Button size="sm" variant="ghost" className="text-danger hover:bg-red-50" disabled={busy} onClick={() => setRejecting(r)}>Reject</Button></>)}
                    {canRequest && r.status === 'PENDING_APPROVAL' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => act(() => paymentsApi.cancelRequest(r.id), 'Request withdrawn.')}>Withdraw</Button>}
                    {canRetry && r.status === 'FAILED' && <Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => paymentsApi.retryRequest(r.id), 'Refund retried.')}>Retry refund</Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </>
      )}
      {creating && <RequestDialog onClose={() => setCreating(false)} onSaved={list.reload} />}
      <ReasonDialog open={!!rejecting} title="Reject refund request" danger confirmLabel="Reject" label="Reason for rejecting" success="Request rejected." onConfirm={async (note) => { await paymentsApi.rejectRequest(rejecting!.id, note); list.reload(); }} onClose={() => setRejecting(null)} />
    </>
  );
}

function WebhooksTab() {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const list = useAsync((s) => paymentsApi.webhookEvents({ page, status: status || undefined }, s), [page, status]);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-44"><label htmlFor="wh-status" className="mb-1 block text-xs font-semibold text-muted">Status</label><Select id="wh-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option>{['RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select></div>
        <p className="text-xs text-muted">Every verified provider callback is stored once; redeliveries are acknowledged without being processed again.</p>
      </div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-48 rounded-card" />}
      {list.data?.items.length === 0 && <EmptyState title="No callbacks yet" description="Provider callbacks appear here once a gateway with webhooks is configured." />}
      {list.data && list.data.items.length > 0 && (
        <>
          <Table minWidth={860}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Received', 'Provider', 'Event', 'Status', 'Attempts', 'Note'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((w) => (
                <tr key={w.id}>
                  <td className={`${td} whitespace-nowrap`}>{fmtDateTime(w.receivedAt)}</td>
                  <td className={td}>{w.provider}</td>
                  <td className={`${td} font-mono text-xs`}>{w.eventType}<p className="max-w-52 truncate text-muted" title={w.eventId}>{w.eventId}</p></td>
                  <td className={td}><StatusBadge status={w.status} /></td>
                  <td className={td}>{w.attempts}</td>
                  <td className={`${td} max-w-64 text-xs`}>{w.error ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </>
      )}
    </>
  );
}

export default function PaymentsPage() {
  const { isPlatform } = useOwnerScope();
  const canPayments = useCan('payments.view');
  const canRefunds = useCan('refunds.view');
  const canManage = useCan('payments.manage');
  const [params, setParams] = useSearchParams();
  const tabs = useMemo(() => {
    const t: Array<TabItem<TabId>> = [];
    if (canPayments) t.push({ id: 'payments', label: 'Payments' });
    if (canRefunds) t.push({ id: 'refunds', label: 'Refunds' }, { id: 'requests', label: 'Refund requests' });
    if (canManage && isPlatform) t.push({ id: 'webhooks', label: 'Provider callbacks' });
    return t;
  }, [canPayments, canRefunds, canManage, isPlatform]);
  const requested = params.get('tab') as TabId | null;
  const tab: TabId = tabs.some((t) => t.id === requested) ? (requested as TabId) : tabs[0]?.id ?? 'payments';
  if (tabs.length === 0) return <Alert tone="warning">Your role does not include payment or refund views.</Alert>;
  return (
    <>
      <PageHeader title="Payments & refunds" description="Gateway payments, delayed confirmations, refunds and refund approvals. A booking is only paid once the gateway has confirmed the exact amount." />
      <Tabs label="Payment sections" value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} items={tabs} />
      {tab === 'payments' && <PaymentsTab isPlatform={isPlatform} />}
      {tab === 'refunds' && <RefundsTab isPlatform={isPlatform} />}
      {tab === 'requests' && <RequestsTab isPlatform={isPlatform} />}
      {tab === 'webhooks' && <WebhooksTab />}
    </>
  );
}
