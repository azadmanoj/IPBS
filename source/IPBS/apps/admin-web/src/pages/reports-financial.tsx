import { Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Table, td, th } from '@/components/admin-ui';
import { OwnerSelect } from '@/components/owner-select';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/input';
import { Alert, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCan, useOwnerScope } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { api } from '@/lib/api';
import { columnLabel, FINANCIAL_REPORTS, isDateColumn, isMoneyColumn, reportQuery, type ReportDef, type ReportFilters, type ReportId } from '@/lib/financial-reports';
import { addDaysYmd, fmtAmount, fmtDateTime, num, titleCase, todayIst } from '@/lib/format';
import type { Bus, RouteItem } from '@/types/api';

const cell = (key: string, v: unknown) => {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') return isMoneyColumn(key) ? fmtAmount(v) : num(v);
  if (isDateColumn(key) && typeof v === 'string') return fmtDateTime(v);
  if (typeof v === 'string' && /^[A-Z_]{4,}$/.test(v)) return titleCase(v);
  return String(v);
};

/**
 * Financial reports with date, owner, route and bus filters and CSV / Excel export. Exports are produced by the server with the same
 * filters and the same owner scoping as the table, and need the `reports.export` permission.
 */
export function FinancialReports() {
  const { isPlatform } = useOwnerScope();
  const canExport = useCan('reports.export');
  const canRecon = useCan('reconciliation.view') && isPlatform;
  const { run, busy } = useSubmit();
  const defs = useMemo(() => FINANCIAL_REPORTS.filter((d) => (d.id === 'reconciliation' ? canRecon : true)), [canRecon]);
  const [id, setId] = useState<ReportId>('revenue-trends');
  const def = defs.find((d) => d.id === id) ?? defs[0];
  const [f, setF] = useState<ReportFilters>({ from: addDaysYmd(todayIst(), -29), to: todayIst(), granularity: 'day' });
  const set = (patch: Partial<ReportFilters>) => setF((cur) => ({ ...cur, ...patch }));

  const routes = useAsync((s) => api.get<RouteItem[]>('/admin/routes', undefined, s).catch(() => [] as RouteItem[]), []);
  const buses = useAsync((s) => api.get<Bus[]>('/admin/buses', { ownerId: f.ownerId || undefined }, s).catch(() => [] as Bus[]), [f.ownerId]);

  const query: Record<string, string> = { ...reportQuery(def, f), ...(def.id === 'reconciliation' ? { pageSize: '100' } : {}) };
  const data = useAsync((s) => api.get<Array<Record<string, unknown>>>(def.path, query, s), [def.id, JSON.stringify(query)]);

  const rows = useMemo<Array<Record<string, unknown>>>(() => {
    const raw = data.data ?? [];
    if (def.id !== 'reconciliation') return raw;
    return raw.map((r) => ({ kind: r.kind, severity: r.severity, status: r.status, expectedAmount: r.expectedAmount, actualAmount: r.actualAmount, message: r.message }));
  }, [data.data, def.id]);
  const columns = rows.length ? Object.keys(rows[0]) : [];

  const exportAs = (format: 'csv' | 'xlsx') => {
    const qs = new URLSearchParams(reportQuery(def, f, format)).toString();
    return run(() => api.download(`${def.path}?${qs}`, `ipbs-${def.exportName}.${format}`), { success: `${format.toUpperCase()} downloaded.` });
  };

  const has = (k: ReportDef['filters'][number]) => def.filters.includes(k);

  return (
    <>
      <div role="tablist" aria-label="Financial reports" className="mb-4 flex flex-wrap gap-1 rounded-xl bg-white p-1 shadow-card ring-1 ring-line">
        {defs.map((d) => (
          <button key={d.id} role="tab" aria-selected={d.id === def.id} onClick={() => setId(d.id)} className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${d.id === def.id ? 'bg-brand text-white shadow' : 'text-slate-600 hover:bg-slate-100'}`}>{d.label}</button>
        ))}
      </div>
      <Alert tone="info" className="mb-4"><b>{def.label}.</b> {def.basis}</Alert>

      <div className="mb-5 flex flex-wrap items-end gap-3 rounded-card border border-line/70 bg-white p-4 shadow-card">
        {has('date') && (
          <>
            <div><Label htmlFor="fr-from">From</Label><Input id="fr-from" type="date" max={f.to} value={f.from} onChange={(e) => e.target.value && set({ from: e.target.value })} /></div>
            <div><Label htmlFor="fr-to">To</Label><Input id="fr-to" type="date" min={f.from} max={todayIst()} value={f.to} onChange={(e) => e.target.value && set({ to: e.target.value })} /></div>
          </>
        )}
        {has('owner') && isPlatform && <div className="w-56"><Label htmlFor="fr-owner">Owner</Label><OwnerSelect id="fr-owner" allowAll value={f.ownerId ?? ''} onChange={(v) => set({ ownerId: v || undefined, busId: undefined })} /></div>}
        {has('route') && <div className="w-52"><Label htmlFor="fr-route">Route</Label><Select id="fr-route" value={f.routeId ?? ''} onChange={(e) => set({ routeId: e.target.value || undefined })}><option value="">All routes</option>{routes.data?.map((r) => <option key={r.id} value={r.id}>{r.source.name} → {r.destination.name}</option>)}</Select></div>}
        {has('bus') && <div className="w-52"><Label htmlFor="fr-bus">Bus</Label><Select id="fr-bus" value={f.busId ?? ''} onChange={(e) => set({ busId: e.target.value || undefined })}><option value="">All buses</option>{buses.data?.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.registrationNumber})</option>)}</Select></div>}
        {has('granularity') && <div className="w-36"><Label htmlFor="fr-gran">Group by period</Label><Select id="fr-gran" value={f.granularity ?? 'day'} onChange={(e) => set({ granularity: e.target.value as ReportFilters['granularity'] })}><option value="day">Day</option><option value="week">Week</option><option value="month">Month</option></Select></div>}
        {has('groupBy') && def.groupByOptions && <div className="w-36"><Label htmlFor="fr-group">Group by</Label><Select id="fr-group" value={f.groupBy && def.groupByOptions.includes(f.groupBy) ? f.groupBy : def.groupByOptions[0]} onChange={(e) => set({ groupBy: e.target.value as ReportFilters['groupBy'] })}>{def.groupByOptions.map((g) => <option key={g} value={g}>{titleCase(g)}</option>)}</Select></div>}
        <div className="ml-auto flex gap-2">
          {canExport ? (
            <><Button variant="outline" size="sm" loading={busy} onClick={() => exportAs('csv')}><Download className="mr-1 h-4 w-4" /> CSV</Button><Button variant="accent" size="sm" loading={busy} onClick={() => exportAs('xlsx')}><Download className="mr-1 h-4 w-4" /> Excel</Button></>
          ) : <span className="text-xs text-muted">Exports need the “Export reports” permission.</span>}
        </div>
      </div>

      {data.error && <ErrorState message={data.error} onRetry={data.reload} />}
      {data.loading && !data.data && <Skeleton className="h-64 rounded-card" />}
      {data.data && (rows.length === 0 ? <EmptyState title="No data for these filters" description="Try a wider date range or fewer filters." /> : (
        <div className={data.loading ? 'opacity-60 transition-opacity' : ''}>
          <Table minWidth={Math.max(640, columns.length * 130)}>
            <thead className="border-b border-line bg-slate-50"><tr>{columns.map((c) => <th key={c} className={th}>{columnLabel(c)}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {rows.slice(0, 500).map((r, i) => <tr key={i}>{columns.map((c) => <td key={c} className={`${td} ${typeof r[c] === 'number' ? 'text-right tabular-nums' : ''}`}>{cell(c, r[c])}</td>)}</tr>)}
            </tbody>
          </Table>
          {rows.length > 500 && <p className="mt-2 text-sm text-muted">Showing the first 500 of {rows.length} rows. Export for the full list.</p>}
        </div>
      ))}
    </>
  );
}
