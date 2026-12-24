import { ArrowRight, Clock } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { BookingSteps } from '@/components/booking/steps';
import { SeatLegend, SeatMap } from '@/components/seats/seat-map';
import { Button } from '@/components/ui/button';
import { Alert, Card, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { api, ApiError, errorMessage } from '@/lib/api';
import { busTypeLabel, formatDate, formatINR, formatTime, seatTypeLabel } from '@/lib/format';
import type { Seat, SeatMap as SeatMapData, TripSummary } from '@/lib/types';
import { usePublicConfig } from '@/lib/runtime-config';
import { useAppDispatch, useAppSelector } from '@/store';
import { setSelection } from '@/store/booking-slice';


export default function SeatSelectionPage() {
  const { tripId = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const toast = useToast();
  const MAX_SEATS = usePublicConfig()?.['booking.max_seats_per_booking'] ?? Number.POSITIVE_INFINITY;
  const user = useAppSelector((s) => s.auth.user);
  const draft = useAppSelector((s) => s.booking);

  const trip = useAsync((signal) => api.get<TripSummary>(`/trips/${tripId}`, undefined, signal), [tripId]);
  const mapState = useAsync((signal) => api.get<SeatMapData>(`/trips/${tripId}/seats`, undefined, signal), [tripId, user?.id]);

  const [selected, setSelected] = useState<Seat[]>([]);
  const [busy, setBusy] = useState(false);
  const initialised = useRef(false);
  const map = mapState.data;

  const allSeats = useMemo(() => map?.decks.flatMap((d) => d.seats) ?? [], [map]);

  // Restore: seats this user already holds + a pre-login draft selection for this trip.
  useEffect(() => {
    if (!map || initialised.current) return;
    initialised.current = true;
    const draftIds = new Set(draft.tripId === tripId ? draft.seats.map((s) => s.id) : []);
    setSelected(allSeats.filter((s) => (s.heldByMe || draftIds.has(s.id)) && (s.status === 'AVAILABLE' || s.heldByMe)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map]);

  // Refresh availability every 15s so other customers' holds/bookings show up.
  useEffect(() => {
    const id = setInterval(() => mapState.reload(), 15000);
    return () => clearInterval(id);
  }, [mapState.reload]);

  // Drop selected seats that someone else took meanwhile.
  useEffect(() => {
    if (!map || !initialised.current) return;
    const lost = selected.filter((s) => {
      const fresh = allSeats.find((x) => x.id === s.id);
      return !fresh || fresh.status === 'BOOKED' || fresh.status === 'BLOCKED' || (fresh.status === 'LOCKED' && !fresh.heldByMe);
    });
    if (lost.length) {
      setSelected((cur) => cur.filter((s) => !lost.some((l) => l.id === s.id)));
      toast.error(`Seat ${lost.map((l) => l.seatNumber).join(', ')} was just taken by another customer.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allSeats]);

  const selectedIds = useMemo(() => new Set(selected.map((s) => s.id)), [selected]);
  const total = selected.reduce((sum, s) => sum + s.price, 0);

  const toggle = (seat: Seat) => {
    if (selectedIds.has(seat.id)) return setSelected((cur) => cur.filter((s) => s.id !== seat.id));
    if (selected.length >= MAX_SEATS) return toast.error(`You can select up to ${MAX_SEATS} seats per booking.`);
    setSelected((cur) => [...cur, seat]);
  };

  const proceed = async () => {
    if (!selected.length || !map) return;
    const seats = selected.map((s) => ({ id: s.id, seatNumber: s.seatNumber, seatType: s.seatType, deck: s.deck, price: s.price }));
    if (!user) {
      dispatch(setSelection({ tripId, seats, lockExpiresAt: null }));
      toast.info('Please sign in to hold your seats.');
      navigate(`/login?redirect=${encodeURIComponent(location.pathname + location.search)}`);
      return;
    }
    setBusy(true);
    try {
      const lock = await api.post<{ lockExpiresAt: string }>(`/trips/${tripId}/seats/lock`, { seatIds: seats.map((s) => s.id) });
      dispatch(setSelection({ tripId, seats, lockExpiresAt: lock.lockExpiresAt }));
      navigate('/booking/passengers');
    } catch (e) {
      toast.error(errorMessage(e));
      if (e instanceof ApiError && e.code === 'SEAT_UNAVAILABLE') {
        const gone = (e.details as { unavailable?: string[] } | undefined)?.unavailable ?? [];
        setSelected((cur) => cur.filter((s) => !gone.includes(s.seatNumber)));
      }
      mapState.reload();
    } finally {
      setBusy(false);
    }
  };

  const t = trip.data;
  const back = new URLSearchParams(location.search);
  const backLink = back.get('from') ? `/buses${location.search}` : '/';

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <BookingSteps current={1} />

      {(trip.error || mapState.error) && !map && (
        <div className="mt-8"><ErrorState message={trip.error ?? mapState.error ?? ''} onRetry={() => { trip.reload(); mapState.reload(); }} /></div>
      )}

      <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_360px]">
        <Card className="p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl font-extrabold">Choose your seats</h1>
              {t ? (
                <p className="mt-1 text-sm text-muted">
                  {t.bus.name} · {busTypeLabel(t.bus.busType, t.bus.isAc)}
                </p>
              ) : (
                <Skeleton className="mt-2 h-4 w-56" />
              )}
            </div>
            <Button asChild variant="ghost" size="sm"><Link to={backLink}>← Back to buses</Link></Button>
          </div>

          <div className="mb-5"><SeatLegend /></div>

          {mapState.loading && !map ? (
            <div className="grid gap-6 md:grid-cols-2">{[0, 1].map((i) => <Skeleton key={i} className="h-[430px] rounded-2xl" />)}</div>
          ) : map ? (
            <SeatMap map={map} selectedIds={selectedIds} onToggle={toggle} />
          ) : null}
        </Card>

        <aside>
          <Card className="sticky top-24 p-5 sm:p-6">
            {t ? (
              <div className="mb-4 rounded-xl bg-brand-50 p-4">
                <p className="font-bold text-brand">{t.route.source} → {t.route.destination}</p>
                <p className="mt-1 flex items-center gap-1.5 text-sm text-slate-600">
                  <Clock className="h-4 w-4" /> {formatDate(t.departureTime)} · {formatTime(t.departureTime)}
                </p>
              </div>
            ) : (
              <Skeleton className="mb-4 h-20" />
            )}

            <h2 className="text-lg font-bold">Selected seats</h2>
            {selected.length === 0 ? (
              <p className="mt-2 text-sm text-muted">Tap an available seat to select it.{Number.isFinite(MAX_SEATS) ? ` You can choose up to ${MAX_SEATS}.` : ''}</p>
            ) : (
              <ul className="mt-3 divide-y divide-line">
                {selected.map((s) => (
                  <li key={s.id} className="flex items-center justify-between py-2.5 text-sm">
                    <span>
                      <b className="text-brand">{s.seatNumber}</b>
                      <span className="ml-2 text-muted">{seatTypeLabel(s.seatType)}</span>
                    </span>
                    <span className="flex items-center gap-3">
                      <b>{formatINR(s.price)}</b>
                      <button onClick={() => toggle(s)} aria-label={`Remove seat ${s.seatNumber}`} className="text-xs font-semibold text-danger hover:underline">Remove</button>
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-4 flex items-center justify-between border-t border-dashed border-line pt-4">
              <span className="font-semibold text-muted">Total (before taxes)</span>
              <span className="text-2xl font-extrabold text-brand">{formatINR(total)}</span>
            </div>
            <p className="mt-1 text-xs text-muted">Taxes and fees are added on the next step.</p>

            {map && <Alert tone="info" className="mt-4">Seats are held for <b>{map.lockMinutes} minutes</b> after you continue.</Alert>}

            <Button size="lg" variant="accent" className="mt-4 w-full" disabled={!selected.length} loading={busy} onClick={proceed}>
              {user ? 'Continue' : 'Sign in to continue'} <ArrowRight className="h-4 w-4" />
            </Button>
          </Card>
        </aside>
      </div>
    </div>
  );
}
