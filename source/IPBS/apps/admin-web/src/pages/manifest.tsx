import { ArrowLeft, Clock, Printer, UserCheck, Users, Wallet } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { PageHeader, StatCard, Table, td, th } from '@/components/admin-ui';
import { Button } from '@/components/ui/button';
import { Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCrumb } from '@/hooks/use-breadcrumb';
import { manifestApi } from '@/lib/clients/ops';
import { fmtDateTime, moneyPrecise, titleCase } from '@/lib/format';

/** Passenger manifest of one trip. Needs passenger access and visibility of all bookings; the backend refuses everyone else. */
export default function ManifestPage() {
  const { tripId = '' } = useParams();
  const { data, loading, error, reload } = useAsync((s) => manifestApi.get(tripId, s), [tripId]);
  useCrumb(data ? `${data.trip.route} manifest` : null);

  return (
    <>
      <PageHeader
        title="Passenger manifest"
        description={data ? `${data.trip.route} · ${fmtDateTime(data.trip.departureTime)} · ${data.trip.bus.name} (${data.trip.bus.registrationNumber})` : undefined}
        actions={<><Button asChild variant="ghost"><Link to="/trips"><ArrowLeft className="h-4 w-4" /> Trips</Link></Button><Button variant="outline" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button></>}
      />
      {error && <ErrorState message={error} onRetry={reload} />}
      {loading && !data && <Skeleton className="h-72 rounded-card" />}
      {data && (
        <>
          <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="Passengers" value={data.summary.passengers} hint={`${data.summary.bookings} bookings`} icon={<Users className="h-5 w-5" />} />
            <StatCard label="Boarded" value={`${data.summary.boarded} / ${data.summary.passengers}`} hint="Marked at boarding" icon={<UserCheck className="h-5 w-5" />} tone="success" />
            <StatCard label="Collected" value={moneyPrecise(data.summary.totalCollected)} icon={<Wallet className="h-5 w-5" />} tone="accent" />
            <StatCard label="Balance due" value={moneyPrecise(data.summary.totalBalanceDue)} icon={<Clock className="h-5 w-5" />} tone={data.summary.totalBalanceDue ? 'danger' : 'success'} />
          </div>
          <Table minWidth={900}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Seat', 'Passenger', 'Age / gender', 'Mobile', 'PNR', 'Boarding → Dropping', 'Payment', 'Boarded'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {data.rows.length === 0 && <tr><td className={`${td} text-center text-muted`} colSpan={8}>No confirmed passengers yet.</td></tr>}
              {data.rows.map((r) => (
                <tr key={`${r.pnr}-${r.seatNumber}`}>
                  <td className={`${td} font-bold text-brand`}>{r.seatNumber}</td>
                  <td className={`${td} font-semibold`}>{r.passengerName}</td>
                  <td className={td}>{r.age} · {titleCase(r.gender)}</td>
                  <td className={td}>{r.mobile ?? '—'}</td>
                  <td className={`${td} font-mono text-xs`}>{r.pnr}<p className="font-sans text-muted">{titleCase(r.source)}</p></td>
                  <td className={`${td} text-xs`}>{r.boardingPoint} → {r.droppingPoint}</td>
                  <td className={td}><Badge tone={r.balanceDue > 0 ? 'warning' : 'success'}>{r.balanceDue > 0 ? `Due ${moneyPrecise(r.balanceDue)}` : 'Paid'}</Badge></td>
                  <td className={td}>{r.boarded ? <Badge tone="success">Boarded</Badge> : <span className="text-xs text-muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
    </>
  );
}
