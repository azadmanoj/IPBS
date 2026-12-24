import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { OwnerSelect } from '@/components/owner-select';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Alert } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useOwnerScope } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { api } from '@/lib/api';
import { ACTION_LABELS, pricingApi, type ActionType, type PricingRule, type RuleInput, type RuleScope } from '@/lib/clients/pricing';
import { buildIst, istParts } from '@/lib/format';
import type { Bus, RouteItem, TripSummary } from '@/types/api';
import { ConditionEditor, fromCondition, toCondition, type CondDraft } from './condition-editor';

interface ActionDraft { type: ActionType; value: string; cap: string; label: string }

const SCOPES: Array<[RuleScope, string]> = [['GLOBAL', 'Everything (platform-wide)'], ['OWNER', 'One owner'], ['ROUTE', 'One route'], ['BUS', 'One bus'], ['TRIP', 'One trip']];

/** Create a rule, or edit one. Editing an approved rule never overwrites it: the API creates a new version for approval. */
export function RuleForm({ rule, onClose, onSaved }: { rule: PricingRule | 'new' | null; onClose: () => void; onSaved: (r: PricingRule) => void }) {
  const editing = rule && rule !== 'new' ? rule : null;
  const { isPlatform, ownerId: myOwner } = useOwnerScope();
  const { run, busy } = useSubmit();
  const routes = useAsync((s) => api.get<RouteItem[]>('/admin/routes', undefined, s), []);
  const buses = useAsync((s) => api.get<Bus[]>('/admin/buses', undefined, s), []);
  const trips = useAsync((s) => api.page<TripSummary>('/admin/trips', { pageSize: 50, upcomingOnly: true }, s).then((p) => p.items), []);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [scopeType, setScopeType] = useState<RuleScope>('GLOBAL');
  const [scopeId, setScopeId] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [priority, setPriority] = useState('100');
  const [stack, setStack] = useState<'STACK' | 'EXCLUSIVE'>('STACK');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [conds, setConds] = useState<CondDraft[]>([]);
  const [actions, setActions] = useState<ActionDraft[]>([{ type: 'ADD_PERCENT', value: '', cap: '', label: '' }]);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<string[]>([]);

  useEffect(() => {
    if (!rule) return;
    setErrors([]);
    if (rule === 'new') {
      setName(''); setDescription(''); setScopeType(isPlatform ? 'GLOBAL' : 'OWNER'); setScopeId(isPlatform ? '' : myOwner ?? ''); setOwnerId(''); setPriority('100'); setStack('STACK');
      setFromDate(''); setToDate(''); setConds([]); setActions([{ type: 'ADD_PERCENT', value: '', cap: '', label: '' }]); setReason('');
      return;
    }
    setName(rule.name); setDescription(rule.description ?? ''); setScopeType(rule.scopeType); setScopeId(rule.scopeId ?? ''); setOwnerId(rule.ownerId ?? '');
    setPriority(String(rule.priority)); setStack(rule.stackMode);
    setFromDate(rule.effectiveFrom ? istParts(rule.effectiveFrom).date : ''); setToDate(rule.effectiveTo ? istParts(rule.effectiveTo).date : '');
    setConds(rule.conditions.map(fromCondition));
    setActions(rule.actions.map((a) => ({ type: a.type, value: String(a.value), cap: a.cap != null ? String(a.cap) : '', label: a.label ?? '' })));
    setReason('');
  }, [rule, isPlatform, myOwner]);

  const targets = useMemo((): Array<[string, string]> => {
    if (scopeType === 'ROUTE') return (routes.data ?? []).map((r) => [r.id, `${r.source.name} → ${r.destination.name}`]);
    if (scopeType === 'BUS') return (buses.data ?? []).map((b) => [b.id, `${b.name} (${b.registrationNumber})`]);
    if (scopeType === 'TRIP') return (trips.data ?? []).map((t) => [t.id, `${t.route.source} → ${t.route.destination} · ${new Date(t.departureTime).toLocaleString()} · ${t.bus.name}`]);
    return [];
  }, [scopeType, routes.data, buses.data, trips.data]);

  if (!rule) return null;

  const save = async () => {
    const errs: string[] = [];
    if (name.trim().length < 2) errs.push('Enter a rule name.');
    if (scopeType !== 'GLOBAL' && scopeType !== 'OWNER' && !scopeId) errs.push(`Choose the ${scopeType.toLowerCase()} this rule applies to.`);
    if (scopeType === 'OWNER' && isPlatform && !scopeId) errs.push('Choose the owner this rule applies to.');
    const p = Number(priority);
    if (!/^\d+$/.test(priority) || p > 100000) errs.push('Priority must be a whole number (lower runs first).');
    if (fromDate && toDate && toDate < fromDate) errs.push('The end date must not be before the start date.');
    const conditions = conds.map(toCondition);
    for (const c of conditions) if (!c.ok) errs.push(c.error);
    const parsedActions = actions.map((a, i) => {
      const v = Number(a.value);
      if (a.value.trim() === '' || Number.isNaN(v) || v < 0) { errs.push(`Action ${i + 1}: enter a non-negative value.`); return null; }
      if (a.type === 'SUBTRACT_PERCENT' && v > 100) errs.push(`Action ${i + 1}: a percentage decrease cannot exceed 100.`);
      const cap = a.cap.trim() === '' ? undefined : Number(a.cap);
      if (cap !== undefined && (Number.isNaN(cap) || cap < 0)) errs.push(`Action ${i + 1}: the cap must be a non-negative number.`);
      return { type: a.type, value: v, ...(cap !== undefined ? { cap } : {}), ...(a.label.trim() ? { label: a.label.trim() } : {}) };
    });
    if (reason.trim().length < 3) errs.push('Write a short reason for the change (kept in the audit log).');
    setErrors(errs);
    if (errs.length) return;

    const body: RuleInput = {
      name: name.trim(), description: description.trim() || undefined, scopeType,
      scopeId: scopeType === 'GLOBAL' ? undefined : scopeType === 'OWNER' ? (isPlatform ? scopeId : myOwner ?? undefined) : scopeId,
      ownerId: isPlatform && scopeType !== 'OWNER' && ownerId ? ownerId : undefined,
      priority: p, stackMode: stack,
      effectiveFrom: fromDate ? new Date(buildIst(fromDate, '00:00')).toISOString() : undefined,
      effectiveTo: toDate ? new Date(buildIst(toDate, '23:59')).toISOString() : undefined,
      conditions: conditions.map((c) => (c as { ok: true; value: RuleInput['conditions'][number] }).value),
      actions: parsedActions.filter((a): a is NonNullable<typeof a> => a !== null), reason: reason.trim(),
    };
    const r = await run(
      () => (editing ? pricingApi.update(editing.id, { ...body, scopeId: body.scopeId, reason: body.reason }) : pricingApi.create(body)),
      { success: editing ? (editing.status === 'APPROVED' ? 'New version created and sent for approval. The current version stays live.' : 'Rule updated.') : 'Rule created and sent for approval.' },
    );
    if (r.ok) { onSaved(r.data); onClose(); }
  };

  return (
    <Dialog open onClose={() => !busy && onClose()} title={editing ? `Edit “${editing.name}”` : 'New pricing rule'} className="max-w-3xl"
      description="Rules adjust the trip’s base fare. Lower priority numbers run first; at equal priority the more specific scope runs first.">
      <div className="space-y-5">
        {editing?.status === 'APPROVED' && <Alert tone="info">This rule is live. Saving creates <b>version {editing.version + 1}</b> that needs approval; version {editing.version} keeps applying until then.</Alert>}
        {errors.length > 0 && <Alert tone="danger"><ul className="list-disc pl-4">{errors.map((e) => <li key={e}>{e}</li>)}</ul></Alert>}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Rule name" htmlFor="rl-name"><Input id="rl-name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Priority" htmlFor="rl-prio" hint="Lower numbers run first."><Input id="rl-prio" inputMode="numeric" value={priority} onChange={(e) => setPriority(e.target.value)} /></Field>
          <Field label="Applies to" htmlFor="rl-scope">
            <Select id="rl-scope" value={scopeType} onChange={(e) => { setScopeType(e.target.value as RuleScope); setScopeId(''); }}>
              {SCOPES.filter(([s]) => isPlatform || s === 'OWNER' || s === 'BUS' || s === 'TRIP').map(([s, l]) => <option key={s} value={s}>{l}</option>)}
            </Select>
          </Field>
          {scopeType === 'OWNER' && isPlatform && <Field label="Owner" htmlFor="rl-owner"><OwnerSelect id="rl-owner" value={scopeId} onChange={setScopeId} /></Field>}
          {(scopeType === 'ROUTE' || scopeType === 'BUS' || scopeType === 'TRIP') && (
            <Field label={scopeType === 'ROUTE' ? 'Route' : scopeType === 'BUS' ? 'Bus' : 'Trip'} htmlFor="rl-target">
              <Select id="rl-target" value={scopeId} onChange={(e) => setScopeId(e.target.value)}><option value="">Choose…</option>{targets.map(([id, l]) => <option key={id} value={id}>{l}</option>)}</Select>
            </Field>
          )}
          {isPlatform && scopeType !== 'OWNER' && scopeType !== 'GLOBAL' && (
            <Field label="Limit to owner (optional)" htmlFor="rl-lim"><OwnerSelect id="rl-lim" allowAll value={ownerId} onChange={setOwnerId} /></Field>
          )}
          {isPlatform && scopeType === 'GLOBAL' && (
            <Field label="Limit to owner (optional)" htmlFor="rl-lim2" hint="Leave empty for every owner."><OwnerSelect id="rl-lim2" allowAll value={ownerId} onChange={setOwnerId} /></Field>
          )}
          <Field label="When several rules match" htmlFor="rl-stack" hint={stack === 'EXCLUSIVE' ? 'Rules with a higher priority number are skipped for the seats this rule matches.' : 'Adjustments are applied one after another in priority order.'}>
            <Select id="rl-stack" value={stack} onChange={(e) => setStack(e.target.value as 'STACK' | 'EXCLUSIVE')}><option value="STACK">Stack with other rules</option><option value="EXCLUSIVE">Exclusive (stop later rules)</option></Select>
          </Field>
          <Field label="Effective from (optional, IST)" htmlFor="rl-from"><Input id="rl-from" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} /></Field>
          <Field label="Effective until (optional, IST)" htmlFor="rl-to"><Input id="rl-to" type="date" min={fromDate || undefined} value={toDate} onChange={(e) => setToDate(e.target.value)} /></Field>
        </div>
        <Field label="Description (optional)" htmlFor="rl-desc"><Input id="rl-desc" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>

        <section>
          <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-muted">Conditions</h3>
          <ConditionEditor value={conds} onChange={setConds} routes={routes.data ?? []} />
        </section>

        <section>
          <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-muted">Fare adjustments</h3>
          <div className="space-y-2">
            {actions.map((a, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[1.3fr_1fr_1fr_auto]">
                <Select aria-label="Adjustment type" value={a.type} onChange={(e) => setActions(actions.map((x, idx) => (idx === i ? { ...x, type: e.target.value as ActionType } : x)))}>
                  {(Object.keys(ACTION_LABELS) as ActionType[]).map((t) => <option key={t} value={t}>{ACTION_LABELS[t]}</option>)}
                </Select>
                <Input aria-label="Adjustment value" inputMode="decimal" placeholder={a.type.endsWith('PERCENT') ? '10' : a.type === 'MULTIPLY' ? '1.15' : '100'} value={a.value} onChange={(e) => setActions(actions.map((x, idx) => (idx === i ? { ...x, value: e.target.value } : x)))} />
                <Input aria-label="Maximum change per seat (optional)" inputMode="decimal" placeholder="Max change (optional)" value={a.cap} onChange={(e) => setActions(actions.map((x, idx) => (idx === i ? { ...x, cap: e.target.value } : x)))} />
                <Button type="button" size="icon" variant="ghost" aria-label="Remove adjustment" disabled={actions.length === 1} onClick={() => setActions(actions.filter((_, idx) => idx !== i))}><Trash2 className="h-4 w-4 text-danger" /></Button>
              </div>
            ))}
            <Button type="button" size="sm" variant="outline" onClick={() => setActions([...actions, { type: 'ADD_AMOUNT', value: '', cap: '', label: '' }])}><Plus className="h-4 w-4" /> Add adjustment</Button>
          </div>
        </section>

        <Field label="Reason for this change (audit log)" htmlFor="rl-reason"><Textarea id="rl-reason" className="min-h-16" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="flex justify-end gap-3">
          <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={save}>{editing ? (editing.status === 'APPROVED' ? 'Create new version' : 'Save changes') : 'Create rule'}</Button>
        </div>
      </div>
    </Dialog>
  );
}
