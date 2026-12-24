import { AlertTriangle, Ban, BedDouble, Building2, CalendarClock, CheckCircle2, Info, Percent, ReceiptText, Ticket, TrendingUp, Wallet } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BarChart, PageHeader, ProgressBar, Table, td, th } from '@/components/admin-ui';
import { DateRangeFilter, lastDays, type Range } from '@/components/date-range';
import { OwnerSelect } from '@/components/owner-select';
import { Select } from '@/components/ui/input';
import { Alert, Card, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCan, useOwnerScope } from '@/hooks/use-can';
import { StatusBadge } from '@/components/status-badge';
import { financeApi } from '@/lib/clients/finance';
import { api } from '@/lib/api';
import { dashboardApi, type DashboardOverview, type PostingGroup } from '@/lib/clients/dashboard';
import { fmtAmount, fmtDateTime, fmtYmdShort, num } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Bus, RouteItem } from '@/types/api';

type TrendMetric = 'bookedSales' | 'bookings' | 'cancellations' | 'occupancyPercent';

const TREND_LABELS: Record<TrendMetric, string> = { bookedSales: 'Booked sales', bookings: 'Bookings', cancellations: 'Cancellations', occupancyPercent: 'Occupancy %' };

/** A metric tile with an inline definition: what it counts and which date it is bucketed by. */
function Metric({ label, value, hint, icon, definition, tone = 'brand' }: { label: string; value: ReactNode; hint?: ReactNode; icon: ReactNode; definition?: { definition: string; dateBasis: string }; tone?: 'brand' | 'accent' | 'success' | 'danger' }) {
  const [open, setOpen] = useState(false);
  const tones = { brand: 'bg-brand-50 text-brand', accent: 'bg-amber-100 text-amber-700', success: 'bg-green-100 text-green-700', danger: 'bg-red-100 text-red-700' };
  return (
    <div className="rounded-card border border-line/70 bg-white p-5 shadow-card">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-semibold text-muted">{label}</p>
        <span className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-xl', tones[tone])}>{icon}</span>
      </div>
      <p className="mt-2 text-2xl font-extrabold text-brand sm:text-3xl">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
      {definition && (
        <>
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
            <Info className="h-3.5 w-3.5" /> {open ? 'Hide definition' : 'What is this?'}
          </button>
          {open && (
            <div className="mt-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
              <p>{definition.definition}</p>
              <p className="mt-1 font-semibold">Date basis: <span className="font-normal">{definition.dateBasis}</span></p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const postingText = (g: PostingGroup) =>
  Object.entries(g.byStatus).filter(([s]) => !['POSTED', 'NOT_APPLICABLE'].includes(s)).map(([s, v]) => `${v.count} ${s.replace(/_/g, ' ').toLowerCase()}`).join(', ');

export default function DashboardPage() {
  const { isPlatform, ownerName } = useOwnerScope();
  const canSettlements = useCan('settlements.view');
  const [range, setRange] = useState<Range>(() => lastDays(30));
  const [ownerId, setOwnerId] = useState('');
  const [routeId, setRouteId] = useState('');
  const [busId, setBusId] = useState('');
  const [trend, setTrend] = useState<TrendMetric>('bookedSales');

  const routes = useAsync((s) => api.get<RouteItem[]>('/admin/routes', undefined, s).catch(() => [] as RouteItem[]), []);
  // Owner users only ever receive their own buses; platform users narrow by owner first.
  const buses = useAsync((s) => (isPlatform && !ownerId ? Promise.resolve([] as Bus[]) : api.get<Bus[]>('/admin/buses', { ownerId: ownerId || undefined }, s).catch(() => [] as Bus[])), [isPlatform, ownerId]);
  const settlements = useAsync((s) => (canSettlements ? financeApi.settlements({ ownerId: ownerId || undefined }, s).then((p) => p.items.slice(0, 5)) : Promise.resolve([])), [canSettlements, ownerId]);
  const { data, loading, error, reload } = useAsync(
    (s) => dashboardApi.overview({ from: range.from, to: range.to, ownerId: ownerId || undefined, routeId: routeId || undefined, busId: busId || undefined }, s),
    [range.from, range.to, ownerId, routeId, busId],
  );

  const d: DashboardOverview | null = data;
  const money = (n: number) => fmtAmount(n, d?.currency);
  const def = (k: string) => d?.definitions[k];

  const series = useMemo(
    () => (d?.trends.buckets ?? []).map((b) => ({ label: d?.period.granularity === 'MONTH' ? b.date : fmtYmdShort(b.date), value: b[trend], sub: `${num(b.bookings)} bookings` })),
    [d, trend],
  );

  const f = d?.finance;
  const notPostedCount = (f?.unposted.collections.notPosted.count ?? 0) + (f?.unposted.refunds.notPosted.count ?? 0);

  return (
    <>
      <PageHeader title={!isPlatform && ownerName ? `${ownerName} – dashboard` : 'Dashboard'} description="Live figures from bookings, payments and the financial ledger. Every metric states what it counts and which date it uses." />

      <Card className="mb-6 p-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <DateRangeFilter value={range} onChange={setRange} />
          <div className="flex flex-wrap items-end gap-3">
            {isPlatform && (
              <div className="w-52"><label htmlFor="ownerId" className="mb-1 block text-xs font-semibold text-muted">Owner</label><OwnerSelect value={ownerId} onChange={(v) => { setOwnerId(v); setBusId(''); }} allowAll /></div>
            )}
            {(buses.data?.length ?? 0) > 0 && (
              <div className="w-52">
                <label htmlFor="busId" className="mb-1 block text-xs font-semibold text-muted">Bus</label>
                <Select id="busId" value={busId} onChange={(e) => setBusId(e.target.value)}>
                  <option value="">All buses</option>
                  {buses.data?.map((b) => <option key={b.id} value={b.id}>{b.name} · {b.registrationNumber}</option>)}
                </Select>
              </div>
            )}
            <div className="w-56">
              <label htmlFor="routeId" className="mb-1 block text-xs font-semibold text-muted">Route</label>
              <Select id="routeId" value={routeId} onChange={(e) => setRouteId(e.target.value)}>
                <option value="">All routes</option>
                {routes.data?.map((r) => <option key={r.id} value={r.id}>{r.source.name} → {r.destination.name}</option>)}
              </Select>
            </div>
          </div>
        </div>
        {d && <p className="mt-3 text-xs text-muted">Period {fmtYmdShort(d.period.from)} – {fmtYmdShort(d.period.to)} ({d.period.timezone}, {d.period.days} day{d.period.days === 1 ? '' : 's'}) · figures in {d.currency} · updated {fmtDateTime(d.generatedAt)}</p>}
      </Card>

      {error && <ErrorState message={error} onRetry={reload} />}
      {loading && !d && <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <Skeleton key={i} className="h-36 rounded-card" />)}</div>}

      {d && (
        <div className={cn('space-y-6 transition-opacity', loading && 'opacity-60')} aria-busy={loading}>
          {d.pendingApprovals.some((p) => p.count > 0) && (
            <Card className="border-amber-200 bg-amber-50 p-4">
              <p className="mb-2 flex items-center gap-2 text-sm font-bold text-amber-900"><AlertTriangle className="h-4 w-4" /> Waiting for a decision</p>
              <ul className="flex flex-wrap gap-2">
                {d.pendingApprovals.filter((p) => p.count > 0).map((p) => (
                  <li key={p.key}>
                    {p.link ? (
                      <Link to={p.link} className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-sm font-semibold text-amber-900 shadow-sm ring-1 ring-amber-200 hover:ring-amber-400"><span className="rounded-full bg-accent px-2 text-xs font-extrabold text-brand-700">{p.count}</span>{p.label}</Link>
                    ) : (
                      <span className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-sm font-semibold text-amber-900 ring-1 ring-amber-200" title="Decided through the API for now"><span className="rounded-full bg-accent px-2 text-xs font-extrabold text-brand-700">{p.count}</span>{p.label}</span>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <section aria-labelledby="ops-h">
            <h2 id="ops-h" className="mb-3 text-lg font-bold">Bookings &amp; operations</h2>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Metric label="Bookings" value={num(d.operations.bookings)} hint="Confirmed in the period" icon={<Ticket className="h-5 w-5" />} definition={def('bookings')} />
              <Metric label="Cancellations" value={num(d.operations.cancellations)} hint="Cancelled in the period" icon={<Ban className="h-5 w-5" />} tone="danger" definition={def('cancellations')} />
              <Metric label="Booked ticket sales" value={money(d.operations.bookedSales)} hint="Operational figure – not settled revenue" icon={<TrendingUp className="h-5 w-5" />} tone="accent" definition={def('bookedSales')} />
              <Metric label="Refunds processed" value={money(d.operations.refundsProcessed.amount)} hint={`${num(d.operations.refundsProcessed.count)} refund${d.operations.refundsProcessed.count === 1 ? '' : 's'}`} icon={<ReceiptText className="h-5 w-5" />} definition={def('refundsProcessed')} />
              <Metric label="Occupancy" value={`${d.operations.occupancy.percent}%`} hint={`${num(d.operations.occupancy.seatsBooked)} of ${num(d.operations.occupancy.seatCapacity)} seats · ${d.operations.occupancy.trips} trips`} icon={<Percent className="h-5 w-5" />} tone="success" definition={def('occupancy')} />
              <Metric label="Available seats" value={num(d.operations.upcoming.availableSeats)} hint={`On ${d.operations.upcoming.trips} upcoming trips (${d.operations.upcoming.occupancyPercent}% booked)`} icon={<BedDouble className="h-5 w-5" />} definition={def('availableSeats')} />
              <Metric label="Upcoming trips" value={num(d.operations.upcoming.trips)} hint="Active, departing from now" icon={<CalendarClock className="h-5 w-5" />} definition={def('upcomingTrips')} />
              <Metric label={isPlatform && !ownerId ? 'Active owners · buses' : 'Active buses'} value={isPlatform && !ownerId ? `${num(d.operations.activeOwners)} · ${num(d.operations.activeBuses)}` : num(d.operations.activeBuses)} hint="As of now" icon={<Building2 className="h-5 w-5" />} definition={def('activeBuses')} />
            </div>
          </section>

          {f ? (
            <section aria-labelledby="fin-h">
              <h2 id="fin-h" className="mb-1 text-lg font-bold">Financial ledger</h2>
              <p className="mb-3 text-sm text-muted">Only events posted to the double-entry ledger are counted here.</p>
              {notPostedCount > 0 && (
                <Alert tone="warning" className="mb-4">
                  <b>{notPostedCount} payment/refund event{notPostedCount === 1 ? '' : 's'} in this period {notPostedCount === 1 ? 'is' : 'are'} not in the ledger</b> ({[postingText(f.unposted.collections) && `payments: ${postingText(f.unposted.collections)}`, postingText(f.unposted.refunds) && `refunds: ${postingText(f.unposted.refunds)}`].filter(Boolean).join('; ')}) – worth {money(f.unposted.collections.notPosted.amount)} of payments and {money(f.unposted.refunds.notPosted.amount)} of refunds. They are <b>not</b> counted as settled revenue.{' '}
                  <Link to="/finance?tab=postings" className="font-bold underline">Review postings</Link>
                </Alert>
              )}
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <Metric label="Collections posted" value={money(f.collectionsPosted)} hint={`${f.unposted.collections.posted.count} payments posted`} icon={<Wallet className="h-5 w-5" />} definition={def('collectionsPosted')} />
                <Metric label="Platform commission" value={money(f.platformCommission)} hint={`+ ${money(f.commissionTax)} tax on commission`} icon={<Percent className="h-5 w-5" />} tone="accent" definition={def('platformCommission')} />
                <Metric label="Refunds posted" value={money(f.refundsPosted)} hint="Net of reversals" icon={<ReceiptText className="h-5 w-5" />} definition={def('refundsPosted')} />
                <Metric label="Owner payable (now)" value={money(f.ownerPayable.net)} hint={`${money(f.ownerPayable.outstandingPayable)} owed to owners · ${money(f.ownerPayable.availableForSettlement)} ready to settle`} icon={<Building2 className="h-5 w-5" />} tone="success" definition={def('ownerPayable')} />
              </div>
              {f.otherPlatformFees !== 0 && <p className="mt-3 text-sm text-muted">Registration, subscription and profit-share fees posted in this period: <b>{money(f.otherPlatformFees)}</b>.</p>}
            </section>
          ) : (
            <p className="text-sm text-muted">Ledger figures are hidden because your role does not include <code>finance.view</code>.</p>
          )}

          {canSettlements && (
            <section aria-labelledby="set-h">
              <div className="mb-3 flex items-center justify-between"><h2 id="set-h" className="text-lg font-bold">Settlement history</h2><Link to="/finance?tab=settlements" className="text-sm font-semibold text-brand hover:underline">All settlements</Link></div>
              {settlements.data && settlements.data.length === 0 ? <p className="text-sm text-muted">No settlements yet. Payable balances are settled on the agreement's schedule.</p> : (
                <Table minWidth={640}>
                  <thead className="border-b border-line bg-slate-50"><tr>{['Period', 'Collections', 'Commission', 'Refunds', 'Net payable', 'Status', 'Paid'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                  <tbody className="divide-y divide-line">
                    {settlements.data?.map((x) => (
                      <tr key={x.id}>
                        <td className={td}>{fmtYmdShort(x.periodStart.slice(0, 10))} – {fmtYmdShort(x.periodEnd.slice(0, 10))}</td>
                        <td className={td}>{fmtAmount(x.grossCollections, x.currency)}</td>
                        <td className={td}>{fmtAmount(x.commission, x.currency)}</td>
                        <td className={td}>{fmtAmount(x.refunds, x.currency)}</td>
                        <td className={`${td} font-semibold`}>{fmtAmount(x.netPayable, x.currency)}</td>
                        <td className={td}><StatusBadge status={x.status} /></td>
                        <td className={`${td} text-xs`}>{x.paidAt ? fmtDateTime(x.paidAt) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </section>
          )}

          <section aria-labelledby="trend-h" className="grid gap-6 xl:grid-cols-[1.5fr_1fr]">
            <Card className="p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 id="trend-h" className="text-lg font-bold">Trend by {d.period.granularity === 'MONTH' ? 'month' : 'day'}</h2>
                <div role="tablist" aria-label="Trend metric" className="flex rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
                  {(Object.keys(TREND_LABELS) as TrendMetric[]).map((m) => (
                    <button key={m} role="tab" aria-selected={trend === m} onClick={() => setTrend(m)} className={cn('rounded-md px-2.5 py-1.5', trend === m ? 'bg-white text-brand shadow' : 'text-slate-600')}>{TREND_LABELS[m]}</button>
                  ))}
                </div>
              </div>
              {series.every((x) => x.value === 0) ? <p className="py-10 text-center text-sm text-muted">Nothing recorded in this period.</p> : (
                <BarChart data={series} height={220} format={(n) => (trend === 'bookedSales' ? money(n) : trend === 'occupancyPercent' ? `${n}%` : num(n))} />
              )}
              <p className="mt-3 text-xs text-muted">
                {trend === 'occupancyPercent' ? 'Occupancy: booked ÷ bookable seats by journey date.' : trend === 'cancellations' ? 'Cancellations by cancellation date.' : 'By booking confirmation date.'}
              </p>
            </Card>

            <Card className="p-5">
              <h2 className="mb-4 text-lg font-bold">Upcoming trips</h2>
              {d.upcomingTrips.length === 0 ? <p className="text-sm text-muted">No upcoming trips.</p> : (
                <ul className="space-y-4">
                  {d.upcomingTrips.map((t) => (
                    <li key={t.id}>
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0"><p className="truncate text-sm font-bold">{t.route}</p><p className="truncate text-xs text-muted">{fmtDateTime(t.departureTime)} · {t.bus}</p></div>
                        <Link to={`/trips/${t.id}/seats`} className="text-sm font-semibold text-brand hover:underline">Seats</Link>
                      </div>
                      <div className="mt-2 flex items-center gap-3"><ProgressBar value={(t.seatsBooked / Math.max(1, t.bookableSeats)) * 100} className="flex-1" /><span className="text-xs font-semibold text-muted">{t.seatsBooked}/{t.bookableSeats} · {t.availableSeats} free</span></div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </section>

          <section aria-labelledby="route-h">
            <h2 id="route-h" className="mb-3 text-lg font-bold">Routes</h2>
            {d.trends.routes.length === 0 ? <EmptyState title="No route activity" description="No confirmed bookings in this period for the selected filters." icon={<CheckCircle2 className="h-7 w-7" />} /> : (
              <Table minWidth={560}>
                <thead className="border-b border-line bg-slate-50"><tr>{['Route', 'Bookings', 'Passengers', 'Booked sales', 'Occupancy'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-line">
                  {d.trends.routes.map((r) => (
                    <tr key={r.routeId} className="hover:bg-slate-50/70">
                      <td className={`${td} font-semibold`}>{r.route}</td>
                      <td className={td}>{num(r.bookings)}</td>
                      <td className={td}>{num(r.passengers)}</td>
                      <td className={`${td} font-semibold`}>{money(r.bookedSales)}</td>
                      <td className={td}><div className="flex items-center gap-2"><ProgressBar value={r.occupancyPercent} className="w-24" /><span className="text-xs font-semibold">{r.occupancyPercent}%</span></div></td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </section>
        </div>
      )}
    </>
  );
}
