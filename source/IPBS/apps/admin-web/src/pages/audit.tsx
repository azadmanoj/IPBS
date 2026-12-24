import { ChevronDown, ChevronRight } from 'lucide-react';
import { Fragment, useState } from 'react';
import { PageHeader, Pagination, Table, td, th } from '@/components/admin-ui';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';

interface AuditRow {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  ownerId: string | null;
  actorRole: string | null;
  actor: { name: string; email: string } | null;
  before: unknown;
  after: unknown;
  reason: string | null;
  createdAt: string;
}

const tone = (a: string) => (/(DELETE|REJECT|SUSPEND|TERMINAT|CANCEL|REVERS)/.test(a) ? 'danger' : /(APPROVE|ACTIVAT|VERIF|CREATE)/.test(a) ? 'success' : 'brand') as 'danger' | 'success' | 'brand';

export default function AuditPage() {
  const [page, setPage] = useState(1);
  const [entityType, setEntityType] = useState('');
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const list = useAsync(
    (s) => api.page<AuditRow>('/admin/audit-logs', { page, pageSize: 25, entityType: entityType || undefined, action: action || undefined, from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined, to: to ? new Date(`${to}T23:59:59`).toISOString() : undefined }, s),
    [page, entityType, action, from, to],
  );
  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1); };

  return (
    <>
      <PageHeader title="Audit log" description="Who changed what, when and why. Records are append-only and cannot be edited or deleted." />
      <div className="mb-5 grid gap-3 rounded-card border border-line/70 bg-white p-4 shadow-card sm:grid-cols-2 lg:grid-cols-5">
        <div><Label htmlFor="a-type">Entity</Label><Input id="a-type" placeholder="e.g. Booking, Role" value={entityType} onChange={(e) => reset(setEntityType)(e.target.value)} /></div>
        <div><Label htmlFor="a-act">Action contains</Label><Input id="a-act" placeholder="e.g. CONFIG, CANCEL" value={action} onChange={(e) => reset(setAction)(e.target.value)} /></div>
        <div><Label htmlFor="a-from">From</Label><input id="a-from" type="date" value={from} onChange={(e) => reset(setFrom)(e.target.value)} className="h-11 w-full rounded-xl border border-line bg-white px-3 text-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" /></div>
        <div><Label htmlFor="a-to">To</Label><input id="a-to" type="date" value={to} onChange={(e) => reset(setTo)(e.target.value)} className="h-11 w-full rounded-xl border border-line bg-white px-3 text-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" /></div>
        <div className="flex items-end">{(entityType || action || from || to) && <Button variant="ghost" onClick={() => { setEntityType(''); setAction(''); setFrom(''); setTo(''); setPage(1); }}>Clear filters</Button>}</div>
      </div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-96 rounded-card" />}
      {list.data && (list.data.items.length === 0 ? <EmptyState title="No audit entries match" /> : (
        <div className={list.loading ? 'opacity-60 transition-opacity' : ''}>
          <Table minWidth={900}>
            <thead className="border-b border-line bg-slate-50"><tr>{['', 'When', 'Action', 'Entity', 'By', 'Reason'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((r) => (
                <Fragment key={r.id}>
                  <tr className="cursor-pointer hover:bg-slate-50/70" onClick={() => setOpen(open === r.id ? null : r.id)}>
                    <td className={`${td} w-8`}>{open === r.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</td>
                    <td className={`${td} whitespace-nowrap text-xs`}>{fmtDateTime(r.createdAt)}</td>
                    <td className={td}><Badge tone={tone(r.action)}>{r.action}</Badge></td>
                    <td className={td}><p className="font-semibold">{r.entityType}</p><p className="font-mono text-[10px] text-muted">{r.entityId?.slice(0, 8)}</p></td>
                    <td className={`${td} text-xs`}>{r.actor?.name ?? 'System'}<br /><span className="text-muted">{r.actorRole}</span></td>
                    <td className={`${td} max-w-xs truncate text-xs`}>{r.reason ?? '—'}</td>
                  </tr>
                  {open === r.id && (
                    <tr><td colSpan={6} className="bg-slate-50 px-6 py-4">
                      <div className="grid gap-4 md:grid-cols-2">
                        <div><p className="mb-1 text-xs font-bold uppercase text-muted">Before</p><pre className="max-h-56 overflow-auto rounded-lg bg-white p-3 text-[11px] ring-1 ring-line">{JSON.stringify(r.before, null, 2) ?? '—'}</pre></div>
                        <div><p className="mb-1 text-xs font-bold uppercase text-muted">After</p><pre className="max-h-56 overflow-auto rounded-lg bg-white p-3 text-[11px] ring-1 ring-line">{JSON.stringify(r.after, null, 2) ?? '—'}</pre></div>
                      </div>
                    </td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </div>
      ))}
    </>
  );
}
