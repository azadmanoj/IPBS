import { CalendarDays, CreditCard, Eye, Ticket, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BookingDetail, DownloadTicketButton, StatusBadge } from '@/components/booking/booking-detail';
import { HoldTimer } from '@/components/booking/fare';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/input';
import { Alert, Card, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { api, errorMessage } from '@/lib/api';
import { formatDate, formatINR, formatTime } from '@/lib/format';
import type { Booking } from '@/lib/types';
import { describeRefundSlabs, usePublicConfig } from '@/lib/runtime-config';
import { cn } from '@/lib/utils';
import { useAppDispatch } from '@/store';
import { setBookingId, setLockExpiry } from '@/store/booking-slice';

type Tab = 'upcoming' | 'completed' | 'cancelled';
const tabs: Array<{ id: Tab; label: string }> = [
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'completed', label: 'Completed' },
  { id: 'cancelled', label: 'Cancelled' },
];

const emptyCopy: Record<Tab, { title: string; text: string }> = {
  upcoming: { title: 'No upcoming journeys', text: 'Book your next Indore ⇄ Pune trip and it will show up here.' },
  completed: { title: 'No completed journeys yet', text: 'Past trips will appear here after you travel.' },
  cancelled: { title: 'No cancelled bookings', text: 'Cancelled and expired bookings will appear here.' },
};

export default function MyBookingsPage() {
  const [tab, setTab] = useState<Tab>('upcoming');
  const { data, loading, error, reload } = useAsync((signal) => api.get<Booking[]>('/bookings/my', { tab }, signal), [tab]);
  const [detail, setDetail] = useState<Booking | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Booking | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const policy = describeRefundSlabs(usePublicConfig()?.['cancellation.refund_slabs']);

  // The list omits the QR image; load the full booking when opening details.
  const openDetail = async (b: Booking) => {
    setDetail(b);
    try {
      setDetail(await api.get<Booking>(`/bookings/${b.id}`));
    } catch {
      /* keep list data */
    }
  };

  const confirmCancel = async () => {
    if (!cancelTarget) return;
    setBusy(true);
    try {
      const res = await api.post<Booking>(`/bookings/${cancelTarget.id}/cancel`, { reason: reason.trim() || undefined });
      toast.success(res.status === 'CANCELLATION_REQUESTED' ? 'Cancellation request sent. We will notify you once it is processed.' : 'Booking cancelled.');
      setCancelTarget(null);
      setReason('');
      reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const resumePayment = (b: Booking) => {
    dispatch(setBookingId(b.id));
    dispatch(setLockExpiry(b.lockExpiresAt));
    navigate('/booking/payment');
  };

  const refundText = (b: Booking) =>
    b.refundEstimatePercent === null
      ? ''
      : b.refundEstimatePercent === 0
        ? 'No refund applies this close to departure.'
        : `Estimated refund: ${b.refundEstimatePercent}% of ${formatINR(b.fare.totalAmount, { decimals: true })} = ${formatINR((b.fare.totalAmount * b.refundEstimatePercent) / 100, { decimals: true })}.`;

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
      <h1 className="text-3xl font-extrabold">My bookings</h1>
      <p className="mt-1 text-muted">View tickets, track cancellations and manage your journeys.</p>

      <div role="tablist" aria-label="Booking categories" className="mt-6 inline-flex rounded-xl bg-white p-1 shadow-card ring-1 ring-line">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cn('rounded-lg px-4 py-2 text-sm font-semibold transition sm:px-6', tab === t.id ? 'bg-brand text-white shadow' : 'text-slate-600 hover:text-brand')}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="mt-6 space-y-4" role="tabpanel">
        {loading && !data && [0, 1, 2].map((i) => <Skeleton key={i} className="h-36 rounded-card" />)}
        {error && <ErrorState message={error} onRetry={reload} />}
        {!error && data?.length === 0 && (
          <EmptyState
            icon={<Ticket className="h-7 w-7" />}
            title={emptyCopy[tab].title}
            description={emptyCopy[tab].text}
            action={<Button asChild><Link to="/">Search buses</Link></Button>}
          />
        )}
        {data?.map((b) => (
          <Card key={b.id} className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-extrabold">{b.trip.source} → {b.trip.destination}</h2>
                  <StatusBadge status={b.status} />
                </div>
                <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
                  <span className="flex items-center gap-1.5"><CalendarDays className="h-4 w-4" />{formatDate(b.trip.departureTime)} · {formatTime(b.trip.departureTime)}</span>
                  <span>PNR <b className="font-mono text-ink">{b.pnr}</b></span>
                </p>
              </div>
              <div className="text-right">
                <p className="text-xl font-extrabold text-brand">{formatINR(b.fare.totalAmount, { decimals: true })}</p>
                <p className="text-xs text-muted">Seats: <b className="text-ink">{b.passengers.map((p) => p.seatNumber).join(', ')}</b></p>
              </div>
            </div>

            {b.status === 'PENDING' && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-50 p-3">
                <HoldTimer expiresAt={b.lockExpiresAt} label="Pay within" />
                <Button size="sm" variant="accent" onClick={() => resumePayment(b)}><CreditCard className="h-4 w-4" /> Complete payment</Button>
              </div>
            )}
            {b.status === 'CANCELLATION_REQUESTED' && (
              <Alert tone="warning" className="mt-3">Your cancellation request is being reviewed. Seats and refund will be updated once approved.</Alert>
            )}
            {b.status === 'CANCELLED' && b.refund && (
              <Alert tone="success" className="mt-3">Refund of <b>{formatINR(b.refund.amount, { decimals: true })}</b> {b.refund.status === 'PROCESSED' ? 'processed' : 'is being processed'}.</Alert>
            )}

            <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
              <Button size="sm" variant="outline" onClick={() => openDetail(b)}><Eye className="h-4 w-4" /> View details</Button>
              {['CONFIRMED', 'COMPLETED', 'CANCELLATION_REQUESTED'].includes(b.status) && <DownloadTicketButton booking={b} size="sm" />}
              {(b.canRequestCancellation || b.status === 'PENDING') && (
                <Button size="sm" variant="ghost" className="text-danger hover:bg-red-50" onClick={() => setCancelTarget(b)}>
                  <XCircle className="h-4 w-4" /> {b.status === 'PENDING' ? 'Release seats' : 'Request cancellation'}
                </Button>
              )}
            </div>
          </Card>
        ))}
      </div>

      <Dialog open={!!detail} onClose={() => setDetail(null)} title="Booking details" className="max-w-3xl">
        {detail && (
          <>
            <BookingDetail booking={detail} />
            {['CONFIRMED', 'COMPLETED', 'CANCELLATION_REQUESTED'].includes(detail.status) && (
              <div className="mt-6 flex justify-end"><DownloadTicketButton booking={detail} /></div>
            )}
          </>
        )}
      </Dialog>

      <Dialog
        open={!!cancelTarget}
        onClose={() => !busy && setCancelTarget(null)}
        title={cancelTarget?.status === 'PENDING' ? 'Release your seats?' : 'Request cancellation'}
        description={cancelTarget ? `${cancelTarget.trip.source} → ${cancelTarget.trip.destination} · PNR ${cancelTarget.pnr}` : undefined}
      >
        {cancelTarget?.status === 'CONFIRMED' && (
          <>
            <Alert tone="info">{refundText(cancelTarget)} {policy.length ? `Refund policy: ${policy.join('; ')}.` : ''} Our team reviews the request and processes the refund.</Alert>
            <label htmlFor="reason" className="mb-1.5 mt-4 block text-sm font-medium">Reason (optional)</label>
            <Textarea id="reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Tell us why you are cancelling" className="min-h-20" />
          </>
        )}
        {cancelTarget?.status === 'PENDING' && <p className="text-sm text-muted">This booking is not paid yet. Releasing frees your seats immediately.</p>}
        <div className="mt-5 flex justify-end gap-3">
          <Button variant="ghost" disabled={busy} onClick={() => setCancelTarget(null)}>Keep booking</Button>
          <Button variant="danger" loading={busy} onClick={confirmCancel}>{cancelTarget?.status === 'PENDING' ? 'Release seats' : 'Send request'}</Button>
        </div>
      </Dialog>
    </div>
  );
}
