import { ArrowLeftRight, CalendarDays, MapPin, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Label, Select } from '@/components/ui/input';
import { api } from '@/lib/api';
import { istDate } from '@/lib/format';
import type { City } from '@/lib/types';
import { cn } from '@/lib/utils';

interface Props {
  initial?: { from?: string; to?: string; date?: string };
  compact?: boolean;
  className?: string;
}

export function SearchForm({ initial, compact, className }: Props) {
  const navigate = useNavigate();
  const [cities, setCities] = useState<City[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [from, setFrom] = useState(initial?.from ?? 'Indore');
  const [to, setTo] = useState(initial?.to ?? 'Pune');
  const [date, setDate] = useState(initial?.date ?? istDate(1));
  const [error, setError] = useState('');

  useEffect(() => {
    api.get<City[]>('/cities').then(setCities).catch(() => setLoadError(true));
  }, []);

  useEffect(() => {
    if (initial?.from) setFrom(initial.from);
    if (initial?.to) setTo(initial.to);
    if (initial?.date) setDate(initial.date);
  }, [initial?.from, initial?.to, initial?.date]);

  const swap = () => {
    setFrom(to);
    setTo(from);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!from || !to) return setError('Please choose both cities.');
    if (from === to) return setError('Source and destination must be different.');
    if (!date || date < istDate(0)) return setError('Please choose a journey date from today onwards.');
    setError('');
    navigate(`/buses?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&date=${date}`);
  };

  const options = cities.length ? cities.map((c) => c.name) : [from, to].filter((v, i, a) => a.indexOf(v) === i);

  return (
    <form onSubmit={submit} className={cn('rounded-2xl border border-line/70 bg-white p-4 shadow-card sm:p-5', className)} aria-label="Search buses">
      <div className={cn('grid gap-3', compact ? 'lg:grid-cols-[1fr_auto_1fr_1fr_auto]' : 'md:grid-cols-[1fr_auto_1fr] lg:grid-cols-[1fr_auto_1fr_1fr_auto]', 'items-end')}>
        <div>
          <Label htmlFor="from"><MapPin className="mr-1 inline h-3.5 w-3.5 text-accent" />From</Label>
          <Select id="from" value={from} onChange={(e) => setFrom(e.target.value)} className="font-semibold">
            {options.map((c) => <option key={c}>{c}</option>)}
          </Select>
        </div>
        <button
          type="button"
          onClick={swap}
          aria-label="Swap source and destination"
          className="mx-auto grid h-11 w-11 place-items-center rounded-full border border-line bg-white text-brand transition hover:rotate-180 hover:bg-brand-50 md:mb-0"
        >
          <ArrowLeftRight className="h-4 w-4" />
        </button>
        <div>
          <Label htmlFor="to"><MapPin className="mr-1 inline h-3.5 w-3.5 text-accent" />To</Label>
          <Select id="to" value={to} onChange={(e) => setTo(e.target.value)} className="font-semibold">
            {options.map((c) => <option key={c}>{c}</option>)}
          </Select>
        </div>
        <div>
          <Label htmlFor="date"><CalendarDays className="mr-1 inline h-3.5 w-3.5 text-accent" />Journey date</Label>
          <input
            id="date"
            type="date"
            value={date}
            min={istDate(0)}
            onChange={(e) => setDate(e.target.value)}
            className="h-11 w-full rounded-xl border border-line bg-white px-3.5 text-sm font-semibold focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
          />
        </div>
        <Button type="submit" variant="accent" size="lg" className="w-full md:col-span-3 lg:col-span-1 lg:w-auto">
          <Search className="h-4 w-4" /> Search buses
        </Button>
      </div>
      {(error || loadError) && (
        <p role="alert" className="mt-3 text-sm font-medium text-danger">
          {error || 'Could not load cities. Showing defaults.'}
        </p>
      )}
    </form>
  );
}
