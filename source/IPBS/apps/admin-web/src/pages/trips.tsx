import { zodResolver } from '@hookform/resolvers/zod';
import { Armchair, Copy, FileText, Pencil, Plus, Send, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Link, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { PageHeader, Pagination, ProgressBar, Switch, Table, td, th } from '@/components/admin-ui';
import { Tabs } from '@/components/tabs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Label, Select } from '@/components/ui/input';
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { useCan } from '@/hooks/use-can';
import { tripChangeApi } from '@/lib/clients/ops';
import { ChangeRequestDialog, ChangeRequestsPanel } from './trips-changes';
import { DuplicateDialog, SchedulesPanel } from './trips-schedules';
import { ReasonDialog } from '@/components/reason-dialog';
import { scheduleApi } from '@/lib/clients/schedules';
import { api, errorMessage } from '@/lib/api';
import { addMinutesIst, buildIst, fmtDate, fmtDuration, fmtTime, istParts, money as formatMoney, runtime, todayIst } from '@/lib/format';
import type { Bus, RouteItem, Staff, TripSummary } from '@/types/api';

const money = z.string().refine((v) => v !== '' && !Number.isNaN(Number(v)) && Number(v) >= 0, 'Enter a valid amount');
const schema = z.object({
  busId: z.string().min(1, 'Select a bus'),
  routeId: z.string().min(1, 'Select a route'),
  date: z.string().min(1, 'Select the journey date'),
  departTime: z.string().min(1, 'Select departure time'),
  arriveDate: z.string().min(1, 'Select arrival date'),
  arriveTime: z.string().min(1, 'Select arrival time'),
  seaterFare: money,
  sleeperSingleFare: money,
  sleeperDoubleFare: money,
  driverId: z.string(),
  conductorId: z.string(),
});
type Form = z.infer<typeof schema>;

const empty: Form = { busId: '', routeId: '', date: '', departTime: '21:00', arriveDate: '', arriveTime: '07:00', seaterFare: '0', sleeperSingleFare: '0', sleeperDoubleFare: '0', driverId: '', conductorId: '' };

function TripDialog({ trip, onClose, onSaved }: { trip: TripSummary | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const buses = useAsync((s) => api.get<Bus[]>('/admin/buses', undefined, s), []);
  const routes = useAsync((s) => api.get<RouteItem[]>('/admin/routes', undefined, s), []);
  const drivers = useAsync((s) => api.get<Staff[]>('/admin/drivers', undefined, s), []);
  const conductors = useAsync((s) => api.get<Staff[]>('/admin/conductors', undefined, s), []);
  const editing = trip && trip !== 'new' ? trip : null;
  const [serverError, setServerError] = useState('');

  const defaults = useMemo<Form>(() => {
    if (!editing) return { ...empty, date: todayIst(), arriveDate: todayIst() };
    const d = istParts(editing.departureTime);
    const a = istParts(editing.arrivalTime);
    return {
      busId: editing.bus.id, routeId: editing.route.id, date: d.date, departTime: d.time, arriveDate: a.date, arriveTime: a.time,
      seaterFare: String(editing.fares.seater), sleeperSingleFare: String(editing.fares.sleeperSingle), sleeperDoubleFare: String(editing.fares.sleeperDouble),
      driverId: editing.driver?.id ?? '', conductorId: editing.conductor?.id ?? '',
    };
  }, [editing]);

  const { register, control, handleSubmit, reset, watch, setValue, formState: { errors, isSubmitting } } = useForm<Form>({ resolver: zodResolver(schema), defaultValues: defaults });
  useEffect(() => { reset(defaults); setServerError(''); }, [defaults, reset, trip]);

  const busId = watch('busId');
  const routeId = watch('routeId');
  const bus = buses.data?.find((b) => b.id === busId);
  const route = routes.data?.find((r) => r.id === routeId);
  const showSeater = !bus || bus.busType !== 'SLEEPER';
  const showSleeper = !bus || bus.busType !== 'SEATER';

  const autoArrival = () => {
    if (!route) return toast.info('Select a route first.');
    const a = addMinutesIst(watch('date'), watch('departTime'), route.durationMinutes);
    setValue('arriveDate', a.date, { shouldValidate: true });
    setValue('arriveTime', a.time, { shouldValidate: true });
  };

  const submit = handleSubmit(async (v) => {
    setServerError('');
    const departureTime = buildIst(v.date, v.departTime);
    const arrivalTime = buildIst(v.arriveDate, v.arriveTime);
    if (new Date(arrivalTime) <= new Date(departureTime)) return setServerError('Arrival must be after departure.');
    const fares = {
      seaterFare: showSeater ? Number(v.seaterFare) : 0,
      sleeperSingleFare: showSleeper ? Number(v.sleeperSingleFare) : 0,
      sleeperDoubleFare: showSleeper ? Number(v.sleeperDoubleFare) : 0,
    };
    try {
      if (editing) {
        const body: Record<string, unknown> = { ...fares, driverId: v.driverId || null, conductorId: v.conductorId || null };
        if (departureTime !== editing.departureTime && new Date(departureTime).getTime() !== new Date(editing.departureTime).getTime()) body.departureTime = departureTime;
        if (new Date(arrivalTime).getTime() !== new Date(editing.arrivalTime).getTime()) body.arrivalTime = arrivalTime;
        await api.patch(`/admin/trips/${editing.id}`, body);
        toast.success('Trip updated.');
      } else {
        await api.post('/admin/trips', { busId: v.busId, routeId: v.routeId, departureTime, arrivalTime, ...fares, driverId: v.driverId || undefined, conductorId: v.conductorId || undefined });
        toast.success('Trip created with its seat inventory.');
      }
      onSaved();
      onClose();
    } catch (e) {
      setServerError(errorMessage(e));
    }
  });

  return (
    <Dialog open={!!trip} onClose={onClose} title={editing ? 'Edit trip' : 'Create trip'} description="All times are in IST. Seat inventory is generated from the bus's seat layout." className="max-w-2xl">
      {serverError && <Alert tone="danger" className="mb-4">{serverError}</Alert>}
      <form onSubmit={submit} noValidate className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Bus" htmlFor="busId" error={errors.busId?.message}>
            <Select id="busId" disabled={!!editing} invalid={!!errors.busId} {...register('busId')}>
              <option value="">Select bus</option>
              {buses.data?.filter((b) => b.operational || b.id === busId).map((b) => <option key={b.id} value={b.id}>{b.name} · {b.registrationNumber}</option>)}
            </Select>
            {buses.data && !editing && !buses.data.some((b) => b.operational) && <p className="mt-1 text-xs text-danger">No approved, active bus yet. Register a bus and wait for platform approval.</p>}
          </Field>
          <Field label="Route" htmlFor="routeId" error={errors.routeId?.message}>
            <Select id="routeId" disabled={!!editing} invalid={!!errors.routeId} {...register('routeId')}>
              <option value="">Select route</option>
              {routes.data?.filter((r) => r.isActive || r.id === routeId).map((r) => <option key={r.id} value={r.id}>{r.source.name} → {r.destination.name}</option>)}
            </Select>
          </Field>
          <Field label="Journey date" htmlFor="date" error={errors.date?.message}><Input id="date" type="date" min={editing ? undefined : todayIst()} invalid={!!errors.date} {...register('date')} /></Field>
          <Field label="Departure time" htmlFor="departTime" error={errors.departTime?.message}><Input id="departTime" type="time" invalid={!!errors.departTime} {...register('departTime')} /></Field>
          <Field label="Arrival date" htmlFor="arriveDate" error={errors.arriveDate?.message}><Input id="arriveDate" type="date" invalid={!!errors.arriveDate} {...register('arriveDate')} /></Field>
          <Field label="Arrival time" htmlFor="arriveTime" error={errors.arriveTime?.message}><Input id="arriveTime" type="time" invalid={!!errors.arriveTime} {...register('arriveTime')} /></Field>
        </div>
        <div className="flex items-center justify-between rounded-xl bg-brand-50 px-4 py-2.5 text-sm">
          <span className="text-slate-700">{route ? `Route duration ${fmtDuration(route.durationMinutes)}` : 'Pick a route to use its duration'}</span>
          <Button type="button" size="sm" variant="outline" onClick={autoArrival}>Fill arrival from route</Button>
        </div>
        <div>
          <Label>{`Ticket pricing (${runtime.currency} per seat)`}</Label>
          <div className="grid gap-4 sm:grid-cols-3">
            {showSeater && <Field label="Seater" htmlFor="seaterFare" error={errors.seaterFare?.message}><Input id="seaterFare" inputMode="decimal" invalid={!!errors.seaterFare} {...register('seaterFare')} /></Field>}
            {showSleeper && <Field label="Single sleeper" htmlFor="sleeperSingleFare" error={errors.sleeperSingleFare?.message}><Input id="sleeperSingleFare" inputMode="decimal" invalid={!!errors.sleeperSingleFare} {...register('sleeperSingleFare')} /></Field>}
            {showSleeper && <Field label="Double sleeper" htmlFor="sleeperDoubleFare" error={errors.sleeperDoubleFare?.message}><Input id="sleeperDoubleFare" inputMode="decimal" invalid={!!errors.sleeperDoubleFare} {...register('sleeperDoubleFare')} /></Field>}
          </div>
          {editing && <p className="mt-1 text-xs text-muted">Fare changes apply to unsold seats only; existing bookings keep their price.</p>}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Driver" htmlFor="driverId"><Controller control={control} name="driverId" render={({ field }) => <Select id="driverId" {...field}><option value="">Unassigned</option>{drivers.data?.filter((d) => d.isActive || d.id === field.value).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>} /></Field>
          <Field label="Conductor" htmlFor="conductorId"><Controller control={control} name="conductorId" render={({ field }) => <Select id="conductorId" {...field}><option value="">Unassigned</option>{conductors.data?.filter((d) => d.isActive || d.id === field.value).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>} /></Field>
        </div>
        <div className="flex justify-end gap-3 pt-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={isSubmitting}>{editing ? 'Save changes' : 'Create trip'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

export default function TripsPage() {
  const [page, setPage] = useState(1);
  const [date, setDate] = useState('');
  const [routeId, setRouteId] = useState('');
  const [busId, setBusId] = useState('');
  const [upcoming, setUpcoming] = useState(true);
  const [dialog, setDialog] = useState<TripSummary | 'new' | null>(null);
  const [changing, setChanging] = useState<TripSummary | null>(null);
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'requests' ? 'requests' : params.get('tab') === 'schedules' ? 'schedules' : 'trips';
  const [duplicating, setDuplicating] = useState<TripSummary | null>(null);
  const [cancellingTrip, setCancellingTrip] = useState<TripSummary | null>(null);
  const canCancelNow = useCan('trips.approve');
  const canManage = useCan('trips.manage');
  const pending = useAsync((s) => tripChangeApi.list({ status: 'PENDING' }, s).then((p) => p.meta.total), []);
  const [toggling, setToggling] = useState<string | null>(null);
  const toast = useToast();

  const routes = useAsync((s) => api.get<RouteItem[]>('/admin/routes', undefined, s), []);
  const buses = useAsync((s) => api.get<Bus[]>('/admin/buses', undefined, s), []);
  const list = useAsync((s) => api.page<TripSummary>('/admin/trips', { page, pageSize: 15, date: date || undefined, routeId: routeId || undefined, busId: busId || undefined, upcomingOnly: upcoming }, s), [page, date, routeId, busId, upcoming]);

  const toggle = async (t: TripSummary, isActive: boolean) => {
    setToggling(t.id);
    try {
      await api.patch(`/admin/trips/${t.id}`, { isActive });
      toast.success(isActive ? 'Trip activated.' : 'Trip deactivated.');
      list.reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setToggling(null);
    }
  };

  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1); };

  return (
    <>
      <PageHeader title="Trips" description="Schedule departures, set pricing and assign crew." actions={<Button onClick={() => setDialog('new')}><Plus className="h-4 w-4" /> Create trip</Button>} />
      <Tabs label="Trip sections" value={tab} onChange={(t) => setParams(t === 'trips' ? {} : { tab: t }, { replace: true })} items={[{ id: 'trips', label: 'Trips' }, { id: 'schedules', label: 'Schedules' }, { id: 'requests', label: 'Change requests', count: pending.data ?? undefined }]} />
      {tab === 'requests' ? <ChangeRequestsPanel onChanged={() => { pending.reload(); list.reload(); }} /> : tab === 'schedules' ? <SchedulesPanel /> : <>

      <div className="mb-5 grid gap-3 rounded-card border border-line/70 bg-white p-4 shadow-card sm:grid-cols-2 lg:grid-cols-5">
        <div><Label htmlFor="t-date">Date</Label><input id="t-date" type="date" value={date} onChange={(e) => reset(setDate)(e.target.value)} className="h-11 w-full rounded-xl border border-line bg-white px-3 text-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" /></div>
        <div><Label htmlFor="t-route">Route</Label><Select id="t-route" value={routeId} onChange={(e) => reset(setRouteId)(e.target.value)}><option value="">All routes</option>{routes.data?.map((r) => <option key={r.id} value={r.id}>{r.source.name} → {r.destination.name}</option>)}</Select></div>
        <div><Label htmlFor="t-bus">Bus</Label><Select id="t-bus" value={busId} onChange={(e) => reset(setBusId)(e.target.value)}><option value="">All buses</option>{buses.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></div>
        <div className="flex items-end gap-3 pb-2"><Switch checked={upcoming} onChange={reset(setUpcoming)} label="Upcoming only" /><span className="text-sm font-medium">Upcoming only</span></div>
        <div className="flex items-end">{(date || routeId || busId) && <Button variant="ghost" onClick={() => { setDate(''); setRouteId(''); setBusId(''); setPage(1); }}>Clear filters</Button>}</div>
      </div>

      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-96 rounded-card" />}
      {list.data && (list.data.items.length === 0 ? (
        <EmptyState title="No trips found" description="Create a trip or change the filters." action={<Button onClick={() => setDialog('new')}>Create trip</Button>} />
      ) : (
        <div className={list.loading ? 'opacity-60 transition-opacity' : ''}>
          <Table minWidth={1000}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Departure', 'Route', 'Bus', 'Fares', 'Occupancy', 'Crew', 'Active', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((t) => (
                <tr key={t.id} className="hover:bg-slate-50/70">
                  <td className={td}><p className="font-semibold">{fmtDate(t.departureTime)}</p><p className="text-xs text-muted">{fmtTime(t.departureTime)} → {fmtTime(t.arrivalTime)}</p></td>
                  <td className={td}>{t.route.source} → {t.route.destination}</td>
                  <td className={td}><p>{t.bus.name}</p><Badge tone="neutral">{t.bus.isAc ? 'AC' : 'Non-AC'} {t.bus.busType.toLowerCase()}</Badge></td>
                  <td className={`${td} text-xs`}>{t.fares.seater > 0 && <p>Seater {formatMoney(t.fares.seater)}</p>}{t.fares.sleeperSingle > 0 && <p>Single {formatMoney(t.fares.sleeperSingle)}</p>}{t.fares.sleeperDouble > 0 && <p>Double {formatMoney(t.fares.sleeperDouble)}</p>}</td>
                  <td className={`${td} min-w-36`}><div className="flex items-center gap-2"><ProgressBar value={(t.bookedSeats / Math.max(1, t.totalSeats)) * 100} className="flex-1" /><span className="text-xs font-semibold text-muted">{t.bookedSeats}/{t.totalSeats}</span></div></td>
                  <td className={`${td} text-xs`}>{t.driver?.name ?? <span className="text-muted">No driver</span>}<br />{t.conductor?.name ?? <span className="text-muted">No conductor</span>}</td>
                  <td className={td}><Switch checked={t.isActive} disabled={toggling === t.id} onChange={(v) => toggle(t, v)} label={`${t.isActive ? 'Deactivate' : 'Activate'} trip`} /></td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    <Button asChild size="sm" variant="outline"><Link to={`/trips/${t.id}/seats`}><Armchair className="h-4 w-4" /> Seats</Link></Button>{' '}
                    <Button asChild size="sm" variant="ghost"><Link to={`/trips/${t.id}/manifest`} aria-label="Passenger manifest" title="Passenger manifest"><FileText className="h-4 w-4" /></Link></Button>
                    {canManage && t.isActive && new Date(t.departureTime) > new Date() && <Button size="sm" variant="ghost" onClick={() => setChanging(t)} aria-label="Request cancellation or reschedule" title="Request cancellation or reschedule"><Send className="h-4 w-4" /></Button>}
                    {canManage && <Button size="sm" variant="ghost" onClick={() => setDuplicating(t)} aria-label="Duplicate trip to other dates" title="Duplicate to other dates"><Copy className="h-4 w-4" /></Button>}
                    {canCancelNow && t.isActive && new Date(t.departureTime) > new Date() && <Button size="sm" variant="ghost" onClick={() => setCancellingTrip(t)} aria-label="Cancel trip and refund bookings" title="Cancel trip and refund every booking"><XCircle className="h-4 w-4 text-danger" /></Button>}
                    <Button size="sm" variant="ghost" onClick={() => setDialog(t)} aria-label="Edit trip"><Pencil className="h-4 w-4" /></Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </div>
      ))}

      </>}
      <TripDialog trip={dialog} onClose={() => setDialog(null)} onSaved={list.reload} />
      {duplicating && <DuplicateDialog trip={duplicating} onClose={() => setDuplicating(null)} onSaved={list.reload} />}
      <ReasonDialog open={!!cancellingTrip} title="Cancel this trip now?" danger confirmLabel="Cancel trip" success="Trip cancelled and bookings refunded."
        message={cancellingTrip ? <>Every active booking on <b>{cancellingTrip.route.source} → {cancellingTrip.route.destination}</b> ({cancellingTrip.bookedSeats} seat(s) booked) is cancelled and refunded in full, and the trip is switched off. This cannot be undone.</> : undefined}
        onConfirm={async (reason) => { await scheduleApi.cancelTrip(cancellingTrip!.id, reason); list.reload(); }} onClose={() => setCancellingTrip(null)} />
      {changing && <ChangeRequestDialog trip={changing} onClose={() => setChanging(null)} onSaved={() => { pending.reload(); setParams({ tab: 'requests' }, { replace: true }); }} />}
    </>
  );
}
