import { Check, History, Lock, Pencil, Plus, ShieldAlert, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { PageHeader, Switch } from '@/components/admin-ui';
import { OwnerSelect, useOwners } from '@/components/owner-select';
import { ReasonDialog } from '@/components/reason-dialog';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Label, Select, Textarea } from '@/components/ui/input';
import { Alert, Badge, Card, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { useSearchParams } from 'react-router-dom';
import { useCan, useOwnerScope } from '@/hooks/use-can';
import { api, errorMessage } from '@/lib/api';
import { fmtDate, fmtDateTime, titleCase } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Bus, RouteItem } from '@/types/api';

type Scope = 'GLOBAL' | 'OWNER' | 'ROUTE' | 'BUS' | 'TRIP';

interface Definition {
  key: string;
  category: string;
  description: string;
  scopes: Scope[];
  sensitive: boolean;
  ownerEditable: boolean;
  unit: string | null;
  seedDefault: unknown;
}

interface ConfigRow {
  id: string;
  key: string;
  category: string;
  scopeType: Scope;
  scopeId: string | null;
  value: unknown;
  isActive: boolean;
  inherit: boolean;
  allowOverride: boolean;
  currentVersion: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  hasPending: boolean;
}

interface PendingVersion {
  id: string;
  version: number;
  value: unknown;
  inherit: boolean;
  reason: string;
  createdAt: string;
  changedByUserId: string | null;
  configuration: { id: string; key: string; scopeType: Scope; scopeId: string | null };
}

interface HistoryResponse {
  configuration: ConfigRow;
  versions: Array<{ id: string; version: number; value: unknown; inherit: boolean; status: string; reason: string; createdAt: string; decisionNote: string | null; changedBy: string | null; approvedBy: string | null; effectiveFrom: string; isActive: boolean }>;
}

const CATEGORY_LABELS: Record<string, string> = {
  business: 'Business', financial: 'Financial', commission: 'Commission', registration: 'Registration & subscription', booking: 'Booking', cancellation: 'Cancellation & refunds',
  seat_lock: 'Seat lock', pricing: 'Pricing', tax: 'Tax', payment: 'Payment', settlement: 'Settlement', fleet: 'Fleet', staff_permissions: 'Staff permissions',
  notification: 'Notification', route: 'Route', customer: 'Customer', security: 'Security', platform: 'Platform',
};

const preview = (v: unknown) => {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  const s = JSON.stringify(v);
  return s.length > 70 ? `${s.slice(0, 67)}…` : s;
};

/** Edits a value using the most natural control for its shape; complex shapes fall back to validated JSON. */
function ValueEditor({ sample, value, onChange }: { sample: unknown; value: unknown; onChange: (v: unknown) => void }) {
  if (typeof sample === 'boolean') {
    return <div className="flex items-center gap-3"><Switch checked={!!value} onChange={onChange} label="Value" /><span className="text-sm font-semibold">{value ? 'Enabled' : 'Disabled'}</span></div>;
  }
  if (typeof sample === 'number') {
    return <Input inputMode="decimal" value={String(value ?? '')} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} aria-label="Value" />;
  }
  if (typeof sample === 'string') {
    return <Input value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} aria-label="Value" />;
  }
  if (Array.isArray(sample) && sample.every((x) => typeof x === 'string')) {
    return <Input value={Array.isArray(value) ? (value as string[]).join(', ') : ''} placeholder="Comma-separated values" onChange={(e) => onChange(e.target.value.split(',').map((x) => x.trim()).filter(Boolean))} aria-label="Values" />;
  }
  return <JsonEditor value={value} onChange={onChange} />;
}

function JsonEditor({ value, onChange }: { value: unknown; onChange: (v: unknown) => void }) {
  const [text, setText] = useState(JSON.stringify(value, null, 2));
  const [err, setErr] = useState('');
  return (
    <>
      <Textarea className="min-h-44 font-mono text-xs" value={text} aria-label="JSON value" invalid={!!err} onChange={(e) => {
        setText(e.target.value);
        try { onChange(JSON.parse(e.target.value)); setErr(''); } catch { setErr('Invalid JSON'); onChange(undefined); }
      }} />
      {err && <p className="mt-1 text-xs font-medium text-danger">{err}</p>}
    </>
  );
}

function EditDialog({ def, row, onClose, onSaved }: { def: Definition; row: ConfigRow | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const { isPlatform } = useOwnerScope();
  const buses = useAsync((s) => (def.scopes.includes('BUS') ? api.get<Bus[]>('/admin/buses', undefined, s) : Promise.resolve([] as Bus[])), [def.key]);
  const routes = useAsync((s) => (def.scopes.includes('ROUTE') ? api.get<RouteItem[]>('/admin/routes', undefined, s) : Promise.resolve([] as RouteItem[])), [def.key]);
  const trips = useAsync(async (s) => (def.scopes.includes('TRIP') ? (await api.page<any>('/admin/trips', { pageSize: 50, upcomingOnly: true }, s)).items : []), [def.key]);

  const allowedScopes = def.scopes.filter((s) => (isPlatform ? true : s !== 'GLOBAL' && s !== 'ROUTE'));
  const [scope, setScope] = useState<Scope>(row?.scopeType ?? allowedScopes[0] ?? 'GLOBAL');
  const [ownerId, setOwnerId] = useState(row?.scopeType === 'OWNER' ? row.scopeId ?? '' : '');
  const [targetId, setTargetId] = useState(row && row.scopeType !== 'OWNER' && row.scopeType !== 'GLOBAL' ? row.scopeId ?? '' : '');
  const [value, setValue] = useState<unknown>(row ? row.value : def.seedDefault);
  const [inherit, setInherit] = useState(row?.inherit ?? false);
  const [allowOverride, setAllowOverride] = useState(row?.allowOverride ?? true);
  const [from, setFrom] = useState(row ? row.effectiveFrom.slice(0, 10) : '');
  const [to, setTo] = useState(row?.effectiveTo ? row.effectiveTo.slice(0, 10) : '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const scopeId = scope === 'GLOBAL' ? undefined : scope === 'OWNER' ? ownerId : targetId;

  const save = async () => {
    setError('');
    if (!reason.trim()) return setError('Enter a reason – every change is audited.');
    if (scope !== 'GLOBAL' && !scopeId) return setError(`Select the ${scope.toLowerCase()} this applies to.`);
    if (!inherit && value === undefined) return setError('Fix the value first.');
    setBusy(true);
    try {
      const body = {
        key: def.key, scopeType: scope, scopeId, value: inherit ? undefined : value, inherit, reason: reason.trim(),
        ...(scope === 'GLOBAL' ? { allowOverride } : {}),
        ...(from ? { effectiveFrom: new Date(`${from}T00:00:00`).toISOString() } : {}),
        ...(to ? { effectiveTo: new Date(`${to}T00:00:00`).toISOString() } : {}),
      };
      const res = row
        ? await api.patch<{ requiresApproval: boolean }>(`/admin/config/${row.id}`, body)
        : await api.post<{ requiresApproval: boolean }>('/admin/config', body);
      toast.success(res.requiresApproval ? 'Change submitted – waiting for approval.' : 'Configuration updated.');
      onSaved();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={() => !busy && onClose()} title={row ? 'Edit configuration' : 'Add override'} description={`${def.key} — ${def.description}`} className="max-w-2xl">
      {def.sensitive && <Alert tone="warning" className="mb-4 flex items-start gap-2"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /><span>Sensitive setting: the change takes effect only after approval by an authorised approver.</span></Alert>}
      {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Applies to" htmlFor="scope">
          <Select id="scope" value={scope} disabled={!!row} onChange={(e) => setScope(e.target.value as Scope)}>
            {allowedScopes.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
          </Select>
        </Field>
        {scope === 'OWNER' && <Field label="Owner" htmlFor="ownerId">{isPlatform ? <OwnerSelect value={ownerId} onChange={setOwnerId} /> : <p className="py-3 text-sm text-muted">Your owner account</p>}</Field>}
        {scope === 'ROUTE' && <Field label="Route" htmlFor="route"><Select id="route" value={targetId} disabled={!!row} onChange={(e) => setTargetId(e.target.value)}><option value="">Select route</option>{routes.data?.map((r) => <option key={r.id} value={r.id}>{r.source.name} → {r.destination.name}</option>)}</Select></Field>}
        {scope === 'BUS' && <Field label="Bus" htmlFor="bus"><Select id="bus" value={targetId} disabled={!!row} onChange={(e) => setTargetId(e.target.value)}><option value="">Select bus</option>{buses.data?.map((b) => <option key={b.id} value={b.id}>{b.name} · {b.registrationNumber}</option>)}</Select></Field>}
        {scope === 'TRIP' && <Field label="Trip (upcoming)" htmlFor="trip"><Select id="trip" value={targetId} disabled={!!row} onChange={(e) => setTargetId(e.target.value)}><option value="">Select trip</option>{trips.data?.map((t: any) => <option key={t.id} value={t.id}>{t.route.source}→{t.route.destination} · {fmtDateTime(t.departureTime)}</option>)}</Select></Field>}
      </div>

      {scope !== 'GLOBAL' && (
        <label className="mt-4 flex items-center gap-3 text-sm font-medium">
          <Switch checked={inherit} onChange={setInherit} label="Inherit" /> Inherit from the next level (explicitly do not override)
        </label>
      )}
      {!inherit && <div className="mt-4"><Label>Value{def.unit ? ` (${def.unit})` : ''}</Label><ValueEditor sample={def.seedDefault} value={value} onChange={setValue} /></div>}
      {scope === 'GLOBAL' && (
        <label className="mt-4 flex items-center gap-3 text-sm font-medium">
          <Switch checked={allowOverride} onChange={setAllowOverride} label="Allow overrides" /> Allow lower levels (owner / route / bus / trip) to override this value
        </label>
      )}
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label="Effective from (optional)" htmlFor="from"><Input id="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Effective until (optional)" htmlFor="to"><Input id="to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      <Field className="mt-4" label="Reason for change" htmlFor="reason"><Input id="reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this being changed?" /></Field>
      <div className="mt-5 flex justify-end gap-3"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>{def.sensitive ? 'Submit for approval' : 'Save'}</Button></div>
    </Dialog>
  );
}

function HistoryDialog({ row, onClose }: { row: ConfigRow; onClose: () => void }) {
  const h = useAsync((s) => api.get<HistoryResponse>(`/admin/config/${row.id}/history`, undefined, s), [row.id]);
  return (
    <Dialog open onClose={onClose} title="Version history" description={`${row.key} · ${titleCase(row.scopeType)}`} className="max-w-2xl">
      {h.loading && <Skeleton className="h-40" />}
      {h.error && <ErrorState message={h.error} onRetry={h.reload} />}
      <ol className="space-y-3">
        {h.data?.versions.map((v) => (
          <li key={v.id} className="rounded-xl border border-line p-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold">v{v.version} {v.version === h.data!.configuration.currentVersion && <Badge tone="success">Current</Badge>}</span>
              <Badge tone={v.status === 'APPROVED' ? 'success' : v.status === 'PENDING' ? 'warning' : 'danger'}>{titleCase(v.status)}</Badge>
            </div>
            <p className="mt-1 font-mono text-xs text-slate-700">{v.inherit ? 'inherit' : preview(v.value)}</p>
            <p className="mt-1 text-muted">“{v.reason}” — {v.changedBy ?? 'system'} · {fmtDateTime(v.createdAt)}</p>
            {v.approvedBy && <p className="text-xs text-muted">Decided by {v.approvedBy}{v.decisionNote ? `: ${v.decisionNote}` : ''}</p>}
          </li>
        ))}
      </ol>
    </Dialog>
  );
}

function Approvals({ onChanged }: { onChanged: () => void }) {
  const toast = useToast();
  const list = useAsync((s) => api.get<PendingVersion[]>('/admin/config/approvals', undefined, s), []);
  const [busy, setBusy] = useState<string | null>(null);
  const decide = async (id: string, approve: boolean) => {
    setBusy(id);
    try {
      await api.post(`/admin/config/versions/${id}/${approve ? 'approve' : 'reject'}`, {});
      toast.success(approve ? 'Change approved and applied.' : 'Change rejected.');
      list.reload();
      onChanged();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  if (list.loading && !list.data) return <Skeleton className="h-24" />;
  if (!list.data?.length) return <EmptyState title="Nothing waiting for approval" description="Sensitive configuration changes appear here for a second person to approve." />;
  return (
    <ul className="space-y-3">
      {list.data.map((v) => (
        <li key={v.id} className="rounded-card border border-amber-200 bg-amber-50 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-bold">{v.configuration.key} <span className="font-normal text-muted">· {titleCase(v.configuration.scopeType)}</span></p>
              <p className="mt-1 font-mono text-xs">{v.inherit ? 'inherit' : preview(v.value)}</p>
              <p className="mt-1 text-sm text-slate-700">“{v.reason}” · {fmtDateTime(v.createdAt)}</p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" loading={busy === v.id} onClick={() => decide(v.id, true)}><Check className="h-4 w-4" /> Approve</Button>
              <Button size="sm" variant="outline" disabled={busy === v.id} onClick={() => decide(v.id, false)}><X className="h-4 w-4" /> Reject</Button>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

interface Explained { value: unknown; scope: Scope; scopeId: string | null; configurationId: string; version: number; error?: string }

/** Shows which value actually applies for a given owner / route / bus / trip and which scope supplied it (Trip › Bus › Route › Owner › Global). */
function EffectiveExplorer({ defs }: { defs: Definition[] }) {
  const { isPlatform } = useOwnerScope();
  const owners = useOwners();
  const routes = useAsync((s) => api.get<RouteItem[]>('/admin/routes', undefined, s).catch(() => [] as RouteItem[]), []);
  const buses = useAsync((s) => api.get<Bus[]>('/admin/buses', undefined, s).catch(() => [] as Bus[]), []);
  const [key, setKey] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [routeId, setRouteId] = useState('');
  const [busId, setBusId] = useState('');
  const [tripId, setTripId] = useState('');
  const [result, setResult] = useState<{ ok: true; data: Explained } | { ok: false; message: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const def = defs.find((d) => d.key === key);

  const resolve = async () => {
    if (!key) return;
    setLoading(true);
    try {
      const data = await api.get<Explained>('/admin/config/effective', { key, ownerId: ownerId || undefined, routeId: routeId || undefined, busId: busId || undefined, tripId: tripId || undefined });
      setResult(data.error ? { ok: false, message: 'Unknown setting.' } : { ok: true, data });
    } catch (e) {
      setResult({ ok: false, message: errorMessage(e) });
    } finally {
      setLoading(false);
    }
  };

  const nameOf = (scope: Scope, id: string | null) =>
    scope === 'GLOBAL' ? 'Platform default' : scope === 'OWNER' ? owners.data?.find((o) => o.id === id)?.name : scope === 'ROUTE' ? routes.data?.find((r) => r.id === id) && `${routes.data.find((r) => r.id === id)!.source.name} → ${routes.data.find((r) => r.id === id)!.destination.name}` : scope === 'BUS' ? buses.data?.find((b) => b.id === id)?.name : id?.slice(0, 8);

  return (
    <Card className="p-5">
      <h2 className="text-lg font-bold">Which value applies?</h2>
      <p className="mb-4 text-sm text-muted">Pick a setting and, optionally, a context. The most specific active value wins: Trip › Bus › Route › Owner › Global. A missing value is reported, never guessed.</p>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Setting" htmlFor="x-key" className="lg:col-span-3">
          <Select id="x-key" value={key} onChange={(e) => { setKey(e.target.value); setResult(null); }}><option value="">Select a setting</option>{defs.map((d) => <option key={d.key} value={d.key}>{d.key}</option>)}</Select>
        </Field>
        {isPlatform && <Field label="Owner" htmlFor="x-owner"><OwnerSelect id="x-owner" value={ownerId} onChange={setOwnerId} allowAll /></Field>}
        <Field label="Route" htmlFor="x-route"><Select id="x-route" value={routeId} onChange={(e) => setRouteId(e.target.value)}><option value="">Any</option>{routes.data?.map((r) => <option key={r.id} value={r.id}>{r.source.name} → {r.destination.name}</option>)}</Select></Field>
        <Field label="Bus" htmlFor="x-bus"><Select id="x-bus" value={busId} onChange={(e) => setBusId(e.target.value)}><option value="">Any</option>{buses.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        <Field label="Trip ID (optional)" htmlFor="x-trip"><Input id="x-trip" placeholder="Paste a trip id" value={tripId} onChange={(e) => setTripId(e.target.value.trim())} /></Field>
      </div>
      <div className="mt-4"><Button loading={loading} disabled={!key} onClick={resolve}>Resolve</Button></div>
      {result && (
        <div className="mt-5 rounded-xl border border-line bg-slate-50 p-4">
          {result.ok ? (
            <>
              <p className="font-mono text-sm font-bold text-brand">{key}</p>
              <p className="mt-1 break-words font-mono text-lg font-bold">{preview(result.data.value)}{def?.unit ? ` ${def.unit}` : ''}</p>
              <p className="mt-2 text-sm">Supplied by <Badge tone="brand">{titleCase(result.data.scope)}</Badge> <b>{nameOf(result.data.scope, result.data.scopeId)}</b> · version {result.data.version}</p>
              <p className="mt-1 text-xs text-muted">{result.data.scope === 'GLOBAL' ? 'No override applies for this context, so the platform default is used.' : 'An override applies for this context and takes precedence over the platform default.'}</p>
            </>
          ) : <Alert tone="warning">{result.message}</Alert>}
        </div>
      )}
    </Card>
  );
}

export default function ConfigPage() {
  const canEdit = useCan('config.edit') || useCan('config.owner.edit');
  const canApprove = useCan('config.approve');
  const { isPlatform } = useOwnerScope();
  const defs = useAsync((s) => api.get<Definition[]>('/admin/config/definitions', undefined, s), []);
  const rows = useAsync((s) => api.get<ConfigRow[]>('/admin/config', undefined, s), []);
  const [params, setParams] = useSearchParams();
  const [category, setCategory] = useState('booking');
  const tabParam = params.get('tab');
  const tab: 'settings' | 'effective' | 'approvals' = tabParam === 'approvals' && canApprove ? 'approvals' : tabParam === 'effective' ? 'effective' : 'settings';
  const setTab = (t: typeof tab) => setParams(t === 'settings' ? {} : { tab: t }, { replace: true });
  const owners = useOwners();
  const routeList = useAsync((s) => api.get<RouteItem[]>('/admin/routes', undefined, s).catch(() => [] as RouteItem[]), []);
  const busList = useAsync((s) => api.get<Bus[]>('/admin/buses', undefined, s).catch(() => [] as Bus[]), []);
  const [toggling, setToggling] = useState<ConfigRow | null>(null);
  const [editing, setEditing] = useState<{ def: Definition; row: ConfigRow | null } | null>(null);
  const [history, setHistory] = useState<ConfigRow | null>(null);

  const FLAGS = '__flags';
  const categories = useMemo(() => [...new Set(defs.data?.map((d) => d.category) ?? [])], [defs.data]);
  const hasFlags = (defs.data ?? []).some((d) => typeof d.seedDefault === 'boolean');
  const visible = category === FLAGS ? (defs.data ?? []).filter((d) => typeof d.seedDefault === 'boolean') : defs.data?.filter((d) => d.category === category) ?? [];
  const scopeName = (r: ConfigRow) => {
    if (r.scopeType === 'OWNER') return owners.data?.find((o) => o.id === r.scopeId)?.name;
    if (r.scopeType === 'BUS') return busList.data?.find((b) => b.id === r.scopeId)?.name;
    if (r.scopeType === 'ROUTE') { const x = routeList.data?.find((q) => q.id === r.scopeId); return x && `${x.source.name} → ${x.destination.name}`; }
    return undefined;
  };

  return (
    <>
      <PageHeader title="Configuration" description="Business rules and commercial settings. Precedence: Trip › Bus › Route › Owner › Global. Nothing here needs a code change." />
      <div role="tablist" className="mb-5 inline-flex rounded-xl bg-white p-1 shadow-card ring-1 ring-line">
        {([['settings', 'Settings'], ['effective', 'Effective values'], ...(canApprove ? [['approvals', 'Pending approvals']] : [])] as Array<[typeof tab, string]>).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={cn('rounded-lg px-5 py-2 text-sm font-semibold transition', tab === id ? 'bg-brand text-white shadow' : 'text-slate-600 hover:text-brand')}>{label}</button>
        ))}
      </div>

      {tab === 'approvals' ? <Approvals onChanged={rows.reload} /> : tab === 'effective' ? <EffectiveExplorer defs={defs.data ?? []} /> : (
        <div className="grid gap-6 lg:grid-cols-[230px_1fr]">
          <nav aria-label="Configuration categories" className="flex gap-2 overflow-x-auto lg:flex-col lg:overflow-visible">
            {defs.loading && !defs.data && <Skeleton className="h-60 w-full" />}
            {categories.map((c) => (
              <button key={c} onClick={() => setCategory(c)} className={cn('whitespace-nowrap rounded-xl px-4 py-2.5 text-left text-sm font-semibold transition', category === c ? 'bg-brand text-white shadow' : 'bg-white text-slate-700 ring-1 ring-line hover:ring-brand/40')}>{CATEGORY_LABELS[c] ?? titleCase(c)}</button>
            ))}
            {hasFlags && <button onClick={() => setCategory(FLAGS)} className={cn('whitespace-nowrap rounded-xl px-4 py-2.5 text-left text-sm font-semibold transition', category === FLAGS ? 'bg-brand text-white shadow' : 'bg-white text-slate-700 ring-1 ring-line hover:ring-brand/40')}>Feature flags</button>}
          </nav>

          <div className="space-y-4">
            {(defs.error || rows.error) && <ErrorState message={defs.error ?? rows.error ?? ''} onRetry={() => { defs.reload(); rows.reload(); }} />}
            {visible.map((d) => {
              const keyRows = (rows.data ?? []).filter((r) => r.key === d.key);
              const global = keyRows.find((r) => r.scopeType === 'GLOBAL');
              const overrides = keyRows.filter((r) => r.scopeType !== 'GLOBAL');
              return (
                <Card key={d.key} className="p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-mono text-sm font-bold text-brand">{d.key}</p>
                      <p className="mt-0.5 text-sm text-muted">{d.description}</p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {d.sensitive && <Badge tone="warning"><ShieldAlert className="h-3 w-3" /> Needs approval</Badge>}
                        {d.scopes.length > 1 && <Badge tone="neutral">Overridable at {d.scopes.filter((s) => s !== 'GLOBAL').map((s) => s.toLowerCase()).join(', ')}</Badge>}
                        {global && !global.allowOverride && <Badge tone="danger"><Lock className="h-3 w-3" /> Locked</Badge>}
                      </div>
                    </div>
                    <div className="text-right">
                      {global ? (
                        <>
                          <p className="max-w-[22rem] break-words font-mono text-sm font-semibold">{preview(global.value)}{d.unit ? ` ${d.unit}` : ''}</p>
                          <p className="text-xs text-muted">Global · v{global.currentVersion} · effective from {fmtDate(global.effectiveFrom)}{global.effectiveTo ? ` until ${fmtDate(global.effectiveTo)}` : ''}</p>
                          {global.hasPending && <Badge tone="warning" className="mt-1">Change awaiting approval</Badge>}
                          <div className="mt-2 flex justify-end gap-1">
                            <Button size="sm" variant="ghost" onClick={() => setHistory(global)} aria-label={`History of ${d.key}`}><History className="h-4 w-4" /></Button>
                            {canEdit && isPlatform && <Button size="sm" variant="outline" onClick={() => setEditing({ def: d, row: global })}><Pencil className="h-4 w-4" /> Edit</Button>}
                          </div>
                        </>
                      ) : <Badge tone="danger">Not configured</Badge>}
                    </div>
                  </div>

                  {(overrides.length > 0 || (canEdit && d.scopes.length > 1)) && (
                    <div className="mt-4 border-t border-line pt-3">
                      <div className="mb-2 flex items-center justify-between">
                        <p className="text-xs font-bold uppercase tracking-wide text-muted">Overrides</p>
                        {canEdit && d.scopes.some((s) => s !== 'GLOBAL') && <Button size="sm" variant="outline" onClick={() => setEditing({ def: d, row: null })}><Plus className="h-4 w-4" /> Add override</Button>}
                      </div>
                      {overrides.length === 0 ? <p className="text-sm text-muted">No overrides – the global value applies everywhere.</p> : (
                        <ul className="divide-y divide-line rounded-xl border border-line">
                          {overrides.map((r) => (
                            <li key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
                              <Badge tone="brand">{titleCase(r.scopeType)}</Badge>
                              <span className="text-xs font-semibold">{scopeName(r) ?? `${r.scopeId?.slice(0, 8)}…`}</span>
                              <span className="flex-1 font-mono text-xs">{r.inherit ? 'inherit (use the next level)' : preview(r.value)}<span className="ml-2 font-sans text-muted">from {fmtDate(r.effectiveFrom)}{r.effectiveTo ? ` until ${fmtDate(r.effectiveTo)}` : ''}</span></span>
                              {!r.isActive && <Badge tone="neutral">Inactive</Badge>}
                              {r.hasPending && <Badge tone="warning">Awaiting approval</Badge>}
                              <Button size="sm" variant="ghost" onClick={() => setHistory(r)} aria-label="History"><History className="h-4 w-4" /></Button>
                              {canEdit && <Button size="sm" variant="ghost" onClick={() => setEditing({ def: d, row: r })} aria-label="Edit override"><Pencil className="h-4 w-4" /></Button>}
                              {canEdit && <Switch checked={r.isActive} onChange={() => setToggling(r)} label="Active" />}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        </div>
      )}

      {editing && <EditDialog def={editing.def} row={editing.row} onClose={() => setEditing(null)} onSaved={() => { rows.reload(); }} />}
      {history && <HistoryDialog row={history} onClose={() => setHistory(null)} />}
      {toggling && (
        <ReasonDialog
          open
          title={toggling.isActive ? 'Deactivate this override?' : 'Activate this override?'}
          message={toggling.isActive ? 'The next level (or the platform default) applies again until it is re-activated.' : undefined}
          confirmLabel={toggling.isActive ? 'Deactivate' : 'Activate'}
          danger={toggling.isActive}
          success="Override updated."
          onConfirm={async (reason) => { await api.post(`/admin/config/${toggling.id}/active`, { isActive: !toggling.isActive, reason }); rows.reload(); }}
          onClose={() => setToggling(null)}
        />
      )}
    </>
  );
}
