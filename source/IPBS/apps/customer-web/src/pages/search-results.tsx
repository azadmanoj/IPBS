import { ChevronLeft, ChevronRight, SlidersHorizontal, SearchX } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { SearchForm } from '@/components/booking/search-form';
import { TripCard } from '@/components/booking/trip-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { api } from '@/lib/api';
import { formatDate, istDate } from '@/lib/format';
import type { TripSummary } from '@/lib/types';
import { runtime, usePublicConfig } from '@/lib/runtime-config';
import { cn } from '@/lib/utils';

const sorts = [
  { id: 'departure', label: 'Earliest departure' },
  { id: 'price', label: 'Lowest price' },
  { id: 'duration', label: 'Shortest duration' },
];

const hourLabel = (h: number) => { const x = h % 24; return `${x % 12 === 0 ? 12 : x % 12} ${x < 12 ? 'AM' : 'PM'}`; };

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn('rounded-full border px-3.5 py-1.5 text-sm font-semibold transition', active ? 'border-brand bg-brand text-white' : 'border-line bg-white text-slate-700 hover:border-brand/40')}
    >
      {children}
    </button>
  );
}

export default function SearchResultsPage() {
  const [params, setParams] = useSearchParams();
  const from = params.get('from') ?? 'Indore';
  const to = params.get('to') ?? 'Pune';
  const date = params.get('date') ?? istDate(1);
  const ac = params.get('ac') ?? 'all';
  const type = params.get('type') ?? 'all';
  const slotList = useMemo(() => (params.get('slots') ?? '').split(',').filter(Boolean), [params]);
  const minPrice = params.get('min') ?? '';
  const maxPrice = params.get('max') ?? '';
  const sort = params.get('sort') ?? 'departure';
  const [filtersOpen, setFiltersOpen] = useState(false);
  const slots = (usePublicConfig()?.['platform.search_departure_slots'] ?? []).map((sl) => ({ id: sl.id, label: sl.label, hint: `${hourLabel(sl.fromHour)} – ${hourLabel(sl.toHour)}` }));

  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '' || v === 'all') next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  const { data, loading, error, reload } = useAsync(
    (signal) =>
      api.get<TripSummary[]>(
        '/trips/search',
        {
          from, to, date,
          isAc: ac === 'ac' ? true : ac === 'nonac' ? false : undefined,
          busType: type === 'sleeper' ? 'SLEEPER' : type === 'seater' ? 'SEATER' : undefined,
          slots: slotList,
          minPrice: minPrice || undefined,
          maxPrice: maxPrice || undefined,
          sort,
        },
        signal,
      ),
    [from, to, date, ac, type, slotList.join(','), minPrice, maxPrice, sort],
  );

  const shiftDate = (days: number) => {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    const next = d.toISOString().slice(0, 10);
    if (next >= istDate(0)) update({ date: next });
  };

  const activeFilters = [ac !== 'all', type !== 'all', slotList.length > 0, !!minPrice, !!maxPrice].filter(Boolean).length;
  const clearFilters = () => update({ ac: null, type: null, slots: null, min: null, max: null });
  const searchSuffix = `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&date=${date}`;

  const filters = (
    <div className="space-y-7">
      <div>
        <h3 className="mb-3 text-sm font-bold uppercase tracking-wide text-muted">Bus type</h3>
        <div className="flex flex-wrap gap-2">
          {[['all', 'All'], ['ac', 'AC'], ['nonac', 'Non-AC']].map(([id, label]) => (
            <Chip key={id} active={ac === id} onClick={() => update({ ac: id })}>{label}</Chip>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          {[['all', 'All'], ['sleeper', 'Sleeper'], ['seater', 'Seater']].map(([id, label]) => (
            <Chip key={id} active={type === id} onClick={() => update({ type: id })}>{label}</Chip>
          ))}
        </div>
      </div>
      <div>
        <h3 className="mb-3 text-sm font-bold uppercase tracking-wide text-muted">Departure time</h3>
        <div className="grid grid-cols-2 gap-2">
          {slots.map((s) => {
            const active = slotList.includes(s.id);
            return (
              <button
                key={s.id}
                type="button"
                aria-pressed={active}
                onClick={() => update({ slots: (active ? slotList.filter((x) => x !== s.id) : [...slotList, s.id]).join(',') })}
                className={cn('rounded-xl border p-2.5 text-left transition', active ? 'border-brand bg-brand-50' : 'border-line bg-white hover:border-brand/40')}
              >
                <span className="block text-sm font-semibold">{s.label}</span>
                <span className="text-xs text-muted">{s.hint}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <h3 className="mb-3 text-sm font-bold uppercase tracking-wide text-muted">Price range ({runtime.currency})</h3>
        <div className="flex items-center gap-2">
          <Input type="number" min={0} inputMode="numeric" placeholder="Min" aria-label="Minimum price" value={minPrice} onChange={(e) => update({ min: e.target.value })} />
          <span className="text-muted">–</span>
          <Input type="number" min={0} inputMode="numeric" placeholder="Max" aria-label="Maximum price" value={maxPrice} onChange={(e) => update({ max: e.target.value })} />
        </div>
      </div>
      {activeFilters > 0 && (
        <Button variant="outline" className="w-full" onClick={clearFilters}>Clear all filters</Button>
      )}
    </div>
  );

  return (
    <div>
      <div className="border-b border-line bg-white">
        <div className="mx-auto max-w-7xl px-4 py-5 sm:px-6 lg:px-8">
          <SearchForm compact initial={{ from, to, date }} className="border-0 p-0 shadow-none" />
        </div>
      </div>

      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-extrabold sm:text-3xl">{from} → {to}</h1>
            <p className="mt-1 text-sm text-muted" aria-live="polite">
              {formatDate(`${date}T06:00:00+05:30`)} · {loading ? 'Searching…' : `${data?.length ?? 0} bus${data?.length === 1 ? '' : 'es'} found`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => shiftDate(-1)} disabled={date <= istDate(0)} aria-label="Previous day"><ChevronLeft className="h-4 w-4" /> Prev day</Button>
            <Button variant="outline" size="sm" onClick={() => shiftDate(1)} aria-label="Next day">Next day <ChevronRight className="h-4 w-4" /></Button>
          </div>
        </div>

        <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
          <aside>
            <div className="lg:hidden">
              <Button variant="outline" className="w-full" onClick={() => setFiltersOpen((o) => !o)} aria-expanded={filtersOpen}>
                <SlidersHorizontal className="h-4 w-4" /> Filters {activeFilters > 0 && `(${activeFilters})`}
              </Button>
              {filtersOpen && <div className="mt-3 rounded-card border border-line bg-white p-5 shadow-card">{filters}</div>}
            </div>
            <div className="sticky top-24 hidden rounded-card border border-line bg-white p-5 shadow-card lg:block">
              <h2 className="mb-5 text-lg font-bold">Filters</h2>
              {filters}
            </div>
          </aside>

          <section aria-label="Search results">
            <div className="mb-4 flex flex-wrap items-center gap-2" role="group" aria-label="Sort by">
              <span className="mr-1 text-sm font-semibold text-muted">Sort by</span>
              {sorts.map((s) => <Chip key={s.id} active={sort === s.id} onClick={() => update({ sort: s.id })}>{s.label}</Chip>)}
            </div>

            {loading && !data && <div className="space-y-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-40 rounded-card" />)}</div>}
            {error && <ErrorState message={error} onRetry={reload} />}
            {!error && data && (
              <div className={cn('space-y-4 transition-opacity', loading && 'opacity-60')}>
                {data.length === 0 ? (
                  <EmptyState
                    icon={<SearchX className="h-7 w-7" />}
                    title="No buses match your search"
                    description={activeFilters ? 'Try removing some filters, or pick another date.' : 'There are no departures on this date. Try the next day.'}
                    action={
                      activeFilters ? <Button variant="outline" onClick={clearFilters}>Clear filters</Button> : <Button onClick={() => shiftDate(1)}>Check next day</Button>
                    }
                  />
                ) : (
                  data.map((t) => <TripCard key={t.id} trip={t} search={searchSuffix} />)
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
