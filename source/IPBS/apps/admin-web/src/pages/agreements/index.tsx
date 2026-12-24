import { Plus, Search } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PageHeader, Pagination, Table, td, th } from '@/components/admin-ui';
import { OwnerSelect } from '@/components/owner-select';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCan, useOwnerScope } from '@/hooks/use-can';
import { AGREEMENT_STATUSES, agreementsApi, type AgreementScopeType, type AgreementStatus } from '@/lib/clients/agreements';
import { fmtDate, titleCase } from '@/lib/format';

export default function AgreementsPage() {
  const canCreate = useCan('agreements.create');
  const { isPlatform } = useOwnerScope();
  const [params, setParams] = useSearchParams();
  const page = Number(params.get('page') ?? 1);
  const q = params.get('q') ?? '';
  const status = (params.get('status') ?? '') as AgreementStatus | '';
  const scopeType = (params.get('scope') ?? '') as AgreementScopeType | '';
  const ownerId = params.get('ownerId') ?? '';
  const [search, setSearch] = useState(q);

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) (v ? next.set(k, v) : next.delete(k));
    if (!('page' in patch)) next.delete('page');
    setParams(next, { replace: true });
  };
  const list = useAsync((s) => agreementsApi.list({ page, pageSize: 15, q: q || undefined, status, scopeType, ownerId: ownerId || undefined }, s), [page, q, status, scopeType, ownerId]);
  const filtered = !!(q || status || scopeType || ownerId);

  return (
    <>
      <PageHeader
        title="Commercial agreements"
        description="What each owner pays the platform: commission, fees and subscriptions. Terms are versioned – an approved version is never edited, only superseded."
        actions={canCreate && <Button asChild><Link to="/agreements/new"><Plus className="h-4 w-4" /> New agreement</Link></Button>}
      />
      <form role="search" onSubmit={(e) => { e.preventDefault(); set({ q: search.trim() }); }} className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr_1fr_auto]">
        <div className="relative"><Search className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-muted" /><Input aria-label="Search agreements" className="pl-9" placeholder="Search agreement or owner" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        <Select aria-label="Status" value={status} onChange={(e) => set({ status: e.target.value })}><option value="">All statuses</option>{AGREEMENT_STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select>
        <Select aria-label="Scope" value={scopeType} onChange={(e) => set({ scope: e.target.value })}><option value="">Any scope</option>{['OWNER', 'ROUTE', 'BUS', 'TRIP'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select>
        {isPlatform ? <OwnerSelect value={ownerId} onChange={(v) => set({ ownerId: v })} allowAll /> : <div />}
        <Button type="submit" variant="outline">Search</Button>
      </form>

      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-64 rounded-card" />}
      {list.data?.items.length === 0 && (
        <EmptyState title={filtered ? 'No agreements match these filters' : 'No agreements yet'} description={filtered ? 'Try clearing a filter.' : 'Create an agreement for an owner so bookings can be priced and posted to the ledger.'}
          action={filtered ? <Button variant="outline" onClick={() => { setSearch(''); setParams({}, { replace: true }); }}>Clear filters</Button> : canCreate ? <Button asChild><Link to="/agreements/new">New agreement</Link></Button> : undefined} />
      )}
      {list.data && list.data.items.length > 0 && (
        <>
          <Table minWidth={860}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Agreement', 'Owner', 'Type', 'Scope', 'Status', 'In force', 'Versions'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((a) => (
                <tr key={a.id} className="hover:bg-slate-50/70">
                  <td className={td}><Link to={`/agreements/${a.id}`} className="font-bold text-brand hover:underline">{a.name}</Link></td>
                  <td className={td}><Link to={`/owners/${a.ownerId}`} className="hover:underline">{a.ownerName}</Link></td>
                  <td className={td}>{a.agreementType ? titleCase(a.agreementType) : '—'}</td>
                  <td className={td}>{titleCase(a.scope.type)}</td>
                  <td className={td}><StatusBadge status={a.status} /></td>
                  <td className={td}>{a.activeVersion ? `v${a.activeVersion.version} from ${fmtDate(a.activeVersion.effectiveFrom)}${a.activeVersion.effectiveTo ? ` to ${fmtDate(a.activeVersion.effectiveTo)}` : ''}` : '—'}</td>
                  <td className={td}>{a.versionCount}</td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={(p) => set({ page: String(p) })} />
        </>
      )}
    </>
  );
}
