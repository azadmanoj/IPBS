import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { addDaysYmd, todayIst } from '@/lib/format';

export interface Range {
  from: string;
  to: string;
}

/** Last `days` days including today (business calendar). */
export const lastDays = (days: number): Range => ({ from: addDaysYmd(todayIst(), -(days - 1)), to: todayIst() });
export const thisMonth = (): Range => ({ from: `${todayIst().slice(0, 7)}-01`, to: todayIst() });

const PRESETS: Array<[string, () => Range]> = [['Today', () => lastDays(1)], ['7 days', () => lastDays(7)], ['30 days', () => lastDays(30)], ['90 days', () => lastDays(90)], ['This month', thisMonth]];

/** From / to inputs with quick presets. Invalid ranges (from after to) are blocked at the input level. */
export function DateRangeFilter({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    <div className="flex flex-wrap items-end gap-3" role="group" aria-label="Date range">
      <div>
        <label htmlFor="range-from" className="mb-1 block text-xs font-semibold text-muted">From</label>
        <Input id="range-from" type="date" className="h-10 w-40" max={value.to} value={value.from} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} />
      </div>
      <div>
        <label htmlFor="range-to" className="mb-1 block text-xs font-semibold text-muted">To</label>
        <Input id="range-to" type="date" className="h-10 w-40" min={value.from} value={value.to} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} />
      </div>
      <div className="flex flex-wrap gap-1.5">
        {PRESETS.map(([label, make]) => <Button key={label} size="sm" variant="outline" onClick={() => onChange(make())}>{label}</Button>)}
      </div>
    </div>
  );
}
