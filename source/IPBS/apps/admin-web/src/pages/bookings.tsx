import { Download, Eye, Plus, Search, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BookingStatusBadge, PageHeader, Pagination, PaymentBadge, Table, td, th } from '@/components/admin-ui';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { Alert, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { useCan } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { ReasonDialog } from '@/components/reason-dialog';
import { refundApi, sellApi } from '@/lib/clients/ops';
import { api, errorMessage } from '@/lib/api';
import { fmtDate, fmtDateTime, moneyPrecise, titleCase } from '@/lib/format';
import { BOOKING_STATUSES, type BookingDetail, type BookingListItem } from '@/types/api';

function useDebounced<T>(value: T, ms = 350) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

export default function BookingsPage() {
  const canSeePassengers = useCan('passengers.view');
  const canSell = useCan('bookings.create');
  const canManageBookings = useCan('bookings.manage');
  const { run: runDownload } = useSubmit();
  const [params, setParams] = useSearchParams();
  const [pnrInput, setPnrInput] = useState(params.get('pnr') ?? '');
  const [nameInput, setNameInput] = useState(params.get('passenger') ?? '');
  const pnr = useDebounced(pnrInput);
  const passenger = useDebounced(nameInput);
  const status = params.get('status') ?? '';
  const paymentStatus = params.get('paymentStatus') ?? '';
  const journeyDate = params.get('journeyDate') ?? '';
  const page = Number(params.get('page') ?? 1);

  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v); else next.delete(k);
    if (k !== 'page') next.delete('page');
    setParams(next, { replace: true });
  };

  useEffect(() => {
    const next = new URLSearchParams(params);
    pnr ? next.set('pnr', pnr) : next.delete('pnr');
    passenger ? next.set('passenger', passenger) : next.delete('passenger');
    if (next.toString() !== params.toString()) {
      next.delete('page');
      setParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pnr, passenger]);

  const list = useAsync(
    (s) => api.page<BookingListItem>('/admin/bookings', { page, pageSize: 15, pnr: pnr || undefined, passenger: passenger || undefined, status: status || undefined, paymentStatus: paymentStatus || undefined, journeyDate: journeyDate || undefined }, s),
    [page, pnr, passenger, status, paymentStatus, journeyDate],
  );

  const [detail, setDetail] = useState<BookingDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [refund, setRefund] = useState('');
  const [busy, setBusy] = useState(false);
  const [settling, setSettling] = useState(false);
  const toast = useToast();

  const open = async (id: string) => {
    setDetailLoading(true);
    setDetail(null);
    try {
      setDetail(await api.get<BookingDetail>(`/admin/bookings/${id}`));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setDetailLoading(false);
    }
  };

  const canCancel = detail && ['CONFIRMED', 'CANCELLATION_REQUESTED', 'PENDING'].includes(detail.status);
  const paid = detail && detail.status !== 'PENDING';
  // Policy refund share comes from the backend (configured refund slabs); null when it cannot be estimated for this status.
  const policy = detail?.refundEstimatePercent ?? null;

  const doCancel = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const body: Record<string, unknown> = { reason: reason.trim() || undefined };
      if (paid && refund !== '') body.refundPercent = Number(refund);
      const updated = await api.post<BookingDetail>(`/admin/bookings/${detail.id}/cancel`, body);
      toast.success(`Booking ${updated.pnr} cancelled${updated.refund ? ` – refund ${moneyPrecise(updated.refund.amount)}` : ''}.`);
      setCancelOpen(false);
      setDetail(updated);
      setReason('');
      setRefund('');
      list.reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const refundInvalid = refund !== '' && (!/^\d+$/.test(refund) || Number(refund) > 100);

  return (
    <>
      <PageHeader title="Bookings" description={canSeePassengers ? 'Search, review and cancel customer bookings.' : 'Search and review bookings. Passenger names and phone numbers are masked for your role.'} actions={canSell ? <Button asChild><Link to="/sell"><Plus className="h-4 w-4" /> New booking</Link></Button> : undefined} />
      {canManageBookings && (
        <div className="mb-4 flex flex-wrap gap-2">
          <Button size="sm" variant={status === 'CANCELLATION_REQUESTED' ? 'primary' : 'outline'} onClick={() => setParam('status', status === 'CANCELLATION_REQUESTED' ? '' : 'CANCELLATION_REQUESTED')}>Cancellation requests</Button>
        </div>
      )}

      <div className="mb-5 grid gap-3 rounded-card border border-line/70 bg-white p-4 shadow-card sm:grid-cols-2 lg:grid-cols-5">
        <div>
          <Label htmlFor="f-pnr">PNR</Label>
          <div className="relative"><Search className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-muted" /><Input id="f-pnr" className="pl-9 font-mono uppercase" placeholder="e.g. IP8DQ…" value={pnrInput} onChange={(e) => setPnrInput(e.target.value)} /></div>
        </div>
        {canSeePassengers && (
          <div>
            <Label htmlFor="f-name">Passenger name</Label>
            <Input id="f-name" placeholder="Search name" value={nameInput} onChange={(e) => setNameInput(e.target.value)} />
          </div>
        )}
        <div>
          <Label htmlFor="f-status">Status</Label>
          <Select id="f-status" value={status} onChange={(e) => setParam('status', e.target.value)}>
            <option value="">All statuses</option>
            {BOOKING_STATUSES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
          </Select>
        </div>
        <div>
          <Label htmlFor="f-pay">Payment</Label>
          <Select id="f-pay" value={paymentStatus} onChange={(e) => setParam('paymentStatus', e.target.value)}>
            <option value="">Any payment status</option>
            {['SUCCESS', 'CREATED', 'FAILED', 'REFUNDED'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
          </Select>
        </div>
        <div>
          <Label htmlFor="f-date">Journey date</Label>
          <div className="flex gap-2">
            <input id="f-date" type="date" value={journeyDate} onChange={(e) => setParam('journeyDate', e.target.value)} className="h-11 w-full rounded-xl border border-line bg-white px-3 text-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
          </div>
        </div>
      </div>
      {(status || paymentStatus || journeyDate || pnr || passenger) && (
        <div className="mb-4"><Button size="sm" variant="ghost" onClick={() => { setPnrInput(''); setNameInput(''); setParams({}, { replace: true }); }}>Clear filters</Button></div>
      )}

      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-96 rounded-card" />}
      {list.data && (list.data.items.length === 0 ? (
        <EmptyState title="No bookings match" description="Try adjusting or clearing the filters." />
      ) : (
        <div className={list.loading ? 'opacity-60 transition-opacity' : ''}>
          <Table minWidth={900}>
            <thead className="border-b border-line bg-slate-50"><tr>{['PNR', 'Passengers', 'Route / journey', 'Seats', 'Amount', 'Payment', 'Status', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((b) => (
                <tr key={b.id} className="hover:bg-slate-50/70">
                  <td className={`${td} font-mono font-bold text-brand`}>{b.pnr}</td>
                  <td className={td}><p className="font-semibold">{b.passengers[0]}{b.passengers.length > 1 && <span className="ml-1 text-xs text-muted">+{b.passengers.length - 1}</span>}</p><p className="text-xs text-muted">{b.contactPhone}</p></td>
                  <td className={td}><p>{b.route}</p><p className="text-xs text-muted">{fmtDateTime(b.departureTime)}</p></td>
                  <td className={td}>{b.seats.join(', ')}</td>
                  <td className={`${td} font-semibold`}>{moneyPrecise(b.totalAmount)}</td>
                  <td className={td}><PaymentBadge status={b.paymentStatus} /></td>
                  <td className={td}><BookingStatusBadge status={b.status} /></td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    {canSeePassengers && ['CONFIRMED', 'COMPLETED', 'CANCELLATION_REQUESTED'].includes(b.status) && <Button size="icon" variant="ghost" aria-label={`Download ticket ${b.pnr}`} title="Download ticket" onClick={() => runDownload(() => sellApi.ticket(b.id, b.pnr))}><Download className="h-4 w-4" /></Button>}
                    <Button size="sm" variant="outline" onClick={() => open(b.id)}><Eye className="h-4 w-4" /> View</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={(p) => setParam('page', String(p))} />
        </div>
      ))}

      <Dialog open={detailLoading || !!detail} onClose={() => { setDetail(null); setDetailLoading(false); }} title={detail ? `Booking ${detail.pnr}` : 'Booking details'} className="max-w-3xl">
        {detailLoading && <Skeleton className="h-64" />}
        {detail && (
          <div className="space-y-5 text-sm">
            <div className="flex flex-wrap items-center gap-2"><BookingStatusBadge status={detail.status} />{detail.payment && <PaymentBadge status={detail.payment.status} />}</div>
            {detail.status === 'CANCELLATION_REQUESTED' && <Alert tone="warning">Customer requested cancellation{detail.cancellationReason ? `: “${detail.cancellationReason}”` : ''}. Cancel the booking below to approve and refund.</Alert>}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl bg-slate-50 p-4"><p className="text-xs font-bold uppercase text-muted">Journey</p><p className="mt-1 font-bold text-brand">{detail.trip.source} → {detail.trip.destination}</p><p>{fmtDateTime(detail.trip.departureTime)}</p><p className="text-muted">{detail.trip.bus.name} ({detail.trip.bus.registrationNumber})</p></div>
              <div className="rounded-xl bg-slate-50 p-4"><p className="text-xs font-bold uppercase text-muted">Boarding → Dropping</p><p className="mt-1 font-semibold">{detail.boardingPoint.name} · {fmtDateTime(detail.boardingPoint.time)}</p><p className="font-semibold">{detail.droppingPoint.name} · {fmtDateTime(detail.droppingPoint.time)}</p></div>
            </div>
            <Table minWidth={520}>
              <thead className="border-b border-line bg-slate-50"><tr>{['Passenger', 'Age / gender', 'Mobile', 'Seat', 'Fare'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">{detail.passengers.map((p) => <tr key={p.id}><td className={`${td} font-semibold`}>{p.name}</td><td className={td}>{p.age} · {titleCase(p.gender)}</td><td className={td}>{p.mobile}</td><td className={`${td} font-bold text-brand`}>{p.seatNumber}</td><td className={td}>{moneyPrecise(p.fare)}</td></tr>)}</tbody>
            </Table>
            <div className="grid gap-4 sm:grid-cols-2">
              <dl className="space-y-1.5">
                {([['Base fare', detail.fare.baseFare], ['Discount', -detail.fare.discount], ['Taxes', detail.fare.taxes], ['Convenience fee', detail.fare.convenienceFee]] as const).map(([l, v]) => <div key={l} className="flex justify-between"><dt className="text-muted">{l}</dt><dd>{moneyPrecise(v)}</dd></div>)}
                <div className="flex justify-between border-t border-dashed border-line pt-2 text-base font-extrabold text-brand"><dt>Total</dt><dd>{moneyPrecise(detail.fare.totalAmount)}</dd></div>
              </dl>
              <dl className="space-y-1.5">
                <div className="flex justify-between"><dt className="text-muted">Customer</dt><dd className="text-right">{detail.contact.name}<br />{detail.contact.phone}<br />{detail.contact.email}</dd></div>
                {detail.payment && <div className="flex justify-between gap-4"><dt className="text-muted">Payment</dt><dd className="break-all text-right font-mono text-xs">{detail.payment.provider} · {detail.payment.paymentId ?? detail.payment.orderId}{detail.payment.paidAt && <><br />{fmtDate(detail.payment.paidAt)}</>}</dd></div>}
                {detail.refund && (
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted">Refund</dt>
                    <dd className="text-right">
                      <span className={detail.refund.status === 'FAILED' ? 'font-semibold text-danger' : 'font-semibold text-success'}>{moneyPrecise(detail.refund.amount)} ({titleCase(detail.refund.status)})</span>
                      {detail.refund.manual && detail.refund.status === 'PENDING' && (
                        <>
                          <p className="text-xs text-muted">Paid at the counter, so it is handed back by hand.</p>
                          {canManageBookings && <Button size="sm" variant="outline" className="mt-1" onClick={() => setSettling(true)}>Mark refund paid</Button>}
                        </>
                      )}
                    </dd>
                  </div>
                )}
                {detail.cancellationReason && detail.status === 'CANCELLED' && <div className="flex justify-between gap-4"><dt className="text-muted">Reason</dt><dd className="text-right">{detail.cancellationReason}</dd></div>}
              </dl>
            </div>
            <div className="flex flex-wrap justify-end gap-3 border-t border-line pt-4">
              {canSeePassengers && ['CONFIRMED', 'COMPLETED', 'CANCELLATION_REQUESTED'].includes(detail.status) && <Button variant="outline" onClick={() => runDownload(() => sellApi.ticket(detail.id, detail.pnr))}><Download className="h-4 w-4" /> Download ticket</Button>}
              {canCancel && canManageBookings && <Button variant="danger" onClick={() => { setCancelOpen(true); setReason(detail.cancellationReason ?? ''); }}><XCircle className="h-4 w-4" /> Cancel booking</Button>}
            </div>
          </div>
        )}
      </Dialog>

      <ReasonDialog open={settling} title="Record the refund as paid back" label="Receipt / reference" minLength={3} confirmLabel="Mark paid" success="Refund recorded and posted to the ledger."
        message={detail?.refund ? <>Confirm that <b>{moneyPrecise(detail.refund.amount)}</b> was handed back to the customer. This posts the ledger reversal and cannot be undone.</> : undefined}
        onConfirm={async (reference) => { await refundApi.settleManual(detail!.refund!.id, reference); setDetail(await api.get<BookingDetail>(`/admin/bookings/${detail!.id}`)); list.reload(); }} onClose={() => setSettling(false)} />
      <Dialog open={cancelOpen} onClose={() => !busy && setCancelOpen(false)} title="Cancel booking" description={detail ? `PNR ${detail.pnr} · ${moneyPrecise(detail.fare.totalAmount)}` : undefined}>
        <p className="text-sm text-slate-700">Seats will be released immediately.{paid && policy !== null && ` Policy refund for this departure: ${policy}% (${moneyPrecise((detail?.fare.totalAmount ?? 0) * policy / 100)}).`}</p>
        <div className="mt-4"><Label htmlFor="reason">Reason (shown to the customer)</Label><Textarea id="reason" className="min-h-20" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
        {paid && (
          <div className="mt-4">
            <Label htmlFor="refund">Refund % override (optional)</Label>
            <Input id="refund" inputMode="numeric" placeholder={policy === null ? 'Per refund policy' : `Default ${policy}%`} value={refund} onChange={(e) => setRefund(e.target.value)} invalid={refundInvalid} />
            {refundInvalid && <p className="mt-1 text-xs font-medium text-danger">Enter a whole number from 0 to 100.</p>}
          </div>
        )}
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="ghost" disabled={busy} onClick={() => setCancelOpen(false)}>Keep booking</Button>
          <Button variant="danger" loading={busy} disabled={refundInvalid} onClick={doCancel}>Confirm cancellation</Button>
        </div>
      </Dialog>
    </>
  );
}
