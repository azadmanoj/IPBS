import { Bus, Download, MapPin } from 'lucide-react';
import { useState } from 'react';
import { FareBreakdown } from '@/components/booking/fare';
import { Badge } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { busTypeLabel, formatDate, formatDateTime, formatINR, titleCase } from '@/lib/format';
import type { Booking, BookingStatus } from '@/lib/types';

export const statusMeta: Record<BookingStatus, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' | 'brand' }> = {
  CONFIRMED: { label: 'Confirmed', tone: 'success' },
  COMPLETED: { label: 'Completed', tone: 'neutral' },
  PENDING: { label: 'Payment pending', tone: 'warning' },
  CANCELLATION_REQUESTED: { label: 'Cancellation requested', tone: 'warning' },
  CANCELLED: { label: 'Cancelled', tone: 'danger' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
  FAILED: { label: 'Failed', tone: 'danger' },
};

export function StatusBadge({ status }: { status: BookingStatus }) {
  const m = statusMeta[status];
  return <Badge tone={m.tone}>{m.label}</Badge>;
}

export function DownloadTicketButton({ booking, size = 'md' }: { booking: Pick<Booking, 'id' | 'pnr'>; size?: 'sm' | 'md' }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="primary"
      size={size}
      loading={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await api.download(`/bookings/${booking.id}/ticket`, `IPBS-${booking.pnr}.pdf`);
        } catch (e) {
          toast.error(errorMessage(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Download className="h-4 w-4" /> Download ticket (PDF)
    </Button>
  );
}

/** Full booking details – shared by the confirmation page and the My Bookings dialog. */
export function BookingDetail({ booking: b, showQr = true }: { booking: Booking; showQr?: boolean }) {
  return (
    <div className="space-y-6">
      <div className="grid gap-6 md:grid-cols-[1fr_auto]">
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm text-muted">PNR</span>
            <span className="rounded-lg bg-brand px-3 py-1 font-mono text-lg font-bold tracking-widest text-white">{b.pnr}</span>
            <StatusBadge status={b.status} />
          </div>
          <div>
            <h3 className="font-display text-2xl font-extrabold text-brand">{b.trip.source} → {b.trip.destination}</h3>
            <p className="mt-1 flex items-center gap-2 text-sm text-muted">
              <Bus className="h-4 w-4" /> {b.trip.bus.name} ({b.trip.bus.registrationNumber}) · {busTypeLabel(b.trip.bus.busType, b.trip.bus.isAc)}
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-xl bg-slate-50 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Departure</p>
              <p className="font-bold">{formatDateTime(b.trip.departureTime)}</p>
              <p className="mt-3 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted"><MapPin className="h-3 w-3" /> Boarding point</p>
              <p className="font-semibold">{b.boardingPoint.name}</p>
              <p className="text-sm text-muted">{b.boardingPoint.address}</p>
              <p className="text-sm text-muted">Boarding at {formatDateTime(b.boardingPoint.time)}</p>
            </div>
            <div className="rounded-xl bg-slate-50 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Arrival</p>
              <p className="font-bold">{formatDateTime(b.trip.arrivalTime)}</p>
              <p className="mt-3 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted"><MapPin className="h-3 w-3" /> Dropping point</p>
              <p className="font-semibold">{b.droppingPoint.name}</p>
              <p className="text-sm text-muted">{b.droppingPoint.address}</p>
              <p className="text-sm text-muted">Dropping at {formatDateTime(b.droppingPoint.time)}</p>
            </div>
          </div>
        </div>
        {showQr && b.qrCode && (
          <div className="mx-auto text-center">
            <img src={b.qrCode} alt={`Ticket QR code for ${b.pnr}`} className="h-44 w-44 rounded-xl border border-line p-2" />
            <p className="mt-2 text-xs text-muted">Show at boarding</p>
          </div>
        )}
      </div>

      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full min-w-[460px] text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase tracking-wide text-muted">
            <tr><th className="px-4 py-2.5">Passenger</th><th>Age / Gender</th><th>Seat</th><th className="pr-4 text-right">Fare</th></tr>
          </thead>
          <tbody className="divide-y divide-line">
            {b.passengers.map((p) => (
              <tr key={p.id}>
                <td className="px-4 py-3 font-semibold">{p.name}</td>
                <td>{p.age} · {titleCase(p.gender)}</td>
                <td className="font-bold text-brand">{p.seatNumber}</td>
                <td className="pr-4 text-right">{formatINR(p.fare)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid gap-6 sm:grid-cols-2">
        <div>
          <h4 className="mb-3 text-sm font-bold uppercase tracking-wide text-muted">Fare details</h4>
          <FareBreakdown fare={b.fare} />
        </div>
        <div>
          <h4 className="mb-3 text-sm font-bold uppercase tracking-wide text-muted">Payment</h4>
          {b.payment ? (
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between gap-4"><dt className="text-muted">Status</dt><dd><Badge tone={b.payment.status === 'SUCCESS' ? 'success' : b.payment.status === 'REFUNDED' ? 'brand' : 'warning'}>{titleCase(b.payment.status)}</Badge></dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted">Method</dt><dd className="font-semibold">{b.payment.provider === 'mock' ? 'Mock payment (demo)' : 'Razorpay'}</dd></div>
              {b.payment.paymentId && <div className="flex justify-between gap-4"><dt className="text-muted">Payment ID</dt><dd className="break-all text-right font-mono text-xs">{b.payment.paymentId}</dd></div>}
              {b.payment.paidAt && <div className="flex justify-between gap-4"><dt className="text-muted">Paid on</dt><dd className="font-semibold">{formatDate(b.payment.paidAt)}</dd></div>}
              {b.refund && <div className="flex justify-between gap-4"><dt className="text-muted">Refund</dt><dd className="font-semibold text-success">{formatINR(b.refund.amount, { decimals: true })} ({titleCase(b.refund.status)})</dd></div>}
            </dl>
          ) : <p className="text-sm text-muted">No payment recorded.</p>}
          <h4 className="mb-2 mt-5 text-sm font-bold uppercase tracking-wide text-muted">Contact</h4>
          <p className="text-sm">{b.contact.name}<br />{b.contact.phone} · {b.contact.email}</p>
        </div>
      </div>

      {b.cancellationReason && (
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900"><b>Cancellation note:</b> {b.cancellationReason}</p>
      )}
    </div>
  );
}
