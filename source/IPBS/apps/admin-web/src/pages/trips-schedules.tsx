import { CalendarPlus, Copy, Pause, Play, Plus, Repeat, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Pagination, Table, td, th } from '@/components/admin-ui';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useSubmit } from '@/hooks/use-submit';
import { api } from '@/lib/api';
import { scheduleApi, type DateOutcome, type RunResult, type Schedule, type ScheduleKind } from '@/lib/clients/schedules';
import { fmtDuration, fmtYmd, fmtDateTime, addDaysYmd, todayIst } from '@/lib/format';
import { useToast } from '@/components/ui/toast';
import type { Bus, RouteItem, TripSummary } from '@/types/api';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const KIND_LABEL: Record<ScheduleKind, string> = { ONCE: 'One time', DAILY: 'Every day', WEEKLY: 'Weekly', CUSTOM: 'Custom dates' };
const TONE: Record<DateOutcome['status'], string> = { CREATED: 'Created', WOULD_CREATE: 'Will be created', SKIPPED_EXISTS: 'Already exists', CONFLICT: 'Conflict', INVALID: 'Not allowed' };

/** Date-by-date outcome table shared by schedule preview, generation and duplication. */
function Outcomes({ result }: { result: RunResult }) {
  const s = result.summary;
  return (
    <div className="space-y-2" aria-live="polite">
      <p className="text-sm font-semibold">
        {result.dryRun ? 'Preview: ' : 'Done: '}
        {result.dryRun ? `${s.wouldCreate} trip(s) would be created` : `${s.created} trip(s) created`}
        {s.skipped ? `, ${s.skipped} already existed` : ''}{s.conflicts + s.invalid ? `, ${s.conflicts + s.invalid} cannot be created` : ''}.
      </p>
      <div className="max-h-56 overflow-y-auto rounded-xl border border-line">
        <table className="w-full text-sm">
          <tbody className="divide-y divide-line">
            {result.results.map((r) => (
              <tr key={r.date}>
                <td className="px-3 py-1.5 font-semibold">{fmtYmd(r.date)}</td>
                <td className="px-3 py-1.5 text-xs text-muted">{r.departureTime ? fmtDateTime(r.departureTime) : ''}</td>
                <td className="px-3 py-1.5"><Badge tone={r.status === 'CREATED' || r.status === 'WOULD_CREATE' ? 'success' : r.status === 'SKIPPED_EXISTS' ? 'neutral' : 'danger'}>{TONE[r.status]}</Badge></td>
                <td className="px-3 py-1.5 text-xs text-danger">{r.message}</td>
              </tr>
            ))}
            {result.results.length === 0 && <tr><td className="px-3 py-3 text-sm text-muted">No dates fall inside the generation window.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ScheduleForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useSubmit();
  const buses = useAsync((s) => api.get<Bus[]>('/admin/buses', undefined, s), []);
  const routes = useAsync((s) => api.get<RouteItem[]>('/admin/routes', undefined, s), []);
  const [f, setF] = useState({
    name: '', busId: '', routeId: '', kind: 'DAILY' as ScheduleKind, startDate: addDaysYmd(todayIst(), 1), endDate: '', daysOfWeek: [] as number[], customDates: [] as string[], newDate: '',
    departureTime: '21:00', duration: '', seater: '0', single: '0', double: '0',
  });
  const [errors, setErrors] = useState<string[]>([]);
  const [result, setResult] = useState<RunResult | null>(null);
  const set = (p: Partial<typeof f>) => { setF((c) => ({ ...c, ...p })); setResult(null); };
  const bus = buses.data?.find((b) => b.id === f.busId);
  const route = routes.data?.find((r) => r.id === f.routeId);
  const showSeater = !bus || bus.busType !== 'SLEEPER';
  const showSleeper = !bus || bus.busType !== 'SEATER';
  const dates = f.kind === 'ONCE' || f.kind === 'CUSTOM';

  const build = (dryRun: boolean) => {
    const errs: string[] = [];
    if (f.name.trim().length < 2) errs.push('Give the schedule a name.');
    if (!f.busId) errs.push('Choose a bus.');
    if (!f.routeId) errs.push('Choose a route.');
    if (f.kind === 'WEEKLY' && !f.daysOfWeek.length) errs.push('Choose at least one weekday.');
    if ((f.kind === 'DAILY' || f.kind === 'WEEKLY') && !f.startDate) errs.push('Choose the first day.');
    if (f.endDate && f.startDate && f.endDate < f.startDate) errs.push('The last day must not be before the first day.');
    if (f.kind === 'ONCE' && f.customDates.length !== 1) errs.push('Choose exactly one date.');
    if (f.kind === 'CUSTOM' && !f.customDates.length) errs.push('Add at least one date.');
    const dur = f.duration.trim() === '' ? undefined : Number(f.duration);
    if (dur !== undefined && (!Number.isInteger(dur) || dur < 30)) errs.push('Duration must be at least 30 minutes.');
    const fare = (v: string, label: string, needed: boolean) => { const n = Number(v); if (needed && (v.trim() === '' || Number.isNaN(n) || n <= 0)) errs.push(`Enter the ${label} fare.`); return Number.isNaN(n) ? 0 : n; };
    const seater = fare(f.seater, 'seater', showSeater && bus?.busType !== undefined && bus.busType !== 'SLEEPER');
    const single = fare(f.single, 'single sleeper', showSleeper && !!bus && bus.busType !== 'SEATER');
    const dbl = fare(f.double, 'double sleeper', showSleeper && !!bus && bus.busType !== 'SEATER');
    setErrors(errs);
    if (errs.length) return null;
    return { name: f.name.trim(), busId: f.busId, routeId: f.routeId, kind: f.kind, ...(dates ? { customDates: f.customDates } : { startDate: f.startDate, endDate: f.endDate || undefined, daysOfWeek: f.kind === 'WEEKLY' ? f.daysOfWeek : undefined }),
      departureTime: f.departureTime, durationMinutes: dur, seaterFare: seater, sleeperSingleFare: single, sleeperDoubleFare: dbl, dryRun };
  };

  const go = async (dryRun: boolean) => {
    const body = build(dryRun);
    if (!body) return;
    const r = await run(() => scheduleApi.create(body), { success: dryRun ? undefined : 'Schedule created.' });
    if (r.ok) { setResult(r.data); if (!dryRun) onSaved(); }
  };

  return (
    <Dialog open onClose={() => !busy && onClose()} title="New schedule" className="max-w-3xl" description="Generates ordinary trips (each with its own seats and fares). Times are in the business timezone; overnight journeys end on the next day.">
      <div className="space-y-4">
        {errors.length > 0 && <Alert tone="danger"><ul className="list-disc pl-4">{errors.map((e) => <li key={e}>{e}</li>)}</ul></Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Schedule name" htmlFor="sc-name"><Input id="sc-name" maxLength={80} value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
          <Field label="Repeats" htmlFor="sc-kind"><Select id="sc-kind" value={f.kind} onChange={(e) => set({ kind: e.target.value as ScheduleKind, customDates: [] })}>{(Object.keys(KIND_LABEL) as ScheduleKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</Select></Field>
          <Field label="Bus" htmlFor="sc-bus"><Select id="sc-bus" value={f.busId} onChange={(e) => set({ busId: e.target.value })}><option value="">Choose a bus…</option>{buses.data?.filter((b) => b.operational).map((b) => <option key={b.id} value={b.id}>{b.name} · {b.registrationNumber}</option>)}</Select></Field>
          <Field label="Route" htmlFor="sc-route"><Select id="sc-route" value={f.routeId} onChange={(e) => set({ routeId: e.target.value })}><option value="">Choose a route…</option>{routes.data?.filter((r) => r.isActive).map((r) => <option key={r.id} value={r.id}>{r.source.name} → {r.destination.name}</option>)}</Select></Field>
          <Field label="Departure time" htmlFor="sc-time"><Input id="sc-time" type="time" value={f.departureTime} onChange={(e) => set({ departureTime: e.target.value })} /></Field>
          <Field label="Trip duration (minutes)" htmlFor="sc-dur" hint={route ? `Empty = route duration (${fmtDuration(route.durationMinutes)}).` : 'Empty = the route’s duration.'}><Input id="sc-dur" inputMode="numeric" value={f.duration} onChange={(e) => set({ duration: e.target.value })} /></Field>
          {!dates && <Field label="First day" htmlFor="sc-start"><Input id="sc-start" type="date" value={f.startDate} onChange={(e) => set({ startDate: e.target.value })} /></Field>}
          {!dates && <Field label="Last day (optional)" htmlFor="sc-end" hint="Empty = keeps going; trips are generated only a limited number of days ahead."><Input id="sc-end" type="date" min={f.startDate} value={f.endDate} onChange={(e) => set({ endDate: e.target.value })} /></Field>}
        </div>
        {f.kind === 'WEEKLY' && (
          <div role="group" aria-label="Weekdays"><p className="mb-1.5 text-sm font-medium">On these days</p>
            <div className="flex flex-wrap gap-1.5">{WEEKDAYS.map((w, i) => <button key={w} type="button" aria-pressed={f.daysOfWeek.includes(i)} onClick={() => set({ daysOfWeek: f.daysOfWeek.includes(i) ? f.daysOfWeek.filter((d) => d !== i) : [...f.daysOfWeek, i] })} className={`rounded-full border px-3 py-1 text-sm font-semibold ${f.daysOfWeek.includes(i) ? 'border-brand bg-brand text-white' : 'border-line bg-white text-slate-600'}`}>{w}</button>)}</div>
          </div>
        )}
        {dates && (
          <div><p className="mb-1.5 text-sm font-medium">{f.kind === 'ONCE' ? 'Date' : 'Dates'}</p>
            <div className="flex flex-wrap items-center gap-2">
              {f.customDates.map((d) => <Badge key={d} tone="brand">{fmtYmd(d)} <button type="button" aria-label={`Remove ${d}`} className="ml-1" onClick={() => set({ customDates: f.customDates.filter((x) => x !== d) })}>×</button></Badge>)}
              <Input aria-label="Add a date" type="date" className="h-9 w-44" min={todayIst()} value={f.newDate} onChange={(e) => set({ newDate: e.target.value })} />
              <Button type="button" size="sm" variant="outline" disabled={!f.newDate || (f.kind === 'ONCE' && f.customDates.length >= 1)} onClick={() => set({ customDates: [...new Set([...f.customDates, f.newDate])].sort(), newDate: '' })}><Plus className="h-4 w-4" /> Add</Button>
            </div>
          </div>
        )}
        <div>
          <p className="mb-1.5 text-sm font-medium">Fares per seat</p>
          <div className="grid gap-4 sm:grid-cols-3">
            {showSeater && <Field label="Seater" htmlFor="sc-f1"><Input id="sc-f1" inputMode="decimal" value={f.seater} onChange={(e) => set({ seater: e.target.value })} /></Field>}
            {showSleeper && <Field label="Single sleeper" htmlFor="sc-f2"><Input id="sc-f2" inputMode="decimal" value={f.single} onChange={(e) => set({ single: e.target.value })} /></Field>}
            {showSleeper && <Field label="Double sleeper" htmlFor="sc-f3"><Input id="sc-f3" inputMode="decimal" value={f.double} onChange={(e) => set({ double: e.target.value })} /></Field>}
          </div>
        </div>
        {result && <Outcomes result={result} />}
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="ghost" disabled={busy} onClick={onClose}>{result && !result.dryRun ? 'Close' : 'Cancel'}</Button>
          {!(result && !result.dryRun) && <Button variant="outline" disabled={busy} onClick={() => go(true)}>Preview dates</Button>}
          {!(result && !result.dryRun) && <Button loading={busy} onClick={() => go(false)}><CalendarPlus className="h-4 w-4" /> Create &amp; generate</Button>}
        </div>
      </div>
    </Dialog>
  );
}

export function DuplicateDialog({ trip, onClose, onSaved }: { trip: TripSummary; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useSubmit();
  const [dates, setDates] = useState<string[]>([]);
  const [d, setD] = useState('');
  const [result, setResult] = useState<RunResult | null>(null);
  const go = async (dryRun: boolean) => {
    if (!dates.length) return;
    const r = await run(() => scheduleApi.duplicate(trip.id, dates, dryRun), { success: dryRun ? undefined : 'Trips created.' });
    if (r.ok) { setResult(r.data); if (!dryRun) onSaved(); }
  };
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Duplicate trip" description={`${trip.route.source} → ${trip.route.destination} · ${fmtDateTime(trip.departureTime)} · ${trip.bus.name}. Same bus, fares, crew, local departure time and duration.`}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {dates.map((x) => <Badge key={x} tone="brand">{fmtYmd(x)} <button type="button" aria-label={`Remove ${x}`} className="ml-1" onClick={() => { setDates(dates.filter((y) => y !== x)); setResult(null); }}>×</button></Badge>)}
          <Input aria-label="Date to copy to" type="date" className="h-9 w-44" min={todayIst()} value={d} onChange={(e) => setD(e.target.value)} />
          <Button size="sm" variant="outline" disabled={!d} onClick={() => { setDates([...new Set([...dates, d])].sort()); setD(''); setResult(null); }}><Plus className="h-4 w-4" /> Add date</Button>
        </div>
        {result && <Outcomes result={result} />}
        <div className="flex justify-end gap-3">
          <Button variant="ghost" disabled={busy} onClick={onClose}>{result && !result.dryRun ? 'Close' : 'Cancel'}</Button>
          {!(result && !result.dryRun) && <Button variant="outline" disabled={busy || !dates.length} onClick={() => go(true)}>Preview</Button>}
          {!(result && !result.dryRun) && <Button loading={busy} disabled={!dates.length} onClick={() => go(false)}><Copy className="h-4 w-4" /> Create trips</Button>}
        </div>
      </div>
    </Dialog>
  );
}

export function SchedulesPanel() {
  const { run, busy } = useSubmit();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState<Schedule | null>(null);
  const [reason, setReason] = useState('');
  const [future, setFuture] = useState(true);
  const [genResult, setGenResult] = useState<{ name: string; result: RunResult } | null>(null);
  const list = useAsync((s) => scheduleApi.list({ page }, s), [page]);

  useEffect(() => { if (cancelling) { setReason(''); setFuture(true); } }, [cancelling]);
  const pattern = useMemo(() => (s: Schedule) => (s.kind === 'DAILY' ? 'Every day' : s.kind === 'WEEKLY' ? s.daysOfWeek.map((d) => WEEKDAYS[d]).join(', ') : `${s.customDates.length} date${s.customDates.length === 1 ? '' : 's'}`), []);

  return (
    <>
      <div className="mb-4 flex justify-end"><Button onClick={() => setCreating(true)}><Repeat className="h-4 w-4" /> New schedule</Button></div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-48 rounded-card" />}
      {list.data && (list.data.items.length === 0 ? <EmptyState title="No schedules" description="A schedule creates trips for you on a daily, weekly or custom pattern." action={<Button onClick={() => setCreating(true)}>New schedule</Button>} /> : (
        <>
          <Table minWidth={960}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Schedule', 'Bus & route', 'Pattern', 'Departs', 'Trips', 'Status', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((s) => (
                <tr key={s.id}>
                  <td className={`${td} font-semibold`}>{s.name}<p className="text-xs font-normal text-muted">{KIND_LABEL[s.kind]}{s.endDate ? ` until ${fmtYmd(s.endDate)}` : ''}</p></td>
                  <td className={`${td} text-xs`}>{s.bus}<br />{s.route}</td>
                  <td className={`${td} text-xs`}>{pattern(s)}</td>
                  <td className={`${td} text-xs`}>{s.departureTime} ({s.timezone})<br />{fmtDuration(s.durationMinutes)}{s.generatedThrough && <><br />generated to {fmtYmd(s.generatedThrough)}</>}</td>
                  <td className={td}>{s.tripCount}</td>
                  <td className={td}><StatusBadge status={s.status} /></td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    {s.status === 'ACTIVE' && <Button size="sm" variant="outline" disabled={busy} onClick={async () => { const r = await run(() => scheduleApi.generate(s.id, {})); if (r.ok) { setGenResult({ name: s.name, result: r.data }); list.reload(); } }}>Generate more</Button>}{' '}
                    {s.status === 'ACTIVE' && <Button size="icon" variant="ghost" aria-label={`Pause ${s.name}`} disabled={busy} onClick={() => run(async () => { await scheduleApi.pause(s.id); list.reload(); }, { success: 'Schedule paused.' })}><Pause className="h-4 w-4" /></Button>}
                    {s.status === 'PAUSED' && <Button size="icon" variant="ghost" aria-label={`Resume ${s.name}`} disabled={busy} onClick={() => run(async () => { await scheduleApi.resume(s.id); list.reload(); }, { success: 'Schedule resumed.' })}><Play className="h-4 w-4" /></Button>}
                    {s.status !== 'CANCELLED' && <Button size="icon" variant="ghost" aria-label={`Cancel ${s.name}`} onClick={() => setCancelling(s)}><XCircle className="h-4 w-4 text-danger" /></Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </>
      ))}
      {creating && <ScheduleForm onClose={() => setCreating(false)} onSaved={list.reload} />}
      <Dialog open={!!genResult} onClose={() => setGenResult(null)} title={`Generated trips – ${genResult?.name ?? ''}`}>{genResult && <Outcomes result={genResult.result} />}<div className="mt-4 flex justify-end"><Button onClick={() => setGenResult(null)}>Close</Button></div></Dialog>
      <Dialog open={!!cancelling} onClose={() => !busy && setCancelling(null)} title={`Cancel ${cancelling?.name ?? 'schedule'}`} description="No more trips are generated. Trips that already exist stay unless you switch them off below.">
        <div className="space-y-4">
          <Field label="Reason" htmlFor="sc-cancel-reason"><Textarea id="sc-cancel-reason" className="min-h-16" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand" checked={future} onChange={(e) => setFuture(e.target.checked)} /> Also switch off future trips that have no bookings. Trips with bookings are listed so you can request their cancellation.</label>
          <div className="flex justify-end gap-3">
            <Button variant="ghost" disabled={busy} onClick={() => setCancelling(null)}>Keep schedule</Button>
            <Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={async () => {
              const r = await run(() => scheduleApi.cancel(cancelling!.id, reason.trim(), future), { success: 'Schedule cancelled.' });
              if (r.ok) { if (r.data.tripsWithBookings.length) toast.info(`${r.data.tripsWithBookings.length} trip(s) already have bookings and were left running. Request their cancellation from the Trips list.`); setCancelling(null); list.reload(); }
            }}>Cancel schedule</Button>
          </div>
        </div>
      </Dialog>
      <p className="mt-4 text-xs text-muted">Trips are generated only a limited number of days ahead (configurable under Fleet settings). Use <b>Generate more</b> to extend.</p>
    </>
  );
}
