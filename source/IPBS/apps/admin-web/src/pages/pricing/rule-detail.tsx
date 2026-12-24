import { AlertTriangle, CheckCircle2, History, Pencil } from 'lucide-react';
import { useState } from 'react';
import { DefList } from '@/components/def-list';
import { ReasonDialog } from '@/components/reason-dialog';
import { StatusBadge } from '@/components/status-badge';
import { Tabs } from '@/components/tabs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCan, useCanAny } from '@/hooks/use-can';
import { describeAction, describeCondition, pricingApi } from '@/lib/clients/pricing';
import { fmtDateTime, titleCase } from '@/lib/format';
import { RuleForm } from './rule-form';
import { Simulator } from './simulator';

type Tab = 'overview' | 'simulate' | 'versions';

const SCOPE_TEXT: Record<string, string> = { GLOBAL: 'Everything', OWNER: 'Owner', ROUTE: 'Route', BUS: 'Bus', TRIP: 'Trip' };

/**
 * A rule with everything an approver needs: terms, conflicts with live rules, version history and a fare simulation that
 * includes this rule. Approval is refused by the API while a blocking conflict exists; the UI shows why before the click.
 */
export function RuleDetail({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const canApprove = useCan('pricing.approve');
  const canManage = useCanAny('pricing.manage', 'pricing.owner.manage');
  const [tab, setTab] = useState<Tab>('overview');
  const [editing, setEditing] = useState(false);
  const [decision, setDecision] = useState<'approve' | 'reject' | 'activate' | 'deactivate' | null>(null);
  const rule = useAsync((s) => pricingApi.rule(id, s), [id]);
  const conflicts = useAsync((s) => pricingApi.conflicts(id, s), [id]);
  const versions = useAsync((s) => pricingApi.versions(id, s), [id]);

  const r = rule.data;
  const blocking = conflicts.data?.conflicts.filter((c) => c.severity === 'BLOCKING') ?? [];
  const reloadAll = () => { rule.reload(); conflicts.reload(); versions.reload(); onChanged(); };
  const current = r && !r.supersededAt;

  return (
    <Dialog open onClose={onClose} title={r ? `${r.name} · v${r.version}` : 'Pricing rule'} className="max-w-4xl" description="Terms, conflicts, history and a live fare simulation.">
      {rule.error && <ErrorState message={rule.error} onRetry={rule.reload} />}
      {!r && !rule.error && <Skeleton className="h-64" />}
      {r && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={r.status} />
            {r.supersededAt ? <Badge tone="neutral">Superseded {fmtDateTime(r.supersededAt)}</Badge> : <Badge tone={r.isActive ? 'success' : 'neutral'}>{r.isActive ? 'Switched on' : 'Switched off'}</Badge>}
            <Badge tone="brand">Version {r.version}</Badge>
            <div className="ml-auto flex flex-wrap gap-2">
              {canManage && current && <Button size="sm" variant="outline" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> {r.status === 'APPROVED' ? 'New version' : 'Edit'}</Button>}
              {canManage && current && r.status === 'APPROVED' && <Button size="sm" variant="outline" onClick={() => setDecision(r.isActive ? 'deactivate' : 'activate')}>{r.isActive ? 'Switch off' : 'Switch on'}</Button>}
              {canApprove && r.status === 'PENDING' && (
                <>
                  <Button size="sm" disabled={blocking.length > 0} onClick={() => setDecision('approve')}><CheckCircle2 className="h-4 w-4" /> Approve</Button>
                  <Button size="sm" variant="danger" onClick={() => setDecision('reject')}>Reject</Button>
                </>
              )}
            </div>
          </div>

          {r.status === 'PENDING' && (
            <Alert tone="info">Pending approval. Use <b>Simulate</b> to see the complete fare with this rule and without it. The person who proposed a change cannot approve it.</Alert>
          )}
          {conflicts.data && conflicts.data.conflicts.length > 0 && (
            <Alert tone={blocking.length ? 'danger' : 'warning'}>
              <p className="flex items-center gap-1.5 font-bold"><AlertTriangle className="h-4 w-4" /> {blocking.length ? 'This rule conflicts with a live rule and cannot be approved yet' : 'Heads-up before approving'}</p>
              <ul className="mt-1 list-disc pl-5">{conflicts.data.conflicts.map((c) => <li key={c.message}>{c.message}</li>)}</ul>
            </Alert>
          )}

          <Tabs<Tab> label="Rule sections" value={tab} onChange={setTab} items={[{ id: 'overview', label: 'Terms' }, { id: 'simulate', label: 'Simulate fare' }, { id: 'versions', label: 'Versions', count: versions.data && versions.data.length > 1 ? versions.data.length : undefined }]} />

          {tab === 'overview' && (
            <div className="space-y-5">
              <DefList cols={3} items={[
                ['Applies to', `${SCOPE_TEXT[r.scopeType]}${r.scopeId ? ` (${r.scopeId.slice(0, 8)}…)` : ''}`],
                ['Priority', `${r.priority} (lower runs first)`],
                ['Mode', r.stackMode === 'EXCLUSIVE' ? 'Exclusive – stops later rules' : 'Stacks with other rules'],
                ['Effective from', r.effectiveFrom ? fmtDateTime(r.effectiveFrom) : 'Immediately'],
                ['Effective until', r.effectiveTo ? fmtDateTime(r.effectiveTo) : 'No end date'],
                ['Description', r.description],
              ]} />
              <section>
                <h3 className="mb-1.5 text-sm font-bold uppercase tracking-wide text-muted">Conditions</h3>
                {r.conditions.length ? <ul className="list-disc space-y-0.5 pl-5 text-sm">{r.conditions.map((c, i) => <li key={i}>{describeCondition(c)}</li>)}</ul> : <p className="text-sm text-muted">None – applies to every seat in scope.</p>}
              </section>
              <section>
                <h3 className="mb-1.5 text-sm font-bold uppercase tracking-wide text-muted">Fare adjustments (in order)</h3>
                <ol className="list-decimal space-y-0.5 pl-5 text-sm">{r.actions.map((a, i) => <li key={i}><b>{describeAction(a)}</b> <span className="text-muted">{titleCase(a.type)}</span></li>)}</ol>
              </section>
              <div className="rounded-xl bg-slate-50 p-4 text-xs text-slate-600">
                <p className="font-bold text-slate-700">How rules combine</p>
                <p className="mt-1">1) Lower priority number first. 2) At equal priority, the more specific scope first (trip, bus, route, owner, everything). 3) An exclusive rule stops every rule with a higher priority number. Two rules with the same priority and scope whose result depends on order cannot both be approved.</p>
              </div>
            </div>
          )}

          {tab === 'simulate' && <Simulator ruleId={r.status === 'APPROVED' && r.isActive && !r.supersededAt ? undefined : r.id} />}

          {tab === 'versions' && (
            <ol className="space-y-3">
              {versions.data?.map((v) => (
                <li key={v.id} className={`rounded-xl border p-3 text-sm ${v.id === r.id ? 'border-brand bg-brand-50' : 'border-line'}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <History className="h-4 w-4 text-muted" /> <b>Version {v.version}</b> <StatusBadge status={v.status} />
                    {v.supersededAt && <Badge tone="neutral">replaced {fmtDateTime(v.supersededAt)}</Badge>}
                    <span className="ml-auto text-xs text-muted">created {fmtDateTime(v.createdAt)}</span>
                  </div>
                  <p className="mt-1.5 text-slate-700">{v.actions.map(describeAction).join(' · ')}{v.conditions.length ? ` — when ${v.conditions.map(describeCondition).join(' and ')}` : ''}</p>
                  <p className="text-xs text-muted">Priority {v.priority} · {v.effectiveFrom ? `from ${fmtDateTime(v.effectiveFrom)}` : 'no start date'}{v.effectiveTo ? ` until ${fmtDateTime(v.effectiveTo)}` : ''}</p>
                </li>
              )) ?? <Skeleton className="h-24" />}
            </ol>
          )}
        </div>
      )}

      {editing && r && <RuleForm rule={r} onClose={() => setEditing(false)} onSaved={reloadAll} />}
      <ReasonDialog open={!!decision} title={{ approve: 'Approve this rule', reject: 'Reject this rule', activate: 'Switch the rule on', deactivate: 'Switch the rule off' }[decision ?? 'approve']}
        danger={decision === 'reject' || decision === 'deactivate'} confirmLabel={titleCase(decision ?? 'confirm')} success="Done."
        message={decision === 'approve' ? 'The rule applies to new quotes and bookings immediately (or from its start date). Existing bookings keep the price they were sold at.' : undefined}
        onConfirm={async (reason) => { const fn = { approve: pricingApi.approve, reject: pricingApi.reject, activate: pricingApi.activate, deactivate: pricingApi.deactivate }[decision!]; await fn(r!.id, reason); reloadAll(); }} onClose={() => setDecision(null)} />
    </Dialog>
  );
}
