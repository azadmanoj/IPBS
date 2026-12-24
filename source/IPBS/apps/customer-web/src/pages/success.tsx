import { CheckCircle2, Ticket } from 'lucide-react';
import { useEffect } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { BookingDetail, DownloadTicketButton } from '@/components/booking/booking-detail';
import { BookingSteps } from '@/components/booking/steps';
import { Button } from '@/components/ui/button';
import { Card, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { api } from '@/lib/api';
import type { Booking } from '@/lib/types';
import { useAppDispatch, useAppSelector } from '@/store';
import { clearDraft } from '@/store/booking-slice';

export default function SuccessPage() {
  const [params] = useSearchParams();
  const draftId = useAppSelector((s) => s.booking.bookingId);
  const id = params.get('id') ?? draftId;
  const dispatch = useAppDispatch();
  const { data: b, loading, error, reload } = useAsync((signal) => (id ? api.get<Booking>(`/bookings/${id}`, undefined, signal) : Promise.resolve(null)), [id]);

  useEffect(() => {
    if (b?.status === 'CONFIRMED') dispatch(clearDraft());
  }, [b?.status, dispatch]);

  if (!id) return <Navigate to="/my-bookings" replace />;

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <BookingSteps current={4} />

      {error && <div className="mt-8"><ErrorState message={error} onRetry={reload} /></div>}
      {loading && !b && <Skeleton className="mt-8 h-96 rounded-card" />}

      {b && (
        <>
          <div className="mt-8 text-center">
            {b.status === 'CONFIRMED' ? (
              <>
                <span className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-green-100 text-success"><CheckCircle2 className="h-9 w-9" /></span>
                <h1 className="mt-4 text-3xl font-extrabold">Booking confirmed!</h1>
                <p className="mt-1 text-muted">A confirmation has been sent to {b.contact.email}. Have a pleasant journey.</p>
              </>
            ) : (
              <>
                <h1 className="text-3xl font-extrabold">Booking status: {b.status.toLowerCase().replace('_', ' ')}</h1>
                <p className="mt-1 text-muted">This booking is not confirmed. Visit My Bookings for details.</p>
              </>
            )}
          </div>

          <Card className="mt-8 p-5 sm:p-8">
            <BookingDetail booking={b} />
            <div className="mt-8 flex flex-wrap justify-center gap-3 border-t border-line pt-6">
              {['CONFIRMED', 'COMPLETED'].includes(b.status) && <DownloadTicketButton booking={b} size="md" />}
              <Button asChild variant="outline"><Link to="/my-bookings"><Ticket className="h-4 w-4" /> My bookings</Link></Button>
              <Button asChild variant="ghost"><Link to="/">Book another trip</Link></Button>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
