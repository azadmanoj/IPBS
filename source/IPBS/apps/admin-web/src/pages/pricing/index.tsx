import { AlertTriangle, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageHeader, Pagination, Table, td, th } from '@/components/admin-ui';
import { StatusBadge } from '@/components/status-badge';
import { Tabs, type TabItem } from '@/components/tabs';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { Switch } from '@/components/admin-ui';
import { useAsync } from '@/hooks/use-async';
import { useCan, useCanAny } from '@/hooks/use-can';
import { describeAction, describeCondition, pricingApi } from '@/lib/clients/pricing';
import { fmtDate } from '@/lib/format';
import { CouponsTab } from './coupons-tab';
import { HolidaysTab } from './holidays-tab';
import { RuleDetail } from './rule-detail';
import { RuleForm } from './rule-form';
import { Simulator } from './simulator';

type TabId = 'rules' | 'simulate' | 'coupons' | 'holidays';

export default function PricingPage() {
  const [params, setParams] = useSearchParams();
  const canWrite = useCanAny('pricing.manage', 'pricing.owner.manage');
  const canHolidays = useCan('pricing.manage');
  const tabs = useMemo(() => {
    const t: Array<TabItem<TabId>> = [{ id: 'rules', label: 'Rules' }, { id: 'simulate', label: 'Fare simulator' }, { id: 'coupons', label: 'Coupons' }];
    if (canHolidays) t.push({ id: 'holidays', label: 'Holidays' });
    return t;
  }, [canHolidays]);
  const requested = params.get('tab') as TabId | null;
  const tab: TabId = tabs.some((t) => t.id === requested) ? (requested as TabId) : 'rules';

  const [status, setStatus] = useState('');
  const [history, setHistory] = useState(false);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<'new' | null>(null);
  const [openId, setOpenId] = useState<string | null>(params.get('rule'));
  const list = useAsync((s) => pricingApi.rules({ page, status: status || undefined, includeSuperseded: history || undefined, q: q || undefined }, s), [page, status, history, q]);
  const pending = useAsync((s) => pricingApi.rules({ status: 'PENDING' }, s).then((p) => p.meta.total), []);
  const conflicts = useAsync((s) => pricingApi.allConflicts(s), []);
  const blocking = conflicts.data?.conflicts.filter((c) => c.severity === 'BLOCKING') ?? [];

  const reloadAll = () => { list.reload(); pending.reload(); conflicts.reload(); };

  return (
    <>
      <PageHeader title="Pricing" description="Rules that adjust fares, the coupons customers can use, and the holiday calendar. Changes to a live rule become a new version that needs independent approval." actions={tab === 'rules' && canWrite ? <Button onClick={() => setForm('new')}><Plus className="h-4 w-4" /> New rule</Button> : undefined} />
      <Tabs label="Pricing sections" value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} items={tabs.map((t) => (t.id === 'rules' ? { ...t, count: pending.data ?? undefined } : t))} />

      {tab === 'rules' && (
        <>
          {blocking.length > 0 && (
            <Alert tone="danger" className="mb-4">
              <p className="flex items-center gap-1.5 font-bold"><AlertTriangle className="h-4 w-4" /> {blocking.length} conflict{blocking.length === 1 ? '' : 's'} between live rules</p>
              <ul className="mt-1 list-disc pl-5">{blocking.slice(0, 3).map((c) => <li key={c.message}>{c.message}</li>)}</ul>
            </Alert>
          )}
          <div className="mb-4 flex flex-wrap items-end gap-4">
            <div className="w-56"><label htmlFor="pr-q" className="mb-1 block text-xs font-semibold text-muted">Search</label><Input id="pr-q" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
            <div className="w-48"><label htmlFor="pr-status" className="mb-1 block text-xs font-semibold text-muted">Status</label>
              <Select id="pr-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option><option value="PENDING">Pending approval</option><option value="APPROVED">Approved</option><option value="REJECTED">Rejected</option></Select></div>
            <div className="flex items-center gap-2 pb-2"><Switch checked={history} onChange={(v) => { setHistory(v); setPage(1); }} label="Show replaced versions" /><span className="text-sm font-medium">Show replaced versions</span></div>
          </div>
          {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
          {list.loading && !list.data && <Skeleton className="h-64 rounded-card" />}
          {list.data && (list.data.items.length === 0 ? <EmptyState title="No pricing rules" description="Without rules every seat sells at the trip's base fare." action={canWrite ? <Button onClick={() => setForm('new')}>New rule</Button> : undefined} /> : (
            <div className={list.loading ? 'opacity-60 transition-opacity' : ''}>
              <Table minWidth={1000}>
                <thead className="border-b border-line bg-slate-50"><tr>{['Rule', 'Applies to', 'When', 'Adjustment', 'Priority', 'Effective', 'Status', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-line">
                  {list.data.items.map((r) => (
                    <tr key={r.id} className="cursor-pointer hover:bg-slate-50/70" onClick={() => setOpenId(r.id)}>
                      <td className={td}><button className="text-left font-bold text-brand hover:underline" onClick={(e) => { e.stopPropagation(); setOpenId(r.id); }}>{r.name}</button> <Badge tone="neutral">v{r.version}</Badge>{r.supersededAt && <Badge tone="neutral" className="ml-1">replaced</Badge>}</td>
                      <td className={`${td} text-xs`}>{r.scopeType === 'GLOBAL' ? 'Everything' : r.scopeType.charAt(0) + r.scopeType.slice(1).toLowerCase()}{r.stackMode === 'EXCLUSIVE' && <Badge tone="warning" className="ml-1">exclusive</Badge>}</td>
                      <td className={`${td} max-w-60 text-xs`}>{r.conditions.length ? r.conditions.map(describeCondition).join('; ') : <span className="text-muted">Always</span>}</td>
                      <td className={`${td} text-xs font-semibold`}>{r.actions.map(describeAction).join(' · ')}</td>
                      <td className={td}>{r.priority}</td>
                      <td className={`${td} text-xs`}>{r.effectiveFrom ? fmtDate(r.effectiveFrom) : 'Now'} – {r.effectiveTo ? fmtDate(r.effectiveTo) : 'No end'}</td>
                      <td className={td}><div className="flex flex-wrap gap-1"><StatusBadge status={r.status} />{!r.isActive && !r.supersededAt && <StatusBadge status="INACTIVE" />}</div></td>
                      <td className={`${td} text-right`}><Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setOpenId(r.id); }}>Open</Button></td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              <Pagination meta={list.data.meta} onPage={setPage} />
            </div>
          ))}
          <div className="mt-6 rounded-xl bg-slate-50 p-4 text-xs text-slate-600">
            <p className="font-bold text-slate-700">Precedence</p>
            <p className="mt-1">Rules run in this order: lower priority number first; at equal priority the more specific scope first (trip → bus → route → owner → everything); then the older rule. An exclusive rule stops every rule with a higher priority number. Rules that would give order-dependent results at the same priority and scope cannot both be approved.</p>
          </div>
        </>
      )}

      {tab === 'simulate' && <div className="rounded-card border border-line/70 bg-white p-5 shadow-card"><h2 className="mb-1 text-lg font-bold">Fare simulator</h2><p className="mb-4 text-sm text-muted">The real price calculation for any trip and seats at any booking date – rules, coupon, convenience fee and taxes.</p><Simulator /></div>}
      {tab === 'coupons' && <CouponsTab />}
      {tab === 'holidays' && canHolidays && <HolidaysTab />}

      {form && <RuleForm rule={form} onClose={() => setForm(null)} onSaved={(r) => { reloadAll(); setOpenId(r.id); }} />}
      {openId && <RuleDetail id={openId} onClose={() => { setOpenId(null); if (params.get('rule')) { const n = new URLSearchParams(params); n.delete('rule'); setParams(n, { replace: true }); } }} onChanged={reloadAll} />}
    </>
  );
}
