import { Check, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog, PageHeader, Switch } from '@/components/admin-ui';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Alert, Badge, Card, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useSubmit } from '@/hooks/use-submit';
import { useAsync } from '@/hooks/use-async';
import { api, errorMessage } from '@/lib/api';
import { fmtDuration } from '@/lib/format';
import type { City, RouteItem, RoutePoint } from '@/types/api';

type Kind = 'boarding' | 'dropping';

function RouteDialog({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const cities = useAsync((s) => api.get<City[]>('/admin/cities', undefined, s), []);
  const [src, setSrc] = useState('');
  const [dst, setDst] = useState('');
  const [km, setKm] = useState('');
  const [hrs, setHrs] = useState('');
  const [mins, setMins] = useState('0');
  const [newCity, setNewCity] = useState({ name: '', state: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const addCity = async () => {
    if (!newCity.name.trim() || !newCity.state.trim()) return setError('Enter both city name and state.');
    try {
      await api.post('/admin/cities', newCity);
      toast.success(`${newCity.name} added.`);
      setNewCity({ name: '', state: '' });
      setError('');
      cities.reload();
    } catch (e) { setError(errorMessage(e)); }
  };

  const save = async () => {
    setError('');
    const duration = Number(hrs) * 60 + Number(mins);
    if (!src || !dst) return setError('Select source and destination cities.');
    if (src === dst) return setError('Source and destination must differ.');
    if (!(Number(km) >= 1)) return setError('Enter the distance in km.');
    if (!(duration >= 1)) return setError('Enter the journey duration.');
    setBusy(true);
    try {
      await api.post('/admin/routes', { sourceCityId: src, destinationCityId: dst, distanceKm: Number(km), durationMinutes: duration });
      toast.success('Route created. Add boarding and dropping points next.');
      setSrc(''); setDst(''); setKm(''); setHrs(''); setMins('0');
      onSaved();
      onClose();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onClose={onClose} title="Create route" className="max-w-xl">
      {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Source city" htmlFor="src"><Select id="src" value={src} onChange={(e) => setSrc(e.target.value)}><option value="">Select</option>{cities.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Destination city" htmlFor="dst"><Select id="dst" value={dst} onChange={(e) => setDst(e.target.value)}><option value="">Select</option>{cities.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Distance (km)" htmlFor="km"><Input id="km" inputMode="numeric" value={km} onChange={(e) => setKm(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-2"><Field label="Hours" htmlFor="hrs"><Input id="hrs" inputMode="numeric" value={hrs} onChange={(e) => setHrs(e.target.value)} /></Field><Field label="Minutes" htmlFor="mins"><Input id="mins" inputMode="numeric" value={mins} onChange={(e) => setMins(e.target.value)} /></Field></div>
      </div>
      <div className="mt-5 rounded-xl bg-slate-50 p-4">
        <p className="mb-2 text-sm font-semibold">Need another city?</p>
        <div className="flex flex-wrap gap-2"><Input aria-label="City name" placeholder="City" className="flex-1" value={newCity.name} onChange={(e) => setNewCity({ ...newCity, name: e.target.value })} /><Input aria-label="State" placeholder="State" className="flex-1" value={newCity.state} onChange={(e) => setNewCity({ ...newCity, state: e.target.value })} /><Button type="button" variant="outline" onClick={addCity}>Add city</Button></div>
      </div>
      <div className="mt-5 flex justify-end gap-3"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Create route</Button></div>
    </Dialog>
  );
}

function PointDialog({ state, onClose, onSaved }: { state: { routeId: string; kind: Kind; point?: RoutePoint } | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ name: '', address: '', landmark: '', offset: '0' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [lastKey, setLastKey] = useState('');
  const key = state ? `${state.routeId}:${state.kind}:${state.point?.id ?? 'new'}` : '';
  if (state && key !== lastKey) {
    setLastKey(key);
    setF(state.point ? { name: state.point.name, address: state.point.address, landmark: state.point.landmark ?? '', offset: String(state.point.offsetMinutes) } : { name: '', address: '', landmark: '', offset: '0' });
    setError('');
  }
  const save = async () => {
    if (!state) return;
    if (!f.name.trim() || !f.address.trim()) return setError('Name and address are required.');
    if (!/^\d+$/.test(f.offset) || Number(f.offset) > 1440) return setError('Offset must be whole minutes between 0 and 1440.');
    setBusy(true);
    try {
      const body = { name: f.name.trim(), address: f.address.trim(), landmark: f.landmark.trim() || undefined, offsetMinutes: Number(f.offset) };
      if (state.point) await api.patch(`/admin/${state.kind}-points/${state.point.id}`, body);
      else await api.post(`/admin/routes/${state.routeId}/${state.kind}-points`, body);
      toast.success(state.point ? 'Point updated.' : 'Point added.');
      onSaved();
      onClose();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  const boarding = state?.kind === 'boarding';
  return (
    <Dialog open={!!state} onClose={onClose} title={`${state?.point ? 'Edit' : 'Add'} ${boarding ? 'boarding' : 'dropping'} point`}>
      {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
      <div className="space-y-4">
        <Field label="Name" htmlFor="pn"><Input id="pn" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Address" htmlFor="pa"><Input id="pa" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
        <Field label="Landmark (optional)" htmlFor="pl"><Input id="pl" value={f.landmark} onChange={(e) => setF({ ...f, landmark: e.target.value })} /></Field>
        <Field label={boarding ? 'Minutes after departure' : 'Minutes before arrival'} htmlFor="po" hint={boarding ? 'When the bus reaches this stop, counted from trip departure (0 = first stop).' : 'How long before the final arrival the bus reaches this stop (0 = final stop).'}><Input id="po" inputMode="numeric" value={f.offset} onChange={(e) => setF({ ...f, offset: e.target.value })} /></Field>
      </div>
      <div className="mt-5 flex justify-end gap-3"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save point</Button></div>
    </Dialog>
  );
}

function Points({ route, kind, onEdit, onAdd, onDelete, onToggle }: { route: RouteItem; kind: Kind; onEdit: (p: RoutePoint) => void; onAdd: () => void; onDelete: (p: RoutePoint) => void; onToggle: (p: RoutePoint, v: boolean) => void }) {
  const pts = kind === 'boarding' ? route.boardingPoints : route.droppingPoints;
  return (
    <div>
      <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-bold uppercase tracking-wide text-muted">{kind === 'boarding' ? 'Boarding points' : 'Dropping points'}</h3><Button size="sm" variant="outline" onClick={onAdd}><Plus className="h-4 w-4" /> Add</Button></div>
      {pts.length === 0 ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">No {kind} points yet – customers can't book without one.</p> : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {pts.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
              <div className="min-w-0 flex-1"><p className="font-semibold">{p.name} {!p.isActive && <Badge tone="neutral">Inactive</Badge>}</p><p className="truncate text-xs text-muted">{p.address} · {kind === 'boarding' ? `+${p.offsetMinutes} min` : p.offsetMinutes === 0 ? 'Final stop' : `${p.offsetMinutes} min before arrival`}</p></div>
              <Switch checked={p.isActive} onChange={(v) => onToggle(p, v)} label={`Toggle ${p.name}`} />
              <Button size="sm" variant="ghost" onClick={() => onEdit(p)} aria-label={`Edit ${p.name}`}><Pencil className="h-4 w-4" /></Button>
              <Button size="sm" variant="ghost" className="text-danger hover:bg-red-50" onClick={() => onDelete(p)} aria-label={`Delete ${p.name}`}><Trash2 className="h-4 w-4" /></Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function RoutesPage() {
  const list = useAsync((s) => api.get<RouteItem[]>('/admin/routes', undefined, s), []);
  const [creating, setCreating] = useState(false);
  const [point, setPoint] = useState<{ routeId: string; kind: Kind; point?: RoutePoint } | null>(null);
  const [del, setDel] = useState<{ kind: Kind; point: RoutePoint } | null>(null);
  const [edit, setEdit] = useState<{ id: string; km: string; mins: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const returns = useSubmit();

  /** A route is one direction. The opposite direction is its own route (own boarding / dropping points), so it is created explicitly. */
  const hasReturn = (r: RouteItem) => !!list.data?.some((x) => x.source.id === r.destination.id && x.destination.id === r.source.id);
  const createReturn = async (r: RouteItem) => {
    const res = await returns.run(() => api.post('/admin/routes', { sourceCityId: r.destination.id, destinationCityId: r.source.id, distanceKm: r.distanceKm, durationMinutes: r.durationMinutes }), { success: `${r.destination.name} → ${r.source.name} created. Add its boarding and dropping points.` });
    if (res.ok) list.reload();
  };

  const patchRoute = async (id: string, body: object, msg: string) => {
    try { await api.patch(`/admin/routes/${id}`, body); toast.success(msg); list.reload(); return true; } catch (e) { toast.error(errorMessage(e)); return false; }
  };
  const togglePoint = async (kind: Kind, p: RoutePoint, isActive: boolean) => {
    try { await api.patch(`/admin/${kind}-points/${p.id}`, { isActive }); list.reload(); } catch (e) { toast.error(errorMessage(e)); }
  };
  const removePoint = async () => {
    if (!del) return;
    setBusy(true);
    try { await api.delete(`/admin/${del.kind}-points/${del.point.id}`); toast.success('Point removed.'); setDel(null); list.reload(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Routes" description="Each route is one direction between two cities (for example Indore → Pune and Pune → Indore), with its own boarding and dropping points. Any pair of cities can be added." actions={<Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Create route</Button>} />
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-72 rounded-card" />}
      {list.data && (list.data.length === 0 ? <EmptyState title="No routes yet" action={<Button onClick={() => setCreating(true)}>Create route</Button>} /> : (
        <div className="space-y-6">
          {list.data.map((r) => (
            <Card key={r.id} className="p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-extrabold">{r.source.name} → {r.destination.name}</h2>
                  {edit?.id === r.id ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Input aria-label="Distance km" className="w-24" inputMode="numeric" value={edit.km} onChange={(e) => setEdit({ ...edit, km: e.target.value })} /> km
                      <Input aria-label="Duration minutes" className="w-24" inputMode="numeric" value={edit.mins} onChange={(e) => setEdit({ ...edit, mins: e.target.value })} /> min
                      <Button size="sm" onClick={async () => { if (await patchRoute(r.id, { distanceKm: Number(edit.km), durationMinutes: Number(edit.mins) }, 'Route updated.')) setEdit(null); }}><Check className="h-4 w-4" /> Save</Button>
                      <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button>
                    </div>
                  ) : (
                    <p className="mt-1 text-sm text-muted">{r.distanceKm} km · {fmtDuration(r.durationMinutes)} <button className="ml-2 font-semibold text-brand hover:underline" onClick={() => setEdit({ id: r.id, km: String(r.distanceKm), mins: String(r.durationMinutes) })}>Edit</button></p>
                  )}
                </div>
                <label className="flex items-center gap-2 text-sm font-semibold"><Switch checked={r.isActive} onChange={(v) => patchRoute(r.id, { isActive: v }, v ? 'Route activated.' : 'Route deactivated.')} label="Route active" /> {r.isActive ? 'Active' : 'Inactive'}</label>
              </div>
              {hasReturn(r) ? (
                <p className="mt-3 text-sm font-semibold text-success">✓ Return route {r.destination.name} → {r.source.name} exists</p>
              ) : (
                <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
                  <span>No return route {r.destination.name} → {r.source.name} yet.</span>
                  <Button size="sm" variant="outline" loading={returns.busy} onClick={() => createReturn(r)}><Plus className="h-4 w-4" /> Create return route</Button>
                </div>
              )}
              <div className="mt-5 grid gap-6 lg:grid-cols-2">
                {(['boarding', 'dropping'] as const).map((kind) => (
                  <Points key={kind} route={r} kind={kind} onAdd={() => setPoint({ routeId: r.id, kind })} onEdit={(p) => setPoint({ routeId: r.id, kind, point: p })} onDelete={(p) => setDel({ kind, point: p })} onToggle={(p, v) => togglePoint(kind, p, v)} />
                ))}
              </div>
            </Card>
          ))}
        </div>
      ))}
      <RouteDialog open={creating} onClose={() => setCreating(false)} onSaved={list.reload} />
      <PointDialog state={point} onClose={() => setPoint(null)} onSaved={list.reload} />
      <ConfirmDialog open={!!del} danger busy={busy} title="Remove point?" confirmLabel="Remove" onClose={() => setDel(null)} onConfirm={removePoint} message={<>Points used by past bookings are deactivated instead of deleted. Remove <b>{del?.point.name}</b>?</>} />
    </>
  );
}
