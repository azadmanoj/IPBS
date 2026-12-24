import { ArrowLeft, Ban, Lock, LockOpen } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { PageHeader, ProgressBar } from '@/components/admin-ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { api, errorMessage } from '@/lib/api';
import { fmtDateTime, money, titleCase } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { SeatMapData, TripSeat } from '@/types/api';

const statusStyle: Record<string, string> = {
  AVAILABLE: 'border-brand/40 bg-white text-brand hover:border-brand hover:bg-brand-50 cursor-pointer',
  BOOKED: 'border-slate-300 bg-slate-200 text-slate-500 cursor-default',
  LOCKED: 'border-amber-400 bg-amber-100 text-amber-800 cursor-default',
  RESERVED: 'border-violet-400 bg-violet-100 text-violet-800 cursor-pointer',
  BLOCKED: 'border-slate-500 bg-slate-400 text-white cursor-pointer [background-image:repeating-linear-gradient(45deg,transparent,transparent_5px,rgb(255_255_255/0.2)_5px,rgb(255_255_255/0.2)_10px)]',
};

export default function TripSeatsPage() {
  const { tripId = '' } = useParams();
  const { data: map, loading, error, reload } = useAsync((s) => api.get<SeatMapData>(`/admin/trips/${tripId}/seats`, undefined, s), [tripId]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState('');
  const [reservedFor, setReservedFor] = useState('');
  const [until, setUntil] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const seats = useMemo(() => map?.decks.flatMap((d) => d.seats) ?? [], [map]);
  const chosen = seats.filter((s) => selected.has(s.id));
  const canBlock = chosen.length > 0 && chosen.every((s) => s.status === 'AVAILABLE');
  const canRelease = chosen.length > 0 && chosen.every((s) => s.status === 'BLOCKED');
  const canUnreserve = chosen.length > 0 && chosen.every((s) => s.status === 'RESERVED');
  const canReserve = canBlock && reservedFor.trim().length >= 2;

  const template = useMemo(() => {
    if (!map) return '';
    const used = new Set(seats.map((s) => s.colIndex));
    return Array.from({ length: map.layout.columns }, (_, c) => (used.has(c) ? 'minmax(0,1fr)' : '1rem')).join(' ');
  }, [map, seats]);

  const toggle = (s: TripSeat) => {
    if (s.status === 'BOOKED' || s.status === 'LOCKED') return;
    setSelected((cur) => {
      const n = new Set(cur);
      n.has(s.id) ? n.delete(s.id) : n.add(s.id);
      return n;
    });
  };

  const act = async (kind: 'block' | 'release' | 'reserve' | 'unreserve') => {
    setBusy(true);
    try {
      await api.post(`/admin/trips/${tripId}/seats/${kind}`, { seatIds: [...selected], ...(kind === 'block' ? { reason: reason.trim() || undefined } : {}), ...(kind === 'reserve' ? { reservedFor: reservedFor.trim(), until: until ? new Date(until).toISOString() : undefined } : {}) });
      toast.success({ block: `${selected.size} seat(s) blocked.`, release: `${selected.size} seat(s) released.`, reserve: `${selected.size} seat(s) reserved for ${reservedFor.trim()}.`, unreserve: `${selected.size} seat(s) un-reserved.` }[kind]);
      if (kind === 'reserve') { setReservedFor(''); setUntil(''); }
      setSelected(new Set());
      setReason('');
      reload();
    } catch (e) {
      toast.error(errorMessage(e));
      reload();
    } finally {
      setBusy(false);
    }
  };

  const occupancy = map ? ((map.summary.booked + map.summary.locked) / Math.max(1, map.summary.total - map.summary.blocked)) * 100 : 0;

  return (
    <>
      <PageHeader
        title="Seat management"
        description={map ? `${map.route.source} → ${map.route.destination} · ${fmtDateTime(map.departureTime)} · ${map.busName}` : undefined}
        actions={<Button asChild variant="outline"><Link to="/trips"><ArrowLeft className="h-4 w-4" /> Trips</Link></Button>}
      />
      {error && <ErrorState message={error} onRetry={reload} />}
      {loading && !map && <Skeleton className="h-96 rounded-card" />}
      {map && (
        <div className="grid gap-6 xl:grid-cols-[1fr_340px]">
          <Card className="p-5">
            <ul className="mb-5 flex flex-wrap gap-x-5 gap-y-2 text-xs font-medium text-slate-600">
              {[['border-brand/40 bg-white', 'Available'], ['border-slate-300 bg-slate-200', 'Booked'], ['border-amber-400 bg-amber-100', 'Held (customer checkout)'], ['border-violet-400 bg-violet-100', 'Reserved (staff sale only)'], ['border-slate-500 bg-slate-400', 'Blocked'], ['border-brand bg-brand', 'Selected']].map(([c, l]) => <li key={l} className="flex items-center gap-2"><span className={cn('h-4 w-4 rounded border-2', c)} />{l}</li>)}
            </ul>
            <div className="grid gap-6 md:grid-cols-2">
              {map.decks.map((deck) => (
                <div key={deck.deck} className="rounded-2xl border border-line bg-slate-50/70 p-4">
                  <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-brand">{map.decks.length > 1 ? `${titleCase(deck.deck)} deck` : 'Seats'}</h3>
                  <div className="grid gap-2" style={{ gridTemplateColumns: template }}>
                    {deck.seats.map((s) => {
                      const sel = selected.has(s.id);
                      const sleeper = s.seatType !== 'SEATER';
                      const tip = s.passenger ? `${s.passenger.name} (${s.passenger.age}, ${titleCase(s.passenger.gender)}) · PNR ${s.passenger.pnr}` : s.status === 'RESERVED' ? `Reserved for ${s.reservedFor ?? ''}${s.reservedUntil ? ` until ${fmtDateTime(s.reservedUntil)}` : ''}` : s.status === 'BLOCKED' ? `Blocked: ${s.blockReason ?? ''}` : `${titleCase(s.seatType)} · ${money(s.price)}`;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          title={`${s.seatNumber} · ${tip}`}
                          aria-label={`Seat ${s.seatNumber}, ${s.status.toLowerCase()}${s.passenger ? `, ${s.passenger.name}` : ''}`}
                          aria-pressed={sel}
                          onClick={() => toggle(s)}
                          style={{ gridColumnStart: s.colIndex + 1, gridRowStart: s.rowIndex + 1 }}
                          className={cn('flex flex-col items-center justify-center rounded-lg border-2 px-1 text-[11px] font-bold leading-tight transition', sleeper ? 'min-h-[72px]' : 'min-h-[50px]', statusStyle[s.status], sel && 'border-brand bg-brand text-white ring-2 ring-accent ring-offset-1')}
                        >
                          <span className="flex items-center gap-0.5">{s.status === 'BLOCKED' && <Ban className="h-3 w-3" />}{s.status === 'LOCKED' && <Lock className="h-3 w-3" />}{s.seatNumber}</span>
                          <span className="max-w-full truncate text-[10px] font-medium opacity-80">{s.passenger ? s.passenger.name.split(' ')[0] : s.status === 'RESERVED' ? (s.reservedFor ?? 'Reserved').slice(0, 8) : money(s.price)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          <div className="space-y-6">
            <Card className="p-5">
              <h2 className="text-lg font-bold">Occupancy</h2>
              <p className="mt-2 text-3xl font-extrabold text-brand">{Math.round(occupancy)}%</p>
              <ProgressBar value={occupancy} className="mt-2" />
              <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                {([['Available', map.summary.available], ['Booked', map.summary.booked], ['Held', map.summary.locked], ['Blocked', map.summary.blocked], ['Reserved', map.summary.reserved ?? 0]] as const).map(([l, v]) => <div key={l} className="rounded-xl bg-slate-50 p-3"><dt className="text-xs text-muted">{l}</dt><dd className="text-xl font-extrabold">{v}</dd></div>)}
              </dl>
            </Card>
            <Card className="p-5">
              <h2 className="text-lg font-bold">Block / release seats</h2>
              <p className="mt-1 text-sm text-muted">Select seats on the map. Booked and held seats can't be changed.</p>
              <p className="mt-3 text-sm font-semibold">{chosen.length ? `Selected: ${chosen.map((s) => s.seatNumber).join(', ')}` : 'No seats selected'}</p>
              <Input className="mt-3" placeholder="Reason (e.g. staff seat)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={120} aria-label="Block reason" />
              <div className="mt-3 flex gap-2">
                <Button className="flex-1" variant="danger" disabled={!canBlock} loading={busy} onClick={() => act('block')}><Lock className="h-4 w-4" /> Block</Button>
                <Button className="flex-1" variant="outline" disabled={!canRelease || busy} onClick={() => act('release')}><LockOpen className="h-4 w-4" /> Release</Button>
              </div>
              <div className="mt-5 border-t border-line pt-4">
                <h3 className="font-bold">Reserve for an agent or party</h3>
                <p className="mt-1 text-xs text-muted">Reserved seats are hidden from online sale. Counter and agent bookings can still sell them.</p>
                <Input className="mt-2" placeholder="Reserved for (e.g. Mehta Travels)" value={reservedFor} onChange={(e) => setReservedFor(e.target.value)} maxLength={80} aria-label="Reserved for" />
                <Input className="mt-2" type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} aria-label="Reservation expires (optional)" />
                <p className="mt-1 text-xs text-muted">Expiry is optional; without it the hold lasts until released or sold.</p>
                <div className="mt-3 flex gap-2">
                  <Button className="flex-1" disabled={!canReserve || busy} onClick={() => act('reserve')}>Reserve</Button>
                  <Button className="flex-1" variant="outline" disabled={!canUnreserve || busy} onClick={() => act('unreserve')}>Un-reserve</Button>
                </div>
              </div>
              {chosen.length > 0 && !canBlock && !canRelease && !canUnreserve && <p className="mt-2 text-xs text-danger">Select only available seats to block or reserve, only blocked seats to release, or only reserved seats to un-reserve.</p>}
              {chosen.length > 0 && <Button size="sm" variant="ghost" className="mt-2" onClick={() => setSelected(new Set())}>Clear selection</Button>}
            </Card>
          </div>
        </div>
      )}
    </>
  );
}
