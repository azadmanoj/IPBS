import { useEffect, useState } from 'react';
import { Table, td, th } from '@/components/admin-ui';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { Alert, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useSubmit } from '@/hooks/use-submit';
import { api } from '@/lib/api';
import { pricingApi, type PreviewResult } from '@/lib/clients/pricing';
import { buildIst, fmtAmount, fmtDateTime, istParts, todayIst } from '@/lib/format';
import type { SeatMapData, TripSummary } from '@/types/api';

/**
 * Runs the real pricing calculation (rules, rounding, coupon, convenience fee, taxes) for a trip and seats. When a rule id is
 * given, the result is shown next to the price without that rule, so the effect of a draft rule is visible before approval.
 */
export function Simulator({ ruleId }: { ruleId?: string }) {
  const { run, busy } = useSubmit();
  const trips = useAsync((s) => api.page<TripSummary>('/admin/trips', { pageSize: 50, upcomingOnly: true }, s).then((p) => p.items), []);
  const [tripId, setTripId] = useState('');
  const [seatIds, setSeatIds] = useState<string[]>([]);
  const [date, setDate] = useState(todayIst());
  const [time, setTime] = useState(istParts(new Date()).time);
  const [boarding, setBoarding] = useState('');
  const [dropping, setDropping] = useState('');
  const [coupon, setCoupon] = useState('');
  const [result, setResult] = useState<{ withRule: PreviewResult; without: PreviewResult | null } | null>(null);
  const [error, setError] = useState('');

  const map = useAsync((s) => (tripId ? api.get<SeatMapData>(`/admin/trips/${tripId}/seats`, undefined, s) : Promise.resolve(null)), [tripId]);
  const detail = useAsync((s) => (tripId ? api.get<TripSummary & { boardingPoints?: Array<{ id: string; name: string }>; droppingPoints?: Array<{ id: string; name: string }> }>(`/trips/${tripId}`, undefined, s).catch(() => null) : Promise.resolve(null)), [tripId]);
  const seats = map.data?.decks.flatMap((d) => d.seats) ?? [];

  useEffect(() => { setSeatIds([]); setResult(null); setBoarding(''); setDropping(''); }, [tripId]);

  const simulate = async () => {
    setError('');
    if (!tripId) return setError('Choose a trip.');
    if (!seatIds.length) return setError('Choose at least one seat.');
    const base = { tripId, seatIds, at: new Date(buildIst(date, time)).toISOString(), boardingPointId: boarding || undefined, droppingPointId: dropping || undefined, couponCode: coupon.trim().toUpperCase() || undefined };
    const r = await run(async () => {
      const withRule = await pricingApi.preview({ ...base, includeRuleIds: ruleId ? [ruleId] : undefined });
      // For a rule that is already live, "without" would hide it from the live set; only drafts / pending versions are compared.
      const without = ruleId ? await pricingApi.preview(base) : null;
      return { withRule, without };
    });
    if (r.ok) setResult(r.data);
  };

  const fare = result?.withRule.fare;
  const cur = fare?.currency;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Trip" htmlFor="sim-trip">
          <Select id="sim-trip" value={tripId} onChange={(e) => setTripId(e.target.value)}>
            <option value="">Choose a trip…</option>
            {trips.data?.map((t) => <option key={t.id} value={t.id}>{fmtDateTime(t.departureTime)} · {t.route.source} → {t.route.destination} · {t.bus.name}</option>)}
          </Select>
        </Field>
        <Field label="Coupon (optional)" htmlFor="sim-coupon"><Input id="sim-coupon" className="uppercase" value={coupon} onChange={(e) => setCoupon(e.target.value)} /></Field>
        <Field label="Booking date (IST)" htmlFor="sim-date" hint="Pretend the customer books on this date; lead time and holidays follow it."><Input id="sim-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Booking time (IST)" htmlFor="sim-time"><Input id="sim-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
        {detail.data?.boardingPoints && (
          <>
            <Field label="Boarding point" htmlFor="sim-bp"><Select id="sim-bp" value={boarding} onChange={(e) => setBoarding(e.target.value)}><option value="">Not specified</option>{detail.data.boardingPoints.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
            <Field label="Dropping point" htmlFor="sim-dp"><Select id="sim-dp" value={dropping} onChange={(e) => setDropping(e.target.value)}><option value="">Not specified</option>{detail.data.droppingPoints?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          </>
        )}
      </div>
      {tripId && (
        <div>
          <p className="mb-1.5 text-sm font-medium">Seats {map.loading && !map.data && <span className="text-xs text-muted">loading…</span>}</p>
          <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
            {seats.map((s) => (
              <button key={s.id} type="button" aria-pressed={seatIds.includes(s.id)} onClick={() => setSeatIds((cur2) => (cur2.includes(s.id) ? cur2.filter((x) => x !== s.id) : cur2.length < 10 ? [...cur2, s.id] : cur2))}
                className={`rounded-lg border px-2 py-1 text-xs font-bold ${seatIds.includes(s.id) ? 'border-brand bg-brand text-white' : 'border-line bg-white text-slate-700'}`}>{s.seatNumber}</button>
            ))}
          </div>
        </div>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      <Button loading={busy} onClick={simulate}>Calculate fare</Button>

      {busy && !result && <Skeleton className="h-32" />}
      {result && fare && (
        <div className="space-y-4" aria-live="polite">
          <Table minWidth={560}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Seat', 'Base fare', 'Adjustments', ...(result.without ? ['Without this rule'] : []), 'Final fare'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {result.withRule.seats.map((s) => (
                <tr key={s.seatId}>
                  <td className={`${td} font-bold`}>{s.seatNumber}</td>
                  <td className={td}>{fmtAmount(s.basePrice, cur)}</td>
                  <td className={`${td} text-xs`}>{s.adjustments.length ? s.adjustments.map((a) => <p key={`${a.ruleId}${a.actionType}`}>{a.ruleName}: <b className={a.amount < 0 ? 'text-success' : ''}>{a.amount > 0 ? '+' : ''}{fmtAmount(a.amount, cur)}</b></p>) : <span className="text-muted">none</span>}</td>
                  {result.without && <td className={td}>{fmtAmount(result.without.seats.find((x) => x.seatId === s.seatId)?.finalPrice ?? 0, cur)}</td>}
                  <td className={`${td} font-bold text-brand`}>{fmtAmount(s.finalPrice, cur)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
          <dl className="max-w-sm space-y-1.5 text-sm">
            {([['Fare after rules', fare.baseFare], ['Coupon discount' + (fare.couponCode ? ` (${fare.couponCode})` : ''), fare.discount ? -fare.discount : 0], ['Convenience fee', fare.convenienceFee]] as const).map(([l, v]) => <div key={l} className="flex justify-between"><dt className="text-muted">{l}</dt><dd>{fmtAmount(v, cur)}</dd></div>)}
            {fare.taxBreakdown.map((t) => <div key={t.code} className="flex justify-between"><dt className="text-muted">{t.name} ({t.percent}%)</dt><dd>{fmtAmount(t.amount, cur)}</dd></div>)}
            <div className="flex justify-between border-t border-dashed border-line pt-2 text-base font-extrabold text-brand"><dt>Customer pays</dt><dd>{fmtAmount(fare.totalAmount, cur)}</dd></div>
            {result.without && <div className="flex justify-between text-xs text-muted"><dt>Without this rule</dt><dd>{fmtAmount(result.without.fare.totalAmount, cur)} ({fare.totalAmount - result.without.fare.totalAmount >= 0 ? '+' : ''}{fmtAmount(fare.totalAmount - result.without.fare.totalAmount, cur)})</dd></div>}
          </dl>
          <p className="text-xs text-muted">Rules applied: {result.withRule.rulesApplied.length ? result.withRule.rulesApplied.map((r) => `${r.ruleName} (priority ${r.priority})`).join(' → ') : 'none'} · evaluated {fmtDateTime(result.withRule.evaluatedAt)}</p>
        </div>
      )}
    </div>
  );
}
