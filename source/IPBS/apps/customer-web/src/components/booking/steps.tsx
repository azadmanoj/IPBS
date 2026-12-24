import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

const steps = ['Select seats', 'Passenger details', 'Payment', 'Confirmation'];

export function BookingSteps({ current }: { current: 1 | 2 | 3 | 4 }) {
  return (
    <ol className="mx-auto flex max-w-3xl items-center" aria-label="Booking progress">
      {steps.map((label, i) => {
        const n = i + 1;
        const done = n < current;
        const active = n === current;
        return (
          <li key={label} className={cn('flex items-center', i < steps.length - 1 && 'flex-1')} aria-current={active ? 'step' : undefined}>
            <div className="flex flex-col items-center gap-1.5 sm:flex-row sm:gap-2">
              <span
                className={cn(
                  'grid h-8 w-8 shrink-0 place-items-center rounded-full text-sm font-bold transition-colors',
                  done ? 'bg-success text-white' : active ? 'bg-brand text-white' : 'bg-slate-200 text-slate-500',
                )}
              >
                {done ? <Check className="h-4 w-4" /> : n}
              </span>
              <span className={cn('hidden text-sm font-semibold sm:block', active ? 'text-brand' : 'text-muted')}>{label}</span>
            </div>
            {i < steps.length - 1 && <div className={cn('mx-2 h-0.5 flex-1 rounded sm:mx-3', done ? 'bg-success' : 'bg-slate-200')} />}
          </li>
        );
      })}
    </ol>
  );
}
