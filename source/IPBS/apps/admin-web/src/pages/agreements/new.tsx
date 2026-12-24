import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/admin-ui';
import { OwnerSelect } from '@/components/owner-select';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Alert, Card, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useOwnerScope } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { api } from '@/lib/api';
import { agreementsApi, type AgreementScopeType } from '@/lib/clients/agreements';
import { fmtDateTime, titleCase } from '@/lib/format';
import type { Bus, RouteItem, TripSummary } from '@/types/api';
import { AgreementTermsForm, termsFromVersion, toTermsInput, type TermsFormValues } from './agreement-form';

export default function NewAgreementPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { ownerId: ownBound, isPlatform } = useOwnerScope();
  const { run, busy } = useSubmit();
  const meta = useAsync((s) => agreementsApi.meta(s), []);

  const [ownerId, setOwnerId] = useState(params.get('ownerId') ?? ownBound ?? '');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [scopeType, setScopeType] = useState<AgreementScopeType>('OWNER');
  const [target, setTarget] = useState('');
  const [error, setError] = useState('');

  const routes = useAsync((s) => api.get<RouteItem[]>('/admin/routes', undefined, s).catch(() => [] as RouteItem[]), []);
  const buses = useAsync((s) => (ownerId ? api.get<Bus[]>('/admin/buses', { ownerId }, s).catch(() => [] as Bus[]) : Promise.resolve([] as Bus[])), [ownerId]);
  const trips = useAsync(async (s) => {
    if (!ownerId || scopeType !== 'TRIP') return [] as TripSummary[];
    const mine = new Set((await api.get<Bus[]>('/admin/buses', { ownerId }, s)).map((b) => b.id));
    return (await api.page<TripSummary>('/admin/trips', { pageSize: 100, upcomingOnly: true }, s)).items.filter((t) => mine.has(t.bus.id));
  }, [ownerId, scopeType]);

  const submit = async (v: TermsFormValues) => {
    setError('');
    if (!ownerId) return setError('Choose the owner this agreement is for.');
    if (name.trim().length < 3) return setError('Give the agreement a name (at least 3 characters).');
    if (scopeType !== 'OWNER' && !target) return setError(`Choose the ${scopeType.toLowerCase()} this agreement covers.`);
    const r = await run(
      () => agreementsApi.create({ ownerId, name: name.trim(), description: description.trim() || undefined, scopeType, ...(scopeType === 'ROUTE' ? { routeId: target } : scopeType === 'BUS' ? { busId: target } : scopeType === 'TRIP' ? { tripId: target } : {}), ...toTermsInput(v) }),
      { success: 'Draft agreement created. Submit it for approval when it is ready.' },
    );
    if (r.ok) navigate(`/agreements/${r.data.id}`);
  };

  return (
    <>
      <PageHeader title="New commercial agreement" description="Created as a draft (version 1). It earns nothing until a different Super Admin approves it." />
      {meta.error && <ErrorState message={meta.error} onRetry={meta.reload} />}
      {!meta.data && !meta.error && <Skeleton className="h-96 rounded-card" />}
      {meta.data && (
        <div className="space-y-6">
          <Card className="p-5">
            <h3 className="mb-4 text-lg font-bold">Who and what it covers</h3>
            {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
            <div className="grid gap-4 sm:grid-cols-2">
              {isPlatform && <Field label="Owner" htmlFor="ownerId"><OwnerSelect value={ownerId} onChange={(v) => { setOwnerId(v); setTarget(''); }} /></Field>}
              <Field label="Agreement name" htmlFor="name"><Input id="name" maxLength={160} value={name} onChange={(e) => setName(e.target.value)} /></Field>
              <Field label="Scope" htmlFor="scopeType" hint={meta.data.resolutionRule}>
                <Select id="scopeType" value={scopeType} onChange={(e) => { setScopeType(e.target.value as AgreementScopeType); setTarget(''); }}>
                  {meta.data.scopes.map((s) => <option key={s.scope} value={s.scope}>{titleCase(s.scope)}{s.scope === 'OWNER' ? ' (all operations)' : ''}</option>)}
                </Select>
              </Field>
              {scopeType === 'ROUTE' && <Field label="Route" htmlFor="target"><Select id="target" value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Select route</option>{routes.data?.map((r) => <option key={r.id} value={r.id}>{r.source.name} → {r.destination.name}</option>)}</Select></Field>}
              {scopeType === 'BUS' && <Field label="Bus" htmlFor="target"><Select id="target" value={target} onChange={(e) => setTarget(e.target.value)}><option value="">{ownerId ? 'Select bus' : 'Choose an owner first'}</option>{buses.data?.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.registrationNumber})</option>)}</Select></Field>}
              {scopeType === 'TRIP' && <Field label="Upcoming trip" htmlFor="target"><Select id="target" value={target} onChange={(e) => setTarget(e.target.value)}><option value="">{ownerId ? 'Select trip' : 'Choose an owner first'}</option>{trips.data?.map((t) => <option key={t.id} value={t.id}>{t.route.source} → {t.route.destination} · {fmtDateTime(t.departureTime)} · {t.bus.name}</option>)}</Select></Field>}
              <Field className="sm:col-span-2" label="Description (optional)" htmlFor="description"><Textarea id="description" className="min-h-20" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
            </div>
          </Card>
          <AgreementTermsForm meta={meta.data} defaultValues={termsFromVersion(null)} submitLabel="Create draft agreement" busy={busy} onSubmit={submit} onCancel={() => navigate(-1)} showReasonHint="Recorded in the audit trail with your name." />
        </div>
      )}
    </>
  );
}
