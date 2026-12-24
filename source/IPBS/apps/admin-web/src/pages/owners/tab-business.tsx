import { Download, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Pagination, Table, td, th } from '@/components/admin-ui';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Badge, Card, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCan } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { api } from '@/lib/api';
import { agreementsApi } from '@/lib/clients/agreements';
import { financeApi } from '@/lib/clients/finance';
import type { OwnerDetail } from '@/lib/clients/owners';
import { fmtAmount, fmtDate, fmtDateTime, titleCase, todayIst, addDaysYmd } from '@/lib/format';
import type { Bus } from '@/types/api';

export function OwnerBusesTab({ ownerId }: { ownerId: string }) {
  const canManage = useCan('buses.manage');
  const buses = useAsync((s) => api.get<Bus[]>('/admin/buses', { ownerId }, s), [ownerId]);
  if (buses.error) return <ErrorState message={buses.error} onRetry={buses.reload} />;
  if (!buses.data) return <Skeleton className="h-40 rounded-card" />;
  if (buses.data.length === 0) return <EmptyState title="No buses yet" description="Buses added for this owner appear here." action={canManage ? <Button asChild variant="outline"><Link to="/buses">Open buses</Link></Button> : undefined} />;
  return (
    <>
      <Table minWidth={720}>
        <thead className="border-b border-line bg-slate-50"><tr>{['Bus', 'Registration', 'Type', 'Seats', 'Trips', 'Status'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-line">
          {buses.data.map((b) => (
            <tr key={b.id}>
              <td className={`${td} font-semibold`}>{b.name}<p className="text-xs font-normal text-muted">{b.amenities.slice(0, 4).join(', ')}</p></td>
              <td className={`${td} font-mono text-xs`}>{b.registrationNumber}</td>
              <td className={td}>{titleCase(b.busType)}{b.isAc ? ' · AC' : ' · Non-AC'}</td>
              <td className={td}>{b.totalSeats} seats / {b.totalBerths} berths<p className="text-xs text-muted">{b.seatLayout.name}</p></td>
              <td className={td}>{b.tripCount}</td>
              <td className={td}><StatusBadge status={b.isActive ? 'ACTIVE' : 'INACTIVE'} /></td>
            </tr>
          ))}
        </tbody>
      </Table>
      <p className="mt-3 text-sm text-muted">Manage buses, layouts and documents from <Link to="/buses" className="font-semibold text-brand hover:underline">Buses</Link> and <Link to="/fleet" className="font-semibold text-brand hover:underline">Fleet alerts</Link>.</p>
    </>
  );
}

export function OwnerAgreementsTab({ ownerId }: { ownerId: string }) {
  const canCreate = useCan('agreements.create');
  const list = useAsync((s) => agreementsApi.list({ ownerId, pageSize: 50 }, s), [ownerId]);
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />;
  if (!list.data) return <Skeleton className="h-40 rounded-card" />;
  return (
    <>
      <div className="mb-4 flex justify-end">{canCreate && <Button asChild><Link to={`/agreements/new?ownerId=${ownerId}`}><Plus className="h-4 w-4" /> New agreement</Link></Button>}</div>
      {list.data.items.length === 0 ? (
        <EmptyState title="No commercial agreement" description="Without an approved agreement the system will not calculate commission or post this owner's bookings to the ledger – it never assumes a rate." />
      ) : (
        <Table minWidth={720}>
          <thead className="border-b border-line bg-slate-50"><tr>{['Agreement', 'Scope', 'Status', 'In force', 'Versions'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {list.data.items.map((a) => (
              <tr key={a.id} className="hover:bg-slate-50/70">
                <td className={td}><Link to={`/agreements/${a.id}`} className="font-bold text-brand hover:underline">{a.name}</Link><p className="text-xs text-muted">{a.agreementType ? titleCase(a.agreementType) : ''}</p></td>
                <td className={td}>{titleCase(a.scope.type)}</td>
                <td className={td}><StatusBadge status={a.status} /></td>
                <td className={td}>{a.activeVersion ? `v${a.activeVersion.version} · from ${fmtDate(a.activeVersion.effectiveFrom)}${a.activeVersion.effectiveTo ? ` to ${fmtDate(a.activeVersion.effectiveTo)}` : ''}` : '—'}</td>
                <td className={td}>{a.versionCount}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}

export function OwnerFinanceTab({ owner }: { owner: OwnerDetail }) {
  const canExport = useCan('reports.export');
  const [page, setPage] = useState(1);
  const { run, busy } = useSubmit();
  const balances = useAsync((s) => financeApi.balances(owner.id, s), [owner.id]);
  const commission = useAsync((s) => financeApi.commission({ ownerId: owner.id }, s), [owner.id]);
  const ledger = useAsync((s) => financeApi.ownerLedger(owner.id, { page }, s), [owner.id, page]);
  const b = balances.data?.owners[0];
  const cur = b?.currency ?? undefined;

  const stat = (label: string, value: number, hint: string) => (
    <Card className="p-4"><p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p><p className="mt-1 text-xl font-extrabold text-brand">{fmtAmount(value, cur)}</p><p className="text-xs text-muted">{hint}</p></Card>
  );

  return (
    <div className="space-y-6">
      {balances.error && <ErrorState message={balances.error} onRetry={balances.reload} />}
      {balances.data && !b && <EmptyState title="No ledger activity" description="Nothing has been posted to this owner's ledger yet." />}
      {b && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {stat('Balance', b.balance, b.balance >= 0 ? 'Platform owes the owner' : 'Owner owes the platform')}
          {stat('Available to settle', b.availableForSettlement, 'Past the settlement hold')}
          {stat('On hold', b.onHold, 'Inside the settlement hold')}
          {stat('In open settlements', b.inOpenSettlements, 'Not yet paid out')}
        </div>
      )}

      <Card className="p-5">
        <h2 className="mb-3 text-lg font-bold">Commission posted (by agreement)</h2>
        {commission.data && commission.data.items.length === 0 && <p className="text-sm text-muted">No commission has been posted for this owner.</p>}
        {commission.data && commission.data.items.length > 0 && (
          <Table minWidth={720}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Agreement', 'Collections', 'Collected', 'Commission', 'Tax on commission', 'Returned on refunds', 'Other fees'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {commission.data.items.map((r, i) => (
                <tr key={`${r.agreementId}-${i}`}>
                  <td className={td}>{r.agreementId ? <Link to={`/agreements/${r.agreementId}`} className="font-semibold text-brand hover:underline">{r.agreementName ?? 'Agreement'}</Link> : <span className="text-muted">Not tied to an agreement</span>}</td>
                  <td className={td}>{r.collections}</td>
                  <td className={td}>{fmtAmount(r.collected, cur)}</td>
                  <td className={`${td} font-semibold`}>{fmtAmount(r.commission, cur)}</td>
                  <td className={td}>{fmtAmount(r.commissionTax, cur)}</td>
                  <td className={td}>{fmtAmount(r.commissionReturnedOnRefunds, cur)}</td>
                  <td className={td}>{fmtAmount(r.otherAgreementFees, cur)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Card className="p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold">Owner ledger</h2>
          {canExport && <Button size="sm" variant="outline" loading={busy} onClick={() => run(() => financeApi.statementCsv(owner.id, addDaysYmd(todayIst(), -89), todayIst()))}><Download className="h-4 w-4" /> Statement CSV (90 days)</Button>}
        </div>
        {ledger.error && <ErrorState message={ledger.error} onRetry={ledger.reload} />}
        {ledger.data && ledger.data.items.length === 0 && <p className="text-sm text-muted">No ledger entries.</p>}
        {ledger.data && ledger.data.items.length > 0 && (
          <>
            <Table minWidth={720}>
              <thead className="border-b border-line bg-slate-50"><tr>{['Date', 'Type', 'Description', 'Amount', 'Balance', 'Available from'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">
                {ledger.data.items.map((e) => (
                  <tr key={e.id}>
                    <td className={`${td} whitespace-nowrap`}>{fmtDateTime(e.occurredAt)}</td>
                    <td className={td}><Badge tone="neutral">{titleCase(e.entryType)}</Badge></td>
                    <td className={td}>{e.description}</td>
                    <td className={`${td} font-semibold ${e.amount < 0 ? 'text-danger' : 'text-success'}`}>{fmtAmount(e.amount, cur)}</td>
                    <td className={td}>{fmtAmount(e.balanceAfter, cur)}</td>
                    <td className={`${td} whitespace-nowrap`}>{fmtDate(e.availableOn)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pagination meta={ledger.data.meta} onPage={setPage} />
          </>
        )}
        <p className="mt-3 text-xs text-muted">Read-only. Finalised entries can never be edited; corrections are posted as reversals.</p>
      </Card>
    </div>
  );
}
