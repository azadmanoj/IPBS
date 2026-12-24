import { Ban, Lock, User, Users } from 'lucide-react';
import { useMemo } from 'react';
import { formatINR, seatTypeLabel } from '@/lib/format';
import type { Seat, SeatMap as SeatMapData } from '@/lib/types';
import { cn } from '@/lib/utils';

interface Props {
  map: SeatMapData;
  selectedIds: Set<string>;
  onToggle: (seat: Seat) => void;
}

function SeatTile({ seat, selected, onToggle }: { seat: Seat; selected: boolean; onToggle: (s: Seat) => void }) {
  const unavailable = seat.status === 'BOOKED' || seat.status === 'BLOCKED' || (seat.status === 'LOCKED' && !seat.heldByMe);
  const sleeper = seat.seatType !== 'SEATER';
  const double = seat.seatType === 'SLEEPER_DOUBLE';
  const stateLabel = selected ? 'selected' : seat.status === 'BOOKED' ? 'booked' : seat.status === 'BLOCKED' ? 'blocked' : unavailable ? 'held by another customer' : 'available';

  return (
    <button
      type="button"
      disabled={unavailable}
      aria-pressed={selected}
      aria-label={`Seat ${seat.seatNumber}, ${seatTypeLabel(seat.seatType)}, ${formatINR(seat.price)}, ${stateLabel}`}
      title={`${seat.seatNumber} · ${seatTypeLabel(seat.seatType)} · ${formatINR(seat.price)}${unavailable ? ` (${stateLabel})` : ''}`}
      onClick={() => onToggle(seat)}
      className={cn(
        'group relative flex flex-col items-center justify-center rounded-lg border-2 text-[11px] font-bold leading-tight transition-all duration-150',
        sleeper ? 'min-h-[76px] w-full' : 'min-h-[52px] w-full rounded-t-xl',
        double && 'ring-1 ring-accent/50',
        selected && 'border-brand bg-brand text-white shadow-md ring-2 ring-accent ring-offset-1 scale-[1.04]',
        !selected && !unavailable && 'border-brand/50 bg-white text-brand hover:border-brand hover:bg-brand-50 hover:-translate-y-0.5 cursor-pointer',
        seat.status === 'BOOKED' && 'cursor-not-allowed border-slate-300 bg-slate-200 text-slate-400',
        seat.status === 'BLOCKED' && 'cursor-not-allowed border-slate-400 bg-slate-300 text-slate-500 [background-image:repeating-linear-gradient(45deg,transparent,transparent_5px,rgb(100_116_139/0.25)_5px,rgb(100_116_139/0.25)_10px)]',
        seat.status === 'LOCKED' && !seat.heldByMe && 'cursor-not-allowed border-amber-400 bg-amber-100 text-amber-700',
      )}
    >
      {sleeper && <span aria-hidden className={cn('absolute left-1.5 right-1.5 top-1.5 h-2 rounded-full', selected ? 'bg-white/40' : 'bg-current opacity-20')} />}
      <span className="mt-1 flex items-center gap-0.5">
        {double && <Users className="h-3 w-3" />}
        {seat.status === 'BOOKED' && <User className="h-3 w-3" />}
        {seat.status === 'BLOCKED' && <Ban className="h-3 w-3" />}
        {seat.status === 'LOCKED' && !seat.heldByMe && <Lock className="h-3 w-3" />}
        {seat.seatNumber}
      </span>
      <span className={cn('text-[10px] font-semibold', selected ? 'text-white/90' : 'opacity-80')}>{formatINR(seat.price)}</span>
    </button>
  );
}

export function SeatLegend() {
  const items = [
    ['border-2 border-brand/50 bg-white', 'Available'],
    ['border-2 border-brand bg-brand', 'Selected'],
    ['border-2 border-slate-300 bg-slate-200', 'Booked'],
    ['border-2 border-amber-400 bg-amber-100', 'Held by others'],
    ['border-2 border-slate-400 bg-slate-300', 'Blocked'],
  ];
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-2 text-xs font-medium text-slate-600" aria-label="Seat legend">
      {items.map(([cls, label]) => (
        <li key={label} className="flex items-center gap-2">
          <span className={cn('h-4 w-4 rounded', cls)} /> {label}
        </li>
      ))}
    </ul>
  );
}

export function SeatMap({ map, selectedIds, onToggle }: Props) {
  // Columns that never hold a seat render as a narrow aisle.
  const template = useMemo(() => {
    const used = new Set(map.decks.flatMap((d) => d.seats.map((s) => s.colIndex)));
    return Array.from({ length: map.layout.columns }, (_, c) => (used.has(c) ? 'minmax(0,1fr)' : '1.1rem')).join(' ');
  }, [map]);

  return (
    <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-2">
      {map.decks.map((deck) => (
        <div key={deck.deck} className="rounded-2xl border border-line bg-slate-50/70 p-4">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-sm font-bold uppercase tracking-wider text-brand">
              {map.decks.length > 1 ? `${deck.deck === 'LOWER' ? 'Lower' : 'Upper'} deck` : 'Seats'}
            </h3>
            <span className="flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-[11px] font-semibold text-muted ring-1 ring-line">
              <span aria-hidden>🛞</span> Driver
            </span>
          </div>
          <div className="grid gap-2" style={{ gridTemplateColumns: template }}>
            {deck.seats.map((seat) => (
              <div key={seat.id} style={{ gridColumnStart: seat.colIndex + 1, gridRowStart: seat.rowIndex + 1 }}>
                <SeatTile seat={seat} selected={selectedIds.has(seat.id)} onToggle={onToggle} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
