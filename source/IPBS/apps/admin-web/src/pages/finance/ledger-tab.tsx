import { Eye } from 'lucide-react';
import { useState } from 'react';
import { Pagination, Table, td, th } from '@/components/admin-ui';
import type { Range } from '@/components/date-range';
import { DefList } from '@/components/def-list';
import { OwnerSelect } from '@/components/owner-select';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Select } from '@/components/ui/input';
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useOwnerScope } from '@/hooks/use-can';
import { financeApi, TXN_KINDS, type Txn, type TxnKind } from '@/lib/clients/finance';
import { fmtAmount, fmtDateTime, titleCase } from '@/lib/format';

const debitTotal = (t: Txn) => Math.round(t.lines.filter((l) => l.direction === 'DEBIT').reduce((n, l) => n + l.amount * 100, 0)) / 100;

interface CommissionLine { label: string; type: string; basis: string; rateApplied: number | null; amount: number; taxAmount: number; refundTreatment: string }

/** Read-only view of one finalised transaction: its balanced lines, owner-ledger effects and the agreement snapshot it was priced with. */
function TxnDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useAsync((s) => financeApi.transaction(id, s), [id]);
  const snap = t.data?.snapshot as { agreement?: { agreementId?: string; versionId?: string }; commissionResult?: { total: number; totalTax: number; lines: CommissionLine[]; snapshot?: { agreement?: { name?: string; version?: number } } }; refundAmount?: number; reversed?: Record<string, number> } | null | undefined;
  const cur = t.data?.currency;
  return (
    <Dialog open onClose={onClose} title="Ledger transaction" description="Finalised entries are read-only. Corrections are posted as reversals." className="max-w-4xl">
      {t.error && <ErrorState message={t.error} onRetry={t.reload} />}
      {!t.data && !t.error && <Skeleton className="h-48" />}
      {t.data && (
        <div className="space-y-5">
          <DefList cols={3} items={[
            ['Type', titleCase(t.data.kind)], ['When', fmtDateTime(t.data.occurredAt)], ['Total (debits = credits)', fmtAmount(debitTotal(t.data), cur)],
            ['Description', t.data.description],
            ['Booking', t.data.bookingId ? `${t.data.bookingId.slice(0, 8)}…` : null],
            ['Reverses', t.data.reversalOfId ? `${t.data.reversalOfId.slice(0, 8)}…` : null],
          ]} />
          <Table minWidth={560}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Account', 'Debit', 'Credit', 'Memo'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {t.data.lines.map((l) => (
                <tr key={l.id}>
                  <td className={`${td} font-semibold`}>{titleCase(l.account)}</td>
                  <td className={td}>{l.direction === 'DEBIT' ? fmtAmount(l.amount, cur) : ''}</td>
                  <td className={td}>{l.direction === 'CREDIT' ? fmtAmount(l.amount, cur) : ''}</td>
                  <td className={`${td} text-xs text-muted`}>{l.memo}</td>
                </tr>
              ))}
            </tbody>
          </Table>
          {t.data.ledger.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-bold">Owner ledger effect</h3>
              <ul className="space-y-1 text-sm">{t.data.ledger.map((e) => <li key={e.id} className="flex justify-between gap-3"><span>{e.description}</span><span className={`font-semibold ${e.amount < 0 ? 'text-danger' : 'text-success'}`}>{fmtAmount(e.amount, cur)}</span></li>)}</ul>
            </div>
          )}
          {snap?.commissionResult && (
            <div>
              <h3 className="mb-2 text-sm font-bold">Commission calculation (snapshot at posting time)</h3>
              <p className="mb-2 text-xs text-muted">Agreement {snap.commissionResult.snapshot?.agreement?.name ?? snap.agreement?.agreementId} {snap.commissionResult.snapshot?.agreement?.version ? `v${snap.commissionResult.snapshot.agreement.version}` : ''} – later agreement changes never alter this.</p>
              {snap.commissionResult.lines.length === 0 ? <p className="text-sm text-muted">No per-booking commission components (the agreement charges periodic fees only).</p> : (
                <Table minWidth={560}>
                  <thead className="border-b border-line bg-slate-50"><tr>{['Component', 'Basis', 'Rate', 'Charge', 'Tax', 'On refund'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                  <tbody className="divide-y divide-line">
                    {snap.commissionResult.lines.map((l, i) => <tr key={i}><td className={td}>{l.label}</td><td className={td}>{titleCase(l.basis)}</td><td className={td}>{l.rateApplied !== null ? `${l.rateApplied}%` : 'Fixed'}</td><td className={`${td} font-semibold`}>{fmtAmount(l.amount, cur)}</td><td className={td}>{fmtAmount(l.taxAmount, cur)}</td><td className={td}>{titleCase(l.refundTreatment)}</td></tr>)}
                  </tbody>
                </Table>
              )}
            </div>
          )}
          {snap?.reversed && <Alert tone="info">Returned to the owner on this refund: commission {fmtAmount((snap.reversed.commission ?? 0) / 100, cur)}, tax on commission {fmtAmount((snap.reversed.commissionTax ?? 0) / 100, cur)}.</Alert>}
        </div>
      )}
    </Dialog>
  );
}

export function LedgerTab({ range, mode }: { range: Range; mode: 'ledger' | 'refunds' }) {
  const { isPlatform } = useOwnerScope();
  const [kind, setKind] = useState<TxnKind | ''>('');
  const [ownerId, setOwnerId] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const effectiveKind = mode === 'refunds' ? 'REFUND' : kind;
  const list = useAsync((s) => financeApi.transactions({ page, pageSize: 15, kind: effectiveKind, ownerId: ownerId || undefined, from: range.from, to: range.to }, s), [page, effectiveKind, ownerId, range.from, range.to]);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        {mode === 'ledger' && (
          <div className="w-60"><label htmlFor="kind" className="mb-1 block text-xs font-semibold text-muted">Transaction type</label><Select id="kind" value={kind} onChange={(e) => { setKind(e.target.value as TxnKind | ''); setPage(1); }}><option value="">All types</option>{TXN_KINDS.map((k) => <option key={k} value={k}>{titleCase(k)}</option>)}</Select></div>
        )}
        {isPlatform && <div className="w-60"><label htmlFor="ownerId" className="mb-1 block text-xs font-semibold text-muted">Owner</label><OwnerSelect value={ownerId} onChange={(v) => { setOwnerId(v); setPage(1); }} allowAll /></div>}
      </div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-64 rounded-card" />}
      {list.data?.items.length === 0 && <EmptyState title={mode === 'refunds' ? 'No refunds posted' : 'No ledger transactions'} description="Nothing was posted to the ledger for these filters and dates." />}
      {list.data && list.data.items.length > 0 && (
        <>
          <Table minWidth={780}>
            <thead className="border-b border-line bg-slate-50"><tr>{['When', 'Type', 'Description', mode === 'refunds' ? 'Refunded' : 'Total (debits = credits)', mode === 'refunds' ? 'Commission returned' : '', ''].filter((h, i) => h || i === 5).map((h, i) => <th key={`${h}${i}`} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((t) => {
                const snap = t.snapshot as { reversed?: Record<string, number>; refundAmount?: number } | null;
                return (
                  <tr key={t.id} className="hover:bg-slate-50/70">
                    <td className={`${td} whitespace-nowrap`}>{fmtDateTime(t.occurredAt)}</td>
                    <td className={td}><Badge tone={t.kind === 'REVERSAL' ? 'danger' : 'brand'}>{titleCase(t.kind)}</Badge></td>
                    <td className={td}>{t.description}</td>
                    <td className={`${td} font-semibold`}>{fmtAmount(mode === 'refunds' ? snap?.refundAmount ?? debitTotal(t) : debitTotal(t), t.currency)}</td>
                    {mode === 'refunds' && <td className={td}>{fmtAmount((snap?.reversed?.commission ?? 0) / 100, t.currency)}</td>}
                    <td className={td}><Button size="sm" variant="ghost" onClick={() => setOpen(t.id)} aria-label={`View transaction ${t.description}`}><Eye className="h-4 w-4" /> View</Button></td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </>
      )}
      {open && <TxnDialog id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

