import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Pagination, Table, td, th } from '@/components/admin-ui';
import type { Range } from '@/components/date-range';
import { OwnerSelect } from '@/components/owner-select';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { Alert, Card, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCan, useOwnerScope } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { financeApi, type PostingStatus } from '@/lib/clients/finance';
import { fmtAmount, fmtDate, fmtDateTime, runtime, titleCase } from '@/lib/format';

export function BalancesTab() {
  const { isPlatform } = useOwnerScope();
  const b = useAsync((s) => financeApi.balances(undefined, s), []);
  if (b.error) return <ErrorState message={b.error} onRetry={b.reload} />;
  if (!b.data) return <Skeleton className="h-64 rounded-card" />;
  const t = b.data.totals;
  const cur = b.data.owners.find((o) => o.currency)?.currency ?? runtime.currency;
  const cards: Array<[string, number, string]> = [
    ['Owed to owners', t.outstandingPayable, 'Positive owner balances'],
    ['Owed by owners', t.outstandingReceivable, 'Negative owner balances (receivable)'],
    ['Net position', t.net, 'Payable minus receivable'],
    ['Available to settle', t.availableForSettlement, 'Past the settlement hold'],
    ['On hold', t.onHold, 'Inside the settlement hold'],
    ['In open settlements', t.inOpenSettlements, 'Not yet paid out'],
  ];
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map(([label, value, hint]) => <Card key={label} className="p-4"><p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p><p className="mt-1 text-2xl font-extrabold text-brand">{fmtAmount(value, cur)}</p><p className="text-xs text-muted">{hint}</p></Card>)}
      </div>
      {b.data.owners.length === 0 ? <EmptyState title="No owner balances yet" description="Balances appear once bookings, fees or adjustments are posted to an owner's ledger." /> : (
        <Table minWidth={760}>
          <thead className="border-b border-line bg-slate-50"><tr>{['Owner', 'Balance', 'Available to settle', 'On hold', 'In open settlements'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {b.data.owners.map((o) => (
              <tr key={o.ownerId} className="hover:bg-slate-50/70">
                <td className={td}>{isPlatform ? <Link to={`/owners/${o.ownerId}`} className="font-bold text-brand hover:underline">{o.displayName}</Link> : <b>{o.displayName}</b>}<p className="font-mono text-xs text-muted">{o.code}</p></td>
                <td className={`${td} font-semibold ${o.balance < 0 ? 'text-danger' : ''}`}>{fmtAmount(o.balance, o.currency)}</td>
                <td className={td}>{fmtAmount(o.availableForSettlement, o.currency)}</td>
                <td className={td}>{fmtAmount(o.onHold, o.currency)}</td>
                <td className={td}>{fmtAmount(o.inOpenSettlements, o.currency)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

export function CommissionTab({ range }: { range: Range }) {
  const { isPlatform } = useOwnerScope();
  const [ownerId, setOwnerId] = useState('');
  const data = useAsync((s) => financeApi.commission({ ownerId: ownerId || undefined, from: range.from, to: range.to }, s), [ownerId, range.from, range.to]);
  const cur = runtime.currency;
  return (
    <>
      <Alert tone="info" className="mb-4">Only commission posted to the ledger is shown, grouped by the agreement that priced each booking and net of commission returned on refunds. Unposted payments are excluded – see <b>Postings</b>.</Alert>
      {isPlatform && <div className="mb-4 w-64"><OwnerSelect value={ownerId} onChange={setOwnerId} allowAll /></div>}
      {data.error && <ErrorState message={data.error} onRetry={data.reload} />}
      {data.loading && !data.data && <Skeleton className="h-48 rounded-card" />}
      {data.data && data.data.items.length === 0 && <EmptyState title="No commission posted" description="Nothing was posted for this period and filter." />}
      {data.data && data.data.items.length > 0 && (
        <Table minWidth={900}>
          <thead className="border-b border-line bg-slate-50"><tr>{['Owner', 'Agreement', 'Collections', 'Collected', 'Commission', 'Tax on commission', 'Returned on refunds', 'Other fees'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {data.data.items.map((r, i) => (
              <tr key={`${r.ownerId}-${r.agreementId}-${i}`}>
                <td className={`${td} font-semibold`}>{r.ownerName ?? r.ownerId.slice(0, 8)}</td>
                <td className={td}>{r.agreementId ? <Link to={`/agreements/${r.agreementId}`} className="text-brand hover:underline">{r.agreementName ?? 'Agreement'}</Link> : '—'}</td>
                <td className={td}>{r.collections}</td>
                <td className={td}>{fmtAmount(r.collected, cur)}</td>
                <td className={`${td} font-semibold`}>{fmtAmount(r.commission, cur)}</td>
                <td className={td}>{fmtAmount(r.commissionTax, cur)}</td>
                <td className={td}>{fmtAmount(r.commissionReturnedOnRefunds, cur)}</td>
                <td className={td}>{fmtAmount(r.otherAgreementFees, cur)}</td>
              </tr>
            ))}
            <tr className="bg-slate-50 font-bold">
              <td className={td} colSpan={2}>Total</td>
              <td className={td}>{data.data.totals.collections}</td>
              <td className={td}>{fmtAmount(data.data.totals.collected, cur)}</td>
              <td className={td}>{fmtAmount(data.data.totals.commission, cur)}</td>
              <td className={td}>{fmtAmount(data.data.totals.commissionTax, cur)}</td>
              <td className={td}>{fmtAmount(data.data.totals.commissionReturnedOnRefunds, cur)}</td>
              <td className={td}>{fmtAmount(data.data.totals.otherAgreementFees, cur)}</td>
            </tr>
          </tbody>
        </Table>
      )}
    </>
  );
}

const STATUS_HELP: Record<PostingStatus, string> = {
  PENDING: 'Seen, being finalised.',
  POSTED: 'In the ledger.',
  FAILED: 'Could not be finalised (e.g. no approved agreement). The payment itself is safe; fix the cause, then retry.',
  NOT_APPLICABLE: 'Nothing to allocate to an owner (unpaid, duplicate, loss or explicit 0% profit share).',
  LEGACY: 'Historical event that predates finalisation tracking. Never posted automatically.',
};

export function PostingsTab({ initialStatus }: { initialStatus: string }) {
  const { isPlatform } = useOwnerScope();
  const canRetry = useCan('finance.settings');
  const [status, setStatus] = useState(initialStatus);
  const [kind, setKind] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [page, setPage] = useState(1);
  const { run, busy } = useSubmit();
  const list = useAsync((s) => financeApi.postings({ page, status: status || undefined, kind: kind || undefined, ownerId: ownerId || undefined }, s), [page, status, kind, ownerId]);

  const retry = async (id: string) => {
    const r = await run(() => financeApi.retryPosting(id));
    if (r.ok) list.reload();
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-48"><label htmlFor="p-status" className="mb-1 block text-xs font-semibold text-muted">Status</label><Select id="p-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option>{(Object.keys(STATUS_HELP)).map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select></div>
        <div className="w-44"><label htmlFor="p-kind" className="mb-1 block text-xs font-semibold text-muted">Event</label><Select id="p-kind" value={kind} onChange={(e) => { setKind(e.target.value); setPage(1); }}><option value="">All</option><option value="COLLECTION">Collection</option><option value="REFUND">Refund</option><option value="PROFIT_SHARE">Profit share</option></Select></div>
        {isPlatform && <div className="w-56"><label htmlFor="p-owner" className="mb-1 block text-xs font-semibold text-muted">Owner</label><OwnerSelect value={ownerId} onChange={(v) => { setOwnerId(v); setPage(1); }} allowAll /></div>}
      </div>
      {status && <p className="mb-3 text-sm text-muted">{STATUS_HELP[status as PostingStatus]}</p>}
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-48 rounded-card" />}
      {list.data?.items.length === 0 && <EmptyState title="No postings" description="No financial postings match these filters." />}
      {list.data && list.data.items.length > 0 && (
        <>
          <Table minWidth={860}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Updated', 'Event', 'Booking', 'Status', 'Detail', ''].map((h, i) => <th key={`${h}${i}`} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((p) => (
                <tr key={p.id}>
                  <td className={`${td} whitespace-nowrap`}>{fmtDateTime(p.updatedAt)}</td>
                  <td className={td}>{titleCase(p.kind)}</td>
                  <td className={`${td} font-mono text-xs`}>{p.pnr ?? '—'}</td>
                  <td className={td}><StatusBadge status={p.status} /></td>
                  <td className={`${td} max-w-sm text-xs`}>{p.failureCode ? <><b>{p.failureCode}</b>: {p.failureMessage} <span className="text-muted">({p.attempts} attempt{p.attempts === 1 ? '' : 's'})</span></> : p.note ?? '—'}</td>
                  <td className={td}>{p.status === 'FAILED' && canRetry && <Button size="sm" variant="outline" loading={busy} onClick={() => retry(p.id)}>Retry</Button>}</td>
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

export function LegacyTab() {
  const report = useAsync((s) => financeApi.legacyReport(undefined, s), []);
  if (report.error) return <ErrorState message={report.error} onRetry={report.reload} />;
  if (!report.data) return <Skeleton className="h-48 rounded-card" />;
  const r = report.data;
  return (
    <div className="space-y-5">
      <Alert tone="info"><b>Dry run – nothing is posted.</b> {r.note} Releasing records needs an approved (possibly back-dated) agreement and a confirmed, audited per-owner request through the API.</Alert>
      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="p-4"><p className="text-xs font-semibold uppercase text-muted">Legacy collections</p><p className="text-2xl font-extrabold text-brand">{r.totals.legacyCollections}</p></Card>
        <Card className="p-4"><p className="text-xs font-semibold uppercase text-muted">Legacy refunds</p><p className="text-2xl font-extrabold text-brand">{r.totals.legacyRefunds}</p><p className="text-xs text-muted">{fmtAmount(r.totals.legacyRefundAmount)}</p></Card>
        <Card className="p-4"><p className="text-xs font-semibold uppercase text-muted">Generated</p><p className="text-sm font-bold">{fmtDateTime(r.generatedAt)}</p></Card>
      </div>
      {r.owners.length === 0 ? <EmptyState title="No legacy records" description="Every money event is tracked by the finalisation process." /> : (
        <Table minWidth={900}>
          <thead className="border-b border-line bg-slate-50"><tr>{['Owner', 'Payments', 'Amount paid', 'Would post cleanly', 'Blocked', 'Expected commission', 'Period'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {r.owners.map((o) => (
              <tr key={o.ownerId}>
                <td className={`${td} font-semibold`}>{o.ownerName ?? o.ownerId.slice(0, 8)}</td>
                <td className={td}>{o.payments}</td>
                <td className={td}>{fmtAmount(o.amountPaid)}</td>
                <td className={td}>{o.wouldPostCleanly}</td>
                <td className={td}>{Object.keys(o.blockedByReason).length === 0 ? '—' : Object.entries(o.blockedByReason).map(([k, v]) => `${v} × ${k}`).join(', ')}</td>
                <td className={td}>{fmtAmount(o.expectedCommission)} <span className="text-xs text-muted">+ {fmtAmount(o.expectedCommissionTax)} tax</span></td>
                <td className={`${td} whitespace-nowrap`}>{o.firstConfirmedAt ? `${fmtDate(o.firstConfirmedAt)} – ${o.lastConfirmedAt ? fmtDate(o.lastConfirmedAt) : ''}` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}
