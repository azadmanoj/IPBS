import { cn } from '@/lib/utils';
import type { LayoutSeat } from '@/types/api';

const cellStyle = (t: LayoutSeat['seatType']) =>
  t === 'SEATER' ? 'border-brand/50 bg-white text-brand' : t === 'SLEEPER_SINGLE' ? 'border-brand bg-brand-50 text-brand' : 'border-accent bg-amber-50 text-amber-800';

/** Read-only visual preview of a seat layout (all decks). */
export function LayoutPreview({ seats, rows, columns, onCell, className }: { seats: LayoutSeat[]; rows: number; columns: number; onCell?: (deck: 'LOWER' | 'UPPER', r: number, c: number) => void; className?: string }) {
  const decks = (['LOWER', 'UPPER'] as const).filter((d) => seats.some((s) => s.deck === d) || (onCell && d === 'LOWER'));
  const shown = onCell ? (['LOWER', 'UPPER'] as const) : decks;
  return (
    <div className={cn('grid gap-4 sm:grid-cols-2', className)}>
      {shown.map((deck) => (
        <div key={deck} className="rounded-xl border border-line bg-slate-50/70 p-3">
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-brand">{deck === 'LOWER' ? 'Lower deck' : 'Upper deck'}</p>
          <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {Array.from({ length: rows * columns }, (_, i) => {
              const r = Math.floor(i / columns);
              const c = i % columns;
              const seat = seats.find((s) => s.deck === deck && s.rowIndex === r && s.colIndex === c);
              const common = 'flex h-11 items-center justify-center rounded-md border-2 text-[10px] font-bold';
              if (!onCell) return seat ? <div key={i} className={cn(common, cellStyle(seat.seatType))} title={seat.seatType}>{seat.seatNumber}</div> : <div key={i} />;
              return (
                <button key={i} type="button" onClick={() => onCell(deck, r, c)} aria-label={`${deck} row ${r + 1} column ${c + 1}${seat ? `, seat ${seat.seatNumber}` : ', empty'}`}
                  className={cn(common, 'transition hover:scale-105', seat ? cellStyle(seat.seatType) : 'border-dashed border-slate-300 text-slate-300 hover:border-brand hover:text-brand')}>
                  {seat ? seat.seatNumber : '+'}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
