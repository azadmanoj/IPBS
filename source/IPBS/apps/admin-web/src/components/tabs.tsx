import { cn } from '@/lib/utils';

export interface TabItem<T extends string> {
  id: T;
  label: string;
  count?: number;
}

/** Accessible tab strip (role=tablist). The caller renders the active panel. */
export function Tabs<T extends string>({ items, value, onChange, label }: { items: Array<TabItem<T>>; value: T; onChange: (id: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="mb-5 flex max-w-full gap-1 overflow-x-auto rounded-xl bg-white p-1 shadow-card ring-1 ring-line">
      {items.map((t) => (
        <button
          key={t.id}
          role="tab"
          id={`tab-${t.id}`}
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn('flex shrink-0 items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition', value === t.id ? 'bg-brand text-white shadow' : 'text-slate-600 hover:text-brand')}
        >
          {t.label}
          {t.count !== undefined && t.count > 0 && (
            <span className={cn('rounded-full px-1.5 text-[11px] font-bold', value === t.id ? 'bg-white/25 text-white' : 'bg-accent/20 text-amber-800')}>{t.count}</span>
          )}
        </button>
      ))}
    </div>
  );
}
