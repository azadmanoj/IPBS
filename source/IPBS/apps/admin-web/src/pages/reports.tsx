import { Download } from 'lucide-react';
import { useState } from 'react';
import { BarChart, PageHeader, ProgressBar, Table, td, th } from '@/components/admin-ui';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/input';
import { Card, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { api, errorMessage } from '@/lib/api';
import { addDaysYmd, fmtDateTime, fmtYmdShort, money, moneyCompact, moneyPrecise, num, titleCase, todayIst } from '@/lib/format';
import { cn } from '@/lib/utils';
import { PaymentBadge } from '@/components/admin-ui';
import { useCan } from '@/hooks/use-can';
import { FinancialReports } from './reports-financial';

type Tab = 'daily' | 'monthly' | 'routes' | 'occupancy' | 'payments';
const tabs: Array<{ id: Tab; label: string; path: string; csv: string }> = [
  { id: 'daily', label: 'Daily revenue', path: '/admin/reports/revenue/daily', csv: 'ipbs-daily-revenue' },
  { id: 'monthly', label: 'Monthly revenue', path: '/admin/reports/revenue/monthly', csv: 'ipbs-monthly-revenue' },
  { id: 'routes', label: 'Route-wise bookings', path: '/admin/reports/routes', csv: 'ipbs-route-bookings' },
  { id: 'occupancy', label: 'Bus occupancy', path: '/admin/reports/bus-occupancy', csv: 'ipbs-bus-occupancy' },
  { id: 'payments', label: 'Payments', path: '/admin/reports/payments', csv: 'ipbs-payments' },
];

const presets = [
  { label: 'Last 7 days', days: 7 },
  { label: 'Last 30 days', days: 30 },
  { label: 'Last 90 days', days: 90 },
];

function OperationalReports() {
  const [tab, setTab] = useState<Tab>('daily');
  const [to, setTo] = useState(todayIst());
  const [from, setFrom] = useState(addDaysYmd(todayIst(), -29));
  const [year, setYear] = useState(Number(todayIst().slice(0, 4)));
  const [status, setStatus] = useState('');
  const [exporting, setExporting] = useState(false);
  const toast = useToast();
  const meta = tabs.find((t) => t.id === tab)!;

  const query = tab === 'monthly' ? { year } : tab === 'payments' ? { from, to, status: status || undefined } : { from, to };
  const { data, loading, error, reload } = useAsync((s) => api.get<any[]>(meta.path, query, s), [tab, from, to, year, status]);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const qs = new URLSearchParams({ format: 'csv', ...Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])) });
      await api.download(`${meta.path}?${qs.toString()}`, `${meta.csv}.csv`);
      toast.success('CSV downloaded.');
    } catch (e) { toast.error(errorMessage(e)); } finally { setExporting(false); }
  };

  const total = (key: string) => (data ?? []).reduce((s, r) => s + (Number(r[key]) || 0), 0);

  return (
    <>
      <PageHeader title="Reports" description="Revenue, bookings, occupancy and payments. Revenue counts paid, non-cancelled bookings." actions={<Button variant="accent" loading={exporting} onClick={exportCsv} disabled={!data?.length}><Download className="h-4 w-4" /> Export CSV</Button>} />

      <div role="tablist" className="mb-5 flex flex-wrap gap-1 rounded-xl bg-white p-1 shadow-card ring-1 ring-line">
        {tabs.map((t) => <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={cn('rounded-lg px-4 py-2 text-sm font-semibold transition', tab === t.id ? 'bg-brand text-white shadow' : 'text-slate-600 hover:text-brand')}>{t.label}</button>)}
      </div>

      <div className="mb-5 flex flex-wrap items-end gap-3 rounded-card border border-line/70 bg-white p-4 shadow-card">
        {tab === 'monthly' ? (
          <div><Label htmlFor="yr">Year</Label><Input id="yr" type="number" className="w-28" min={2020} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value) || year)} /></div>
        ) : (
          <>
            <div><Label htmlFor="from">From</Label><input id="from" type="date" max={to} value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} className="h-11 rounded-xl border border-line bg-white px-3 text-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" /></div>
            <div><Label htmlFor="to">To</Label><input id="to" type="date" min={from} value={to} onChange={(e) => e.target.value && setTo(e.target.value)} className="h-11 rounded-xl border border-line bg-white px-3 text-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" /></div>
            <div className="flex gap-2">{presets.map((p) => <Button key={p.days} size="sm" variant="outline" onClick={() => { setTo(todayIst()); setFrom(addDaysYmd(todayIst(), -(p.days - 1))); }}>{p.label}</Button>)}</div>
          </>
        )}
        {tab === 'payments' && <div><Label htmlFor="ps">Status</Label><Select id="ps" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{['SUCCESS', 'CREATED', 'FAILED', 'REFUNDED'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select></div>}
      </div>

      {error && <ErrorState message={error} onRetry={reload} />}
      {loading && !data && <Skeleton className="h-80 rounded-card" />}
      {data && (data.length === 0 ? <EmptyState title="No data for this period" description="Try a wider date range." /> : (
        <div className={cn('space-y-5', loading && 'opacity-60 transition-opacity')}>
          {(tab === 'daily' || tab === 'monthly') && (
            <>
              <div className="grid gap-4 sm:grid-cols-3">
                <Card className="p-4"><p className="text-sm text-muted">Revenue</p><p className="text-2xl font-extrabold text-brand">{money(total('revenue'))}</p></Card>
                <Card className="p-4"><p className="text-sm text-muted">Bookings</p><p className="text-2xl font-extrabold text-brand">{num(total('bookings'))}</p></Card>
                <Card className="p-4"><p className="text-sm text-muted">Avg. booking value</p><p className="text-2xl font-extrabold text-brand">{money(total('bookings') ? total('revenue') / total('bookings') : 0)}</p></Card>
              </div>
              <Card className="p-5 overflow-x-auto"><div style={{ minWidth: Math.max(320, data.length * 28) }}><BarChart height={220} format={moneyCompact} data={data.map((r) => ({ label: tab === 'daily' ? fmtYmdShort(r.date) : r.month.slice(5), value: r.revenue, sub: `${r.bookings} bookings` }))} /></div></Card>
              <Table minWidth={420}>
                <thead className="border-b border-line bg-slate-50"><tr>{[tab === 'daily' ? 'Date' : 'Month', 'Bookings', 'Revenue'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-line">{data.map((r) => <tr key={r.date ?? r.month}><td className={td}>{r.date ? fmtYmdShort(r.date) : r.month}</td><td className={td}>{r.bookings}</td><td className={`${td} font-semibold`}>{moneyPrecise(r.revenue)}</td></tr>)}</tbody>
              </Table>
            </>
          )}
          {tab === 'routes' && (
            <Table minWidth={520}>
              <thead className="border-b border-line bg-slate-50"><tr>{['Route', 'Bookings', 'Passengers', 'Revenue'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">{data.map((r) => <tr key={r.route}><td className={`${td} font-semibold`}>{r.route}</td><td className={td}>{r.bookings}</td><td className={td}>{r.passengers}</td><td className={`${td} font-semibold`}>{moneyPrecise(r.revenue)}</td></tr>)}</tbody>
            </Table>
          )}
          {tab === 'occupancy' && (
            <Table minWidth={700}>
              <thead className="border-b border-line bg-slate-50"><tr>{['Bus', 'Registration', 'Trips', 'Seats booked / capacity', 'Occupancy'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">{data.map((r) => <tr key={r.registration}><td className={`${td} font-semibold`}>{r.bus}</td><td className={`${td} font-mono text-xs`}>{r.registration}</td><td className={td}>{r.trips}</td><td className={td}>{r.seatsBooked} / {r.seatCapacity}</td><td className={`${td} min-w-44`}><div className="flex items-center gap-2"><ProgressBar value={r.occupancyPercent} className="flex-1" /><span className="w-12 text-right text-xs font-bold">{r.occupancyPercent}%</span></div></td></tr>)}</tbody>
            </Table>
          )}
          {tab === 'payments' && (
            <Table minWidth={860}>
              <thead className="border-b border-line bg-slate-50"><tr>{['Date', 'PNR', 'Customer', 'Provider', 'Payment ID', 'Amount', 'Refunded', 'Status'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">{data.slice(0, 300).map((r) => <tr key={r.orderId}><td className={`${td} whitespace-nowrap`}>{fmtDateTime(r.date)}</td><td className={`${td} font-mono font-bold text-brand`}>{r.pnr}</td><td className={td}>{r.customer}</td><td className={td}>{r.provider}</td><td className={`${td} font-mono text-xs`}>{r.paymentId || '—'}</td><td className={`${td} font-semibold`}>{moneyPrecise(r.amount)}</td><td className={td}>{r.refunded ? moneyPrecise(r.refunded) : '—'}</td><td className={td}><PaymentBadge status={r.status} /></td></tr>)}</tbody>
            </Table>
          )}
          {tab === 'payments' && data.length > 300 && <p className="text-sm text-muted">Showing the latest 300 of {data.length}. Export CSV for the full list.</p>}
        </div>
      ))}
    </>
  );
}

/** Operational reports for everyone with reports.view; financial reports (ledger-based, with exports) need reports.financial. */
export default function ReportsPage() {
  const canFinancial = useCan('reports.financial');
  const [mode, setMode] = useState<'operational' | 'financial'>('operational');
  if (!canFinancial) return <OperationalReports />;
  return (
    <>
      <div className="mb-4 flex gap-2" role="group" aria-label="Report type">
        <Button size="sm" variant={mode === 'operational' ? 'primary' : 'outline'} onClick={() => setMode('operational')}>Operational reports</Button>
        <Button size="sm" variant={mode === 'financial' ? 'primary' : 'outline'} onClick={() => setMode('financial')}>Financial reports</Button>
      </div>
      {mode === 'operational' ? <OperationalReports /> : (
        <>
          <PageHeader title="Financial reports" description="Figures come from stored bookings, refunds, the immutable ledger, approved expenses and settlements – nothing is estimated. Owners see only their own business." />
          <FinancialReports />
        </>
      )}
    </>
  );
}
