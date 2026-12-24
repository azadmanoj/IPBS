import { Check, Plus, Search, X } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { PageHeader, Pagination, Table, td, th } from '@/components/admin-ui';
import { ReasonDialog } from '@/components/reason-dialog';
import { StatusBadge } from '@/components/status-badge';
import { Tabs } from '@/components/tabs';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCan, useOwnerScope } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { ownersApi, OWNER_STATUSES, type ChangeRequest, type OwnerStatus, type OwnerType, type VerificationStatus } from '@/lib/clients/owners';
import { fmtDate, fmtDateTime, titleCase } from '@/lib/format';
import { RegisterOwnerDialog } from './register-owner-dialog';

function OwnerList() {
  const canCreate = useCan('owners.create');
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const page = Number(params.get('page') ?? 1);
  const q = params.get('q') ?? '';
  const status = (params.get('status') ?? '') as OwnerStatus | '';
  const type = (params.get('type') ?? '') as OwnerType | '';
  const verification = (params.get('verification') ?? '') as VerificationStatus | '';
  const [search, setSearch] = useState(q);

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) (v ? next.set(k, v) : next.delete(k));
    if (!('page' in patch)) next.delete('page');
    setParams(next, { replace: true });
  };

  const list = useAsync((s) => ownersApi.list({ page, pageSize: 15, q: q || undefined, status, type, verificationStatus: verification }, s), [page, q, status, type, verification]);
  const filtered = !!(q || status || type || verification);

  return (
    <>
      <form
        role="search"
        onSubmit={(e) => { e.preventDefault(); set({ q: search.trim() }); }}
        className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr_1fr_auto]"
      >
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-muted" />
          <Input aria-label="Search owners" className="pl-9" placeholder="Search name, code, contact, email, phone, city" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Select aria-label="Status" value={status} onChange={(e) => set({ status: e.target.value })}><option value="">All statuses</option>{OWNER_STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select>
        <Select aria-label="Owner type" value={type} onChange={(e) => set({ type: e.target.value })}><option value="">All types</option><option value="BUSINESS">Business</option><option value="INDIVIDUAL">Individual</option></Select>
        <Select aria-label="Verification" value={verification} onChange={(e) => set({ verification: e.target.value })}><option value="">Any verification</option><option value="PENDING">Pending</option><option value="VERIFIED">Verified</option><option value="REJECTED">Rejected</option></Select>
        <Button type="submit" variant="outline">Search</Button>
      </form>

      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-64 rounded-card" />}
      {list.data && list.data.items.length === 0 && (
        <EmptyState
          title={filtered ? 'No owners match these filters' : 'No bus owners yet'}
          description={filtered ? 'Try clearing a filter or searching for something else.' : 'Register the first bus owner to start onboarding buses and agreements.'}
          action={filtered ? <Button variant="outline" onClick={() => { setSearch(''); setParams({}, { replace: true }); }}>Clear filters</Button> : canCreate ? <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Register owner</Button> : undefined}
        />
      )}
      {list.data && list.data.items.length > 0 && (
        <>
          <Table minWidth={860}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Owner', 'Code', 'Type', 'Status', 'Verification', 'Contact', 'City', 'Registered'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((o) => (
                <tr key={o.id} className="hover:bg-slate-50/70">
                  <td className={td}><Link to={`/owners/${o.id}`} className="font-bold text-brand hover:underline">{o.displayName}</Link>{o.isPlatformOwned && <Badge tone="brand" className="ml-2">Platform</Badge>}<p className="text-xs text-muted">{o.legalName}</p></td>
                  <td className={`${td} font-mono text-xs`}>{o.code}</td>
                  <td className={td}>{titleCase(o.type)}</td>
                  <td className={td}><StatusBadge status={o.status} /></td>
                  <td className={td}><StatusBadge status={o.verificationStatus} /></td>
                  <td className={td}>{o.contactPerson ?? '—'}<p className="text-xs text-muted">{o.phone ?? o.email ?? ''}</p></td>
                  <td className={td}>{o.city ?? '—'}</td>
                  <td className={td}>{fmtDate(o.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={(p) => set({ page: String(p) })} />
        </>
      )}
      {creating && <RegisterOwnerDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function ChangeRequests() {
  const [status, setStatus] = useState('PENDING');
  const [page, setPage] = useState(1);
  const canDecide = useCan('owners.approve');
  const list = useAsync((s) => ownersApi.changeRequests({ status: status || undefined, page }, s), [status, page]);
  const [deciding, setDeciding] = useState<{ row: ChangeRequest; approve: boolean } | null>(null);
  const { busy } = useSubmit();

  return (
    <>
      <div className="mb-4 flex items-center gap-3">
        <label htmlFor="cr-status" className="text-sm font-semibold text-muted">Show</label>
        <Select id="cr-status" className="w-44" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="PENDING">Pending</option><option value="APPROVED">Approved</option><option value="REJECTED">Rejected</option><option value="">All</option></Select>
      </div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-40 rounded-card" />}
      {list.data?.items.length === 0 && <EmptyState title="No change requests" description="Changes to legal name, PAN, GSTIN and bank accounts of an approved owner wait here for an independent approver." />}
      <ul className="space-y-3">
        {list.data?.items.map((r) => (
          <li key={r.id} className="rounded-card border border-line bg-white p-4 shadow-card">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-bold">{titleCase(r.kind)} <StatusBadge status={r.status} /> <Link to={`/owners/${r.ownerId}`} className="text-sm font-semibold text-brand hover:underline">View owner</Link></p>
                <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                  {Object.entries(r.summary ?? {}).map(([k, v]) => <div key={k}><dt className="inline text-muted">{titleCase(k.replace(/([A-Z])/g, '_$1'))}: </dt><dd className="inline font-medium">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></div>)}
                </dl>
                {r.reason && <p className="mt-2 text-sm text-slate-700">“{r.reason}”</p>}
                <p className="mt-1 text-xs text-muted">Requested {fmtDateTime(r.createdAt)}{r.decidedAt ? ` · decided ${fmtDateTime(r.decidedAt)}${r.decisionNote ? `: ${r.decisionNote}` : ''}` : ''}</p>
              </div>
              {r.status === 'PENDING' && canDecide && (
                <div className="flex gap-2">
                  <Button size="sm" disabled={busy} onClick={() => setDeciding({ row: r, approve: true })}><Check className="h-4 w-4" /> Approve</Button>
                  <Button size="sm" variant="outline" onClick={() => setDeciding({ row: r, approve: false })}><X className="h-4 w-4" /> Reject</Button>
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
      {list.data && <Pagination meta={list.data.meta} onPage={setPage} />}
      {deciding && (
        <ReasonDialog
          open
          title={deciding.approve ? 'Approve this change?' : 'Reject this change?'}
          message={deciding.approve ? 'The change is applied immediately. You cannot approve a change you requested yourself.' : undefined}
          label={deciding.approve ? 'Note' : 'Reason for rejection'}
          required={!deciding.approve}
          confirmLabel={deciding.approve ? 'Approve and apply' : 'Reject'}
          danger={!deciding.approve}
          success={deciding.approve ? 'Change approved and applied.' : 'Change rejected.'}
          onConfirm={async (note) => { await ownersApi.decideChange(deciding.row.id, deciding.approve, note || undefined); list.reload(); }}
          onClose={() => setDeciding(null)}
        />
      )}
    </>
  );
}

export default function OwnersPage() {
  const { ownerId } = useOwnerScope();
  const canView = useCan('owners.view');
  const canCreate = useCan('owners.create');
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const tab = params.get('tab') === 'changes' ? 'changes' : 'owners';

  // Owner users have no owner list: they work on their own record.
  if (!canView && ownerId) return <Navigate to={`/owners/${ownerId}`} replace />;

  return (
    <>
      <PageHeader
        title="Bus owners"
        description="Onboarding, KYC, approval and lifecycle of the owners who operate buses on IPBS."
        actions={canCreate && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Register owner</Button>}
      />
      <Tabs label="Owner views" value={tab} onChange={(t) => setParams(t === 'changes' ? { tab: 'changes' } : {}, { replace: true })} items={[{ id: 'owners', label: 'Owners' }, { id: 'changes', label: 'Change requests' }]} />
      {tab === 'owners' ? <OwnerList /> : <ChangeRequests />}
      {creating && <RegisterOwnerDialog onClose={() => setCreating(false)} />}
    </>
  );
}
