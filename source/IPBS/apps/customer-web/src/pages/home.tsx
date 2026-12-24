import {
  ArrowRight, BatteryCharging, BedDouble, Blocks, Clock, Droplets, Lamp, MapPinned, Quote, ShieldCheck, Snowflake, Star, Wallet, Wind,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { SearchForm } from '@/components/booking/search-form';
import { Button } from '@/components/ui/button';
import { Card, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { api } from '@/lib/api';
import { formatDuration, istDate } from '@/lib/format';
import type { RouteInfo } from '@/lib/types';

const why = [
  { icon: ShieldCheck, title: 'Safe & verified', text: 'Our own buses, trained drivers and live trip monitoring on every journey.' },
  { icon: BedDouble, title: 'Real comfort', text: 'Two-deck sleepers with single and double berths, plus roomy 2+2 seaters.' },
  { icon: Wallet, title: 'Honest pricing', text: 'What you see is what you pay – taxes and the convenience fee are shown upfront.' },
  { icon: Clock, title: 'On-time promise', text: 'Fixed schedules and boarding reminders so you never miss your bus.' },
];

const amenities = [
  { icon: Snowflake, label: 'Air conditioning' },
  { icon: BatteryCharging, label: 'Charging points' },
  { icon: Lamp, label: 'Reading lights' },
  { icon: Blocks, label: 'Fresh blankets' },
  { icon: Droplets, label: 'Water bottle' },
  { icon: MapPinned, label: 'Live tracking' },
];

const reviews = [
  { name: 'Aarav S.', route: 'Indore → Pune', text: 'Boarded at Vijay Nagar on time and woke up in Pune. The sleeper berth was spotless and the AC was just right.' },
  { name: 'Neha D.', route: 'Pune → Indore', text: 'Booking took two minutes and the QR ticket worked at boarding. Staff were courteous and helpful.' },
  { name: 'Rohit K.', route: 'Indore → Pune', text: 'Great value for an overnight AC sleeper. Charging point and reading light were a pleasant surprise.' },
];

export default function HomePage() {
  const routes = useAsync((signal) => api.get<RouteInfo[]>('/routes', undefined, signal), []);

  return (
    <>
      <section className="relative overflow-hidden bg-gradient-to-br from-brand via-brand-600 to-brand-700 pb-28 pt-14 text-white sm:pt-20">
        <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full bg-accent/20 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-32 left-10 h-80 w-80 rounded-full bg-white/10 blur-3xl" />
        <svg aria-hidden className="absolute bottom-0 left-0 h-24 w-full text-surface" preserveAspectRatio="none" viewBox="0 0 1440 96">
          <path fill="currentColor" d="M0 64c240 40 480 40 720 8s480-48 720-8v40H0z" />
        </svg>
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <p className="mb-4 inline-flex items-center gap-2 rounded-full bg-white/10 px-4 py-1.5 text-sm font-semibold text-accent ring-1 ring-white/20">
            <Star className="h-4 w-4" /> Indore ⇄ Pune · Daily departures
          </p>
          <h1 className="max-w-3xl font-display text-4xl font-extrabold leading-tight !text-white sm:text-6xl">Your Journey, Our Priority.</h1>
          <p className="mt-4 max-w-xl text-lg text-white/80">Book comfortable bus journeys between Indore and Pune.</p>
        </div>
      </section>

      <div className="relative z-10 mx-auto -mt-20 max-w-5xl px-4 sm:px-6">
        <SearchForm />
      </div>

      <section className="mx-auto mt-24 max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-2xl text-center">
          <h2 className="text-3xl font-extrabold">Why travel with IPBS</h2>
          <p className="mt-2 text-muted">We run our own buses on one route – so we can do it better.</p>
        </div>
        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {why.map(({ icon: Icon, title, text }) => (
            <Card key={title} className="p-6 transition hover:-translate-y-1 hover:shadow-lg">
              <div className="mb-4 grid h-12 w-12 place-items-center rounded-xl bg-brand-50 text-brand">
                <Icon className="h-6 w-6" />
              </div>
              <h3 className="text-lg font-bold">{title}</h3>
              <p className="mt-1.5 text-sm text-muted">{text}</p>
            </Card>
          ))}
        </div>
      </section>

      <section className="mx-auto mt-24 max-w-7xl px-4 sm:px-6 lg:px-8" aria-labelledby="routes-h">
        <div className="flex items-end justify-between">
          <div>
            <h2 id="routes-h" className="text-3xl font-extrabold">Popular routes</h2>
            <p className="mt-2 text-muted">Pick a route to see tomorrow's departures.</p>
          </div>
        </div>
        <div className="mt-8 grid gap-5 md:grid-cols-2">
          {routes.loading && [0, 1].map((i) => <Skeleton key={i} className="h-40" />)}
          {routes.error && <p className="text-danger md:col-span-2" role="alert">{routes.error}</p>}
          {routes.data?.map((r) => (
            <Link
              key={r.id}
              to={`/buses?from=${r.source.name}&to=${r.destination.name}&date=${istDate(1)}`}
              className="group relative overflow-hidden rounded-card bg-gradient-to-br from-brand to-brand-600 p-7 text-white shadow-card transition hover:-translate-y-1 hover:shadow-xl"
            >
              <Wind aria-hidden className="absolute -right-4 -top-4 h-32 w-32 text-white/5" />
              <p className="text-sm font-semibold uppercase tracking-wider text-accent">Daily service</p>
              <h3 className="mt-2 font-display text-3xl font-extrabold !text-white">
                {r.source.name} <ArrowRight className="mx-1 inline h-6 w-6 text-accent" /> {r.destination.name}
              </h3>
              <p className="mt-3 text-white/75">{r.distanceKm} km · approx. {formatDuration(r.durationMinutes)}</p>
              <span className="mt-6 inline-flex items-center gap-2 font-semibold text-accent">
                Search buses <ArrowRight className="h-4 w-4 transition group-hover:translate-x-1" />
              </span>
            </Link>
          ))}
        </div>
      </section>

      <section className="mx-auto mt-24 max-w-7xl px-4 sm:px-6 lg:px-8">
        <h2 className="text-center text-3xl font-extrabold">Amenities on board</h2>
        <div className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          {amenities.map(({ icon: Icon, label }) => (
            <div key={label} className="flex flex-col items-center gap-3 rounded-card border border-line/70 bg-white p-5 text-center shadow-card">
              <span className="grid h-12 w-12 place-items-center rounded-full bg-accent/15 text-accent-600"><Icon className="h-6 w-6" /></span>
              <span className="text-sm font-semibold">{label}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto mt-24 max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="text-center">
          <h2 className="text-3xl font-extrabold">What travellers say</h2>
          <p className="mt-2 text-sm text-muted">Demo testimonials – sample content for local development.</p>
        </div>
        <div className="mt-8 grid gap-5 md:grid-cols-3">
          {reviews.map((r) => (
            <Card key={r.name} className="p-6">
              <Quote className="h-7 w-7 text-accent" />
              <p className="mt-3 text-sm leading-relaxed text-slate-700">{r.text}</p>
              <div className="mt-5 flex items-center gap-3 border-t border-line pt-4">
                <span className="grid h-10 w-10 place-items-center rounded-full bg-brand text-sm font-bold text-white">{r.name[0]}</span>
                <div>
                  <p className="text-sm font-bold">{r.name} <span className="font-normal text-muted">(demo)</span></p>
                  <p className="text-xs text-muted">{r.route}</p>
                </div>
              </div>
            </Card>
          ))}
        </div>
      </section>

      <section className="mx-auto mt-24 max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col items-center justify-between gap-6 rounded-3xl bg-accent px-8 py-10 text-center md:flex-row md:text-left">
          <div>
            <h2 className="text-2xl font-extrabold !text-brand-700 sm:text-3xl">Ready for a comfortable ride?</h2>
            <p className="mt-1 text-brand-700/80">Seats fill fast on weekends. Reserve yours in under two minutes.</p>
          </div>
          <Button asChild size="lg" variant="primary">
            <Link to={`/buses?from=Indore&to=Pune&date=${istDate(1)}`}>Book now <ArrowRight className="h-4 w-4" /></Link>
          </Button>
        </div>
      </section>
    </>
  );
}
