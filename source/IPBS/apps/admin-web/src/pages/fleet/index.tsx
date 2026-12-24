import { AlertOctagon, AlertTriangle, CalendarClock, FileWarning, Wrench } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PageHeader, StatCard, Table, td, th } from '@/components/admin-ui';
import { OwnerSelect } from '@/components/owner-select';
import { StatusBadge } from '@/components/status-badge';
import { Tabs } from '@/components/tabs';
import { Select } from '@/components/ui/input';
import { Badge, Card, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useOwnerScope } from '@/hooks/use-can';
import { api } from '@/lib/api';
import { fleetApi } from '@/lib/clients/fleet';
import { fmtDate, titleCase } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Bus } from '@/types/api';
import { BusFleetPanel } from './bus-fleet-panel';

export default function FleetPage() {
  const { isPlatform } = useOwnerScope();
  const [query] = useSearchParams();
  const [tab, setTab] = useState<'alerts' | 'buses'>(query.get('tab') === 'buses' ? 'buses' : 'alerts');
  const [ownerId, setOwnerId] = useState('');
  const [severity, setSeverity] = useState('');
  const [busId, setBusId] = useState('');

  const summary = useAsync((s) => fleetApi.summary(ownerId || undefined, s), [ownerId]);
  const alerts = useAsync((s) => fleetApi.alerts({ ownerId: ownerId || undefined, severity: severity || undefined }, s), [ownerId, severity]);
  const buses = useAsync((s) => api.get<Bus[]>('/admin/buses', { ownerId: ownerId || undefined }, s), [ownerId]);
  const bus = buses.data?.find((b) => b.id === busId) ?? null;
  const t = summary.data?.totals;

  return (
    <>
      <PageHeader title="Fleet alerts" description="Insurance, permit, fitness and pollution expiry, plus maintenance due dates. Alert windows come from fleet configuration, not code." />
      {isPlatform && <div className="mb-5 w-64"><label htmlFor="ownerId" className="mb-1 block text-xs font-semibold text-muted">Owner</label><OwnerSelect value={ownerId} onChange={(v) => { setOwnerId(v); setBusId(''); }} allowAll /></div>}

      {summary.error && <ErrorState message={summary.error} onRetry={summary.reload} />}
      {t && (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label="Buses" value={`${t.activeBuses} / ${t.buses}`} hint="Active / total" icon={<CalendarClock className="h-5 w-5" />} />
          <StatCard label="Documents expired" value={t.expiredDocuments} hint={`${t.expiringDocuments} expiring soon`} icon={<FileWarning className="h-5 w-5" />} tone={t.expiredDocuments ? 'danger' : 'success'} />
          <StatCard label="Maintenance overdue" value={t.overdueMaintenance} hint={`${t.maintenanceDueSoon} due soon · ${t.openMaintenance} open`} icon={<Wrench className="h-5 w-5" />} tone={t.overdueMaintenance ? 'danger' : 'success'} />
          <StatCard label="Critical alerts" value={t.criticalAlerts} hint="Need action now" icon={<AlertOctagon className="h-5 w-5" />} tone={t.criticalAlerts ? 'danger' : 'success'} />
        </div>
      )}

      <Tabs label="Fleet sections" value={tab} onChange={setTab} items={[{ id: 'alerts', label: 'Alerts', count: alerts.data?.total }, { id: 'buses', label: 'Buses, documents & maintenance' }]} />

      {tab === 'alerts' && (
        <>
          <div className="mb-4 flex items-center gap-3">
            <label htmlFor="sev" className="text-sm font-semibold text-muted">Severity</label>
            <Select id="sev" className="w-44" value={severity} onChange={(e) => setSeverity(e.target.value)}><option value="">All</option><option value="CRITICAL">Critical</option><option value="HIGH">High</option><option value="MEDIUM">Medium</option></Select>
          </div>
          {alerts.error && <ErrorState message={alerts.error} onRetry={alerts.reload} />}
          {alerts.loading && !alerts.data && <Skeleton className="h-48 rounded-card" />}
          {alerts.data?.items.length === 0 && <EmptyState title="No fleet alerts" description="No document is expiring and no maintenance is due inside the configured alert windows." />}
          <ul className="space-y-3">
            {alerts.data?.items.map((a) => (
              <li key={a.key} className={cn('flex flex-wrap items-start justify-between gap-3 rounded-card border bg-white p-4 shadow-card', a.severity === 'CRITICAL' ? 'border-red-300' : a.severity === 'HIGH' ? 'border-amber-300' : 'border-line')}>
                <div className="flex items-start gap-3">
                  <AlertTriangle className={cn('mt-0.5 h-5 w-5 shrink-0', a.severity === 'CRITICAL' ? 'text-danger' : 'text-amber-600')} />
                  <div><p className="font-bold">{a.title}</p><p className="text-sm text-slate-700">{a.message}</p><p className="mt-1 text-xs text-muted">{titleCase(a.kind)} · due {fmtDate(a.dueOn)}</p></div>
                </div>
                <div className="flex items-center gap-3"><StatusBadge status={a.severity} /><button className="text-sm font-semibold text-brand hover:underline" onClick={() => { setBusId(a.busId); setTab('buses'); }}>Open bus</button></div>
              </li>
            ))}
          </ul>
        </>
      )}

      {tab === 'buses' && (
        <div className="space-y-6">
          {buses.error && <ErrorState message={buses.error} onRetry={buses.reload} />}
          {buses.loading && !buses.data && <Skeleton className="h-48 rounded-card" />}
          {buses.data?.length === 0 && <EmptyState title="No buses" description="Add buses on the Buses page; their documents and maintenance are managed here." />}
          {buses.data && buses.data.length > 0 && (
            <Table minWidth={760}>
              <thead className="border-b border-line bg-slate-50"><tr>{['Bus', 'Type', 'Amenities', 'Seat layout', 'Status'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">
                {buses.data.map((b) => (
                  <tr key={b.id} onClick={() => setBusId(b.id)} className={cn('cursor-pointer hover:bg-slate-50/70', busId === b.id && 'bg-brand-50')} aria-selected={busId === b.id}>
                    <td className={td}><button className="text-left font-bold text-brand hover:underline" onClick={() => setBusId(b.id)}>{b.name}</button><p className="font-mono text-xs text-muted">{b.registrationNumber}</p></td>
                    <td className={td}>{titleCase(b.busType)} · {b.isAc ? 'AC' : 'Non-AC'}</td>
                    <td className={td}><div className="flex flex-wrap gap-1">{b.amenities.length ? b.amenities.map((a) => <Badge key={a} tone="neutral">{a}</Badge>) : <span className="text-muted">None listed</span>}</div></td>
                    <td className={td}>{b.seatLayout.name}<p className="text-xs text-muted">{b.totalSeats} seats / {b.totalBerths} berths</p></td>
                    <td className={td}><div className="flex flex-wrap gap-1"><StatusBadge status={b.approvalStatus} /><StatusBadge status={b.isActive ? 'ACTIVE' : 'INACTIVE'} /></div></td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          <p className="text-sm text-muted">Edit amenities and activation on <Link to="/buses" className="font-semibold text-brand hover:underline">Buses</Link>; design layouts on <Link to="/layouts" className="font-semibold text-brand hover:underline">Seat layouts</Link>; manage cities and points on <Link to="/routes" className="font-semibold text-brand hover:underline">Routes</Link>.</p>
          {bus ? (<><h2 className="text-lg font-bold">{bus.name} <span className="font-mono text-sm font-normal text-muted">{bus.registrationNumber}</span></h2><BusFleetPanel bus={bus} /></>) : buses.data && buses.data.length > 0 && <Card className="p-5 text-sm text-muted">Select a bus to see its documents and maintenance.</Card>}
        </div>
      )}
    </>
  );
}
