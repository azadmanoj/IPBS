import { CheckCircle2, CreditCard, FlaskConical, ShieldCheck, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { FareBreakdown, HoldTimer } from '@/components/booking/fare';
import { BookingSteps } from '@/components/booking/steps';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Card, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync, useCountdown } from '@/hooks/use-async';
import { api, ApiError, errorMessage } from '@/lib/api';
import { busTypeLabel, formatDate, formatDateTime, formatINR, formatTime } from '@/lib/format';
import type { Booking, PaymentOrder } from '@/lib/types';
import { useAppDispatch, useAppSelector } from '@/store';
import { clearDraft } from '@/store/booking-slice';

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void; on: (event: string, cb: (r: any) => void) => void };
  }
}

function loadRazorpayScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (window.Razorpay) return resolve(true);
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.body.appendChild(s);
  });
}

export default function PaymentPage() {
  const bookingId = useAppSelector((s) => s.booking.bookingId);
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const toast = useToast();

  const booking = useAsync((signal) => (bookingId ? api.get<Booking>(`/bookings/${bookingId}`, undefined, signal) : Promise.resolve(null)), [bookingId]);
  const config = useAsync((signal) => api.get<{ mode: 'mock' | 'razorpay'; keyId: string | null }>('/payments/config', undefined, signal), []);
  const { expired } = useCountdown(booking.data?.lockExpiresAt);

  const [order, setOrder] = useState<PaymentOrder | null>(null);
  const [mockOpen, setMockOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  const b = booking.data;

  useEffect(() => {
    if (b?.status === 'CONFIRMED') navigate(`/booking/success?id=${bookingId}`, { replace: true });
  }, [b?.status, navigate]);

  if (!bookingId) return <Navigate to="/" replace />;

  const done = () => {
    navigate(`/booking/success?id=${bookingId}`, { replace: true });
  };

  const handleApiError = (e: unknown) => {
    const msg = errorMessage(e);
    setFailure(msg);
    toast.error(msg);
    if (e instanceof ApiError && e.code === 'BOOKING_EXPIRED') booking.reload();
  };

  const startPayment = async () => {
    if (!b) return;
    setBusy(true);
    setFailure('');
    try {
      const o = await api.post<PaymentOrder>('/payments/orders', { bookingId: b.id });
      setOrder(o);
      if (o.mode === 'mock') {
        setMockOpen(true);
      } else {
        await openRazorpay(o, b);
      }
    } catch (e) {
      handleApiError(e);
    } finally {
      setBusy(false);
    }
  };

  const openRazorpay = async (o: PaymentOrder, bk: Booking) => {
    if (!(await loadRazorpayScript()) || !window.Razorpay) throw new Error('Could not load the payment gateway. Check your connection.');
    const rzp = new window.Razorpay({
      key: o.keyId,
      amount: o.amount,
      currency: o.currency,
      order_id: o.orderId,
      name: 'IPBS – Indore Pune Bus Service',
      description: `Booking ${bk.pnr}`,
      prefill: { name: bk.contact.name, email: bk.contact.email, contact: bk.contact.phone },
      theme: { color: '#123B63' },
      handler: async (res: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
        try {
          // The booking is confirmed only after the backend verifies this signature.
          await api.post('/payments/verify', {
            razorpayOrderId: res.razorpay_order_id,
            razorpayPaymentId: res.razorpay_payment_id,
            razorpaySignature: res.razorpay_signature,
          });
          done();
        } catch (e) {
          handleApiError(e);
        }
      },
      modal: { ondismiss: () => setBusy(false) },
    });
    rzp.on('payment.failed', (r: { error?: { description?: string } }) => {
      const reason = r.error?.description ?? 'Payment failed';
      void api.post('/payments/failure', { razorpayOrderId: o.orderId, reason }).catch(() => undefined);
      setFailure(`${reason}. You can try again before the seat hold expires.`);
    });
    rzp.open();
  };

  const completeMock = async (outcome: 'success' | 'failure') => {
    if (!order) return;
    setBusy(true);
    try {
      const res = await api.post<{ status: string }>('/payments/mock/complete', { orderId: order.orderId, outcome });
      setMockOpen(false);
      if (outcome === 'failure' || res.status === 'FAILED') {
        setFailure('The mock payment was declined. No money was charged – you can try again before the hold expires.');
      } else {
        toast.success('Payment successful!');
        done();
      }
    } catch (e) {
      setMockOpen(false);
      handleApiError(e);
    } finally {
      setBusy(false);
    }
  };

  const releaseSeats = async () => {
    if (!b) return;
    try {
      await api.post(`/bookings/${b.id}/cancel`, { reason: 'Cancelled before payment' });
      dispatch(clearDraft());
      toast.info('Your seats have been released.');
      navigate('/');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const unavailable = b && b.status !== 'PENDING' && b.status !== 'CONFIRMED';
  const mode = config.data?.mode;

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <BookingSteps current={3} />
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">Review & pay</h1>
        {b?.status === 'PENDING' && <HoldTimer expiresAt={b.lockExpiresAt} label="Complete payment within" />}
      </div>

      {mode === 'mock' && (
        <Alert tone="info" className="mt-4 flex items-start gap-2">
          <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" />
          <span><b>Mock payment mode (local testing).</b> No real money is charged. You will be able to simulate a successful or failed payment.</span>
        </Alert>
      )}

      {booking.error && <div className="mt-6"><ErrorState message={booking.error} onRetry={booking.reload} /></div>}

      {unavailable && (
        <Alert tone="danger" className="mt-6">
          This booking is {b!.status.toLowerCase().replace('_', ' ')} and can no longer be paid for. <Link className="font-bold underline" to="/" onClick={() => dispatch(clearDraft())}>Start a new search</Link>.
        </Alert>
      )}
      {b?.status === 'PENDING' && expired && (
        <Alert tone="danger" className="mt-6">
          Your seat hold has expired. <Link className="font-bold underline" to={`/bus/${b.trip.id}/seats`} onClick={() => dispatch(clearDraft())}>Select seats again</Link>.
        </Alert>
      )}
      {failure && (
        <Alert tone="danger" className="mt-6 flex items-start gap-2">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" /> <span>{failure}</span>
        </Alert>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_380px]">
        <div className="space-y-6">
          {!b ? <Skeleton className="h-72 rounded-card" /> : (
            <>
              <Card className="p-5 sm:p-6">
                <h2 className="text-lg font-bold">Journey</h2>
                <div className="mt-4 grid gap-5 sm:grid-cols-2">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted">Route</p>
                    <p className="font-bold text-brand">{b.trip.source} → {b.trip.destination}</p>
                    <p className="text-sm text-muted">{formatDate(b.trip.departureTime)}</p>
                    <p className="mt-1 text-sm">{b.trip.bus.name} · {busTypeLabel(b.trip.bus.busType, b.trip.bus.isAc)}</p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted">Seats</p>
                    <div className="mt-1 flex flex-wrap gap-2">
                      {b.passengers.map((p) => <span key={p.id} className="rounded-lg bg-brand-50 px-2.5 py-1 text-sm font-bold text-brand">{p.seatNumber}</span>)}
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted">Boarding</p>
                    <p className="font-semibold">{b.boardingPoint.name}</p>
                    <p className="text-sm text-muted">{formatDateTime(b.boardingPoint.time)}</p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted">Dropping</p>
                    <p className="font-semibold">{b.droppingPoint.name}</p>
                    <p className="text-sm text-muted">{formatDateTime(b.droppingPoint.time)}</p>
                  </div>
                </div>
              </Card>

              <Card className="overflow-hidden">
                <h2 className="p-5 pb-3 text-lg font-bold sm:px-6">Passengers</h2>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[480px] text-left text-sm">
                    <thead className="bg-slate-50 text-xs uppercase tracking-wide text-muted">
                      <tr><th className="px-5 py-2.5 sm:px-6">Name</th><th>Age / Gender</th><th>Seat</th><th className="pr-5 text-right sm:pr-6">Fare</th></tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {b.passengers.map((p) => (
                        <tr key={p.id}>
                          <td className="px-5 py-3 font-semibold sm:px-6">{p.name}</td>
                          <td>{p.age} · {p.gender.charAt(0) + p.gender.slice(1).toLowerCase()}</td>
                          <td className="font-bold text-brand">{p.seatNumber}</td>
                          <td className="pr-5 text-right sm:pr-6">{formatINR(p.fare)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="border-t border-line px-5 py-3 text-sm text-muted sm:px-6">
                  Ticket will be sent to <b className="text-ink">{b.contact.email}</b> · {b.contact.phone}
                </p>
              </Card>
            </>
          )}
        </div>

        <aside>
          <Card className="sticky top-24 p-5 sm:p-6">
            <h2 className="text-lg font-bold">Payment summary</h2>
            <p className="mt-1 text-xs text-muted">PNR {b?.pnr ?? '…'}</p>
            <div className="mt-5">{b ? <FareBreakdown fare={b.fare} /> : <Skeleton className="h-32" />}</div>
            <Button size="lg" variant="accent" className="mt-6 w-full" loading={busy && !mockOpen} disabled={!b || b.status !== 'PENDING' || expired || !config.data} onClick={startPayment}>
              <CreditCard className="h-4 w-4" /> {failure && order ? 'Retry payment' : `Pay ${b ? formatINR(b.fare.totalAmount, { decimals: true }) : ''}`}
            </Button>
            <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-muted"><ShieldCheck className="h-3.5 w-3.5" /> Amount and payment are verified securely on our server.</p>
            {b?.status === 'PENDING' && (
              <button className="mt-4 w-full text-center text-sm font-semibold text-danger hover:underline" onClick={releaseSeats}>Cancel & release seats</button>
            )}
          </Card>
        </aside>
      </div>

      <Dialog open={mockOpen} onClose={() => !busy && setMockOpen(false)} title="Mock payment gateway" description="Local development only – this simulates the Razorpay checkout.">
        <div className="rounded-xl border border-dashed border-accent bg-amber-50 p-4 text-center">
          <p className="text-sm text-amber-900">Order <code className="font-mono text-xs">{order?.orderId}</code></p>
          <p className="mt-1 text-3xl font-extrabold text-brand">{order ? formatINR(order.amount / 100, { decimals: true }) : ''}</p>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <Button variant="primary" loading={busy} onClick={() => completeMock('success')}><CheckCircle2 className="h-4 w-4" /> Pay successfully</Button>
          <Button variant="outline" disabled={busy} onClick={() => completeMock('failure')}><XCircle className="h-4 w-4" /> Simulate failure</Button>
        </div>
        <p className="mt-4 text-center text-xs text-muted">Departure {b ? formatTime(b.trip.departureTime) : ''} · {b?.trip.source} → {b?.trip.destination}</p>
      </Dialog>
    </div>
  );
}
