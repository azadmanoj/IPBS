import { useEffect, useState } from 'react';
import { Pagination, Table, td, th } from '@/components/admin-ui';
import { ReasonDialog } from '@/components/reason-dialog';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Alert, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCan } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { tripChangeApi, type TripChangeKind, type TripChangeRequest, type TripChangeStatus } from '@/lib/clients/ops';
import { buildIst, fmtDateTime, istParts, titleCase, todayIst } from '@/lib/format';
import type { TripSummary } from '@/types/api';

/** Owners cannot cancel or move a trip people have booked on their own: they ask, and the platform decides. */
export function ChangeRequestDialog({ trip, onClose, onSaved }: { trip: TripSummary | null; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useSubmit();
  const [kind, setKind] = useState<TripChangeKind>('RESCHEDULE');
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [arriveDate, setArriveDate] = useState('');
  const [arriveTime, setArriveTime] = useState('');
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!trip) return;
    const d = istParts(trip.departureTime);
    const a = istParts(trip.arrivalTime);
    setKind('RESCHEDULE'); setReason(''); setTouched(false);
    setDate(d.date); setTime(d.time); setArriveDate(a.date); setArriveTime(a.time);
  }, [trip]);

  if (!trip) return null;
  const newDep = date && time ? buildIst(date, time) : '';
  const newArr = arriveDate && arriveTime ? buildIst(arriveDate, arriveTime) : '';
  const timesError = kind === 'RESCHEDULE' && (!newDep || !newArr ? 'Enter the new departure and arrival.' : new Date(newArr) <= new Date(newDep) ? 'Arrival must be after departure.' : new Date(newDep) <= new Date() ? 'The new departure must be in the future.' : '');
  const reasonError = reason.trim().length < 5 ? 'Tell the platform why (at least 5 characters).' : '';

  const submit = async () => {
    setTouched(true);
    if (reasonError || timesError) return;
    const r = await run(
      () => tripChangeApi.create(trip.id, { kind, reason: reason.trim(), ...(kind === 'RESCHEDULE' ? { newDepartureTime: newDep, newArrivalTime: newArr } : {}) }),
      { success: 'Request sent to the platform team.' },
    );
    if (r.ok) { onSaved(); onClose(); }
  };

  return (
    <Dialog open onClose={() => !busy && onClose()} title="Request a trip change" description={`${trip.route.source} → ${trip.route.destination} · ${fmtDateTime(trip.departureTime)}`} className="max-w-xl">
      <div className="space-y-4">
        <Alert tone="info">A change is applied only after the platform approves it. A cancellation cancels and refunds every booking on the trip in full.</Alert>
        <Field label="What do you need?" htmlFor="cr-kind">
          <Select id="cr-kind" value={kind} onChange={(e) => setKind(e.target.value as TripChangeKind)}>
            <option value="RESCHEDULE">Reschedule to a new time</option>
            <option value="CANCEL">Cancel this trip</option>
          </Select>
        </Field>
        {kind === 'RESCHEDULE' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="New departure date" htmlFor="cr-d"><Input id="cr-d" type="date" min={todayIst()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field label="New departure time (IST)" htmlFor="cr-t"><Input id="cr-t" type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
            <Field label="New arrival date" htmlFor="cr-ad"><Input id="cr-ad" type="date" min={todayIst()} value={arriveDate} onChange={(e) => setArriveDate(e.target.value)} /></Field>
            <Field label="New arrival time (IST)" htmlFor="cr-at"><Input id="cr-at" type="time" value={arriveTime} onChange={(e) => setArriveTime(e.target.value)} /></Field>
          </div>
        )}
        {touched && timesError && <p className="text-sm font-medium text-danger">{timesError}</p>}
        <Field label="Reason" htmlFor="cr-reason" error={touched ? reasonError : undefined}>
          <Textarea id="cr-reason" className="min-h-20" maxLength={500} value={reason} invalid={touched && !!reasonError} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-3"><Button variant="ghost" disabled={busy} onClick={onClose}>Close</Button><Button loading={busy} onClick={submit}>Send request</Button></div>
      </div>
    </Dialog>
  );
}

/** The requests list; platform users with trips.approve can decide, everyone else just follows the status. */
export function ChangeRequestsPanel({ onChanged }: { onChanged?: () => void }) {
  const canDecide = useCan('trips.approve');
  const { run, busy } = useSubmit();
  const [status, setStatus] = useState<TripChangeStatus | ''>('PENDING');
  const [page, setPage] = useState(1);
  const [rejecting, setRejecting] = useState<TripChangeRequest | null>(null);
  const [approving, setApproving] = useState<TripChangeRequest | null>(null);
  const list = useAsync((s) => tripChangeApi.list({ page, status }, s), [page, status]);

  const done = () => { list.reload(); onChanged?.(); };

  return (
    <>
      <div className="mb-4 flex items-center gap-3">
        <label htmlFor="cr-status" className="text-sm font-semibold text-muted">Status</label>
        <Select id="cr-status" className="w-44" value={status} onChange={(e) => { setStatus(e.target.value as TripChangeStatus | ''); setPage(1); }}>
          <option value="">All</option><option value="PENDING">Pending</option><option value="APPROVED">Approved</option><option value="REJECTED">Rejected</option>
        </Select>
      </div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-48 rounded-card" />}
      {list.data && (list.data.items.length === 0 ? <EmptyState title="No requests" description="Cancellation and reschedule requests appear here." /> : (
        <>
          <Table minWidth={900}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Trip', 'Owner', 'Request', 'Reason', 'Bookings', 'Status', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((r) => (
                <tr key={r.id}>
                  <td className={td}><p className="font-semibold">{r.trip.route}</p><p className="text-xs text-muted">{fmtDateTime(r.trip.departureTime)} · {r.trip.bus}</p></td>
                  <td className={`${td} text-xs`}>{r.ownerName}</td>
                  <td className={td}><b>{titleCase(r.kind)}</b>{r.kind === 'RESCHEDULE' && r.newDepartureTime && <p className="text-xs text-muted">→ {fmtDateTime(r.newDepartureTime)}</p>}</td>
                  <td className={`${td} max-w-64 text-xs`}>{r.reason}{r.decisionNote && <p className="mt-1 text-muted">Decision: {r.decisionNote}</p>}</td>
                  <td className={td}>{r.activeBookings ?? '—'}</td>
                  <td className={td}><StatusBadge status={r.status} /></td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    {canDecide && r.status === 'PENDING' && (<><Button size="sm" variant="outline" disabled={busy} onClick={() => setApproving(r)}>Approve</Button>{' '}<Button size="sm" variant="ghost" className="text-danger hover:bg-red-50" onClick={() => setRejecting(r)}>Reject</Button></>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </>
      ))}
      <Dialog open={!!approving} onClose={() => !busy && setApproving(null)} title={approving?.kind === 'CANCEL' ? 'Cancel the trip and refund every booking?' : 'Apply the new schedule?'}>
        <p className="text-sm text-slate-700">
          {approving?.kind === 'CANCEL'
            ? `All ${approving.activeBookings ?? 0} active booking(s) are cancelled and refunded in full, and the trip is switched off. This cannot be undone.`
            : 'The trip moves to the requested times after the bus and crew are checked for clashes.'}
          {' '}The person who made the request cannot approve it.
        </p>
        <div className="mt-5 flex justify-end gap-3">
          <Button variant="ghost" disabled={busy} onClick={() => setApproving(null)}>Back</Button>
          <Button variant={approving?.kind === 'CANCEL' ? 'danger' : 'primary'} loading={busy} onClick={async () => { const r = await run(() => tripChangeApi.approve(approving!.id), { success: 'Request approved and applied.' }); if (r.ok) { setApproving(null); done(); } }}>Approve</Button>
        </div>
      </Dialog>
      <ReasonDialog open={!!rejecting} title="Reject request" danger confirmLabel="Reject" label="Reason (shown to the owner)" success="Request rejected."
        onConfirm={async (reason) => { await tripChangeApi.reject(rejecting!.id, reason); done(); }} onClose={() => setRejecting(null)} />
    </>
  );
}
