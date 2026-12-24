import { CheckCircle2, Download, Lock, Ticket } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageHeader } from '@/components/admin-ui';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Alert, Card, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useSubmit } from '@/hooks/use-submit';
import { api } from '@/lib/api';
import { OFFLINE_PAYMENT_METHODS, OFFLINE_SOURCES, PAYMENT_METHOD_LABELS, sellApi, type FareQuote, type OfflinePaymentMethod, type OfflineSource } from '@/lib/clients/ops';
import { fmtDateTime, moneyPrecise, titleCase } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { SeatMapData, TripSeat, TripSummary } from '@/types/api';

interface PassengerForm { name: string; age: string; gender: 'MALE' | 'FEMALE' | 'OTHER'; mobile: string }
const blank = (): PassengerForm => ({ name: '', age: '', gender: 'MALE', mobile: '' });
const NAME = /^[A-Za-z][A-Za-z .'-]{1,59}$/;
const PHONE = /^[6-9]\d{9}$/;

/**
 * Counter / agent / walk-in sale. It goes through the same central booking service as online bookings: the server prices the
 * seats, takes the seat locks, confirms the booking and posts it to the ledger. Nothing here sends a price the server trusts.
 */
export default function SellPage() {
  const { run, busy } = useSubmit();
  const trips = useAsync((s) => api.page<TripSummary>('/admin/trips', { pageSize: 50, upcomingOnly: true }, s), []);
  const [tripId, setTripId] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [passengers, setPassengers] = useState<Record<string, PassengerForm>>({});
  const [boardingId, setBoardingId] = useState('');
  const [droppingId, setDroppingId] = useState('');
  const [contact, setContact] = useState({ name: '', phone: '', email: '' });
  const [source, setSource] = useState<OfflineSource>('WALK_IN');
  const [method, setMethod] = useState<OfflinePaymentMethod>('CASH');
  const [amount, setAmount] = useState('');
  const [coupon, setCoupon] = useState('');
  const [touched, setTouched] = useState(false);
  const [quote, setQuote] = useState<FareQuote | null>(null);
  const [quoteError, setQuoteError] = useState('');
  const [done, setDone] = useState<{ id: string; pnr: string; total: number; paid: number; due: number } | null>(null);

  const map = useAsync((s) => (tripId ? api.get<SeatMapData>(`/admin/trips/${tripId}/seats`, undefined, s) : Promise.resolve(null)), [tripId]);
  const points = useAsync((s) => (tripId ? sellApi.tripPoints(tripId, s) : Promise.resolve(null)), [tripId]);
  const seats = useMemo(() => map.data?.decks.flatMap((d) => d.seats) ?? [], [map.data]);
  const chosen = useMemo(() => selected.map((id) => seats.find((s) => s.id === id)).filter((s): s is TripSeat => !!s), [selected, seats]);
  const template = useMemo(() => {
    if (!map.data) return '';
    const used = new Set(seats.map((s) => s.colIndex));
    return Array.from({ length: map.data.layout.columns }, (_, c) => (used.has(c) ? 'minmax(0,1fr)' : '1rem')).join(' ');
  }, [map.data, seats]);

  useEffect(() => { setSelected([]); setQuote(null); setBoardingId(''); setDroppingId(''); }, [tripId]);
  useEffect(() => {
    if (points.data) { setBoardingId(points.data.boardingPoints[0]?.id ?? ''); setDroppingId(points.data.droppingPoints[0]?.id ?? ''); }
  }, [points.data]);

  // The server prices the seats; the total shown (and prefilled as the amount) always comes from this quote.
  useEffect(() => {
    if (!tripId || selected.length === 0) { setQuote(null); setQuoteError(''); return; }
    let live = true;
    sellApi.quote(tripId, selected, coupon.trim().toUpperCase()).then((q) => { if (live) { setQuote(q); setQuoteError(''); setAmount(String(q.totalAmount)); } }).catch((e) => { if (live) { setQuote(null); setQuoteError(e instanceof Error ? e.message : 'Could not price these seats.'); } });
    return () => { live = false; };
  }, [tripId, selected, coupon]);

  const toggle = (s: TripSeat) => {
    if (s.status !== 'AVAILABLE' && s.status !== 'RESERVED') return;
    setSelected((cur) => (cur.includes(s.id) ? cur.filter((x) => x !== s.id) : cur.length >= 10 ? cur : [...cur, s.id]));
    setPassengers((cur) => (cur[s.id] ? cur : { ...cur, [s.id]: blank() }));
  };

  const errors = useMemo(() => {
    const e: string[] = [];
    if (!tripId) e.push('Choose a trip.');
    if (!selected.length) e.push('Select at least one seat.');
    if (!boardingId || !droppingId) e.push('Choose the boarding and dropping points.');
    for (const s of chosen) {
      const p = passengers[s.id] ?? blank();
      if (!NAME.test(p.name.trim())) e.push(`Seat ${s.seatNumber}: enter the passenger's name.`);
      if (!/^\d{1,3}$/.test(p.age) || Number(p.age) > 130) e.push(`Seat ${s.seatNumber}: enter a valid age.`);
      if (p.mobile && !PHONE.test(p.mobile)) e.push(`Seat ${s.seatNumber}: mobile must be 10 digits.`);
    }
    if (contact.name.trim().length < 2) e.push('Enter the contact name.');
    if (!PHONE.test(contact.phone)) e.push('Enter a valid 10-digit contact mobile number.');
    if (contact.email && !/^\S+@\S+\.\S+$/.test(contact.email)) e.push('Enter a valid contact email.');
    const amt = Number(amount);
    if (!amount || Number.isNaN(amt) || amt <= 0) e.push('Enter the amount received.');
    else if (quote && amt > quote.totalAmount) e.push('The amount received cannot exceed the fare.');
    if (!quote) e.push(quoteError || 'Waiting for the fare.');
    return e;
  }, [tripId, selected, boardingId, droppingId, chosen, passengers, contact, amount, quote, quoteError]);

  const submit = async () => {
    setTouched(true);
    if (errors.length) return;
    const r = await run(() => sellApi.create({
      tripId, seatIds: selected, boardingPointId: boardingId, droppingPointId: droppingId,
      passengers: chosen.map((s) => { const p = passengers[s.id]; return { seatId: s.id, name: p.name.trim(), age: Number(p.age), gender: p.gender, ...(p.mobile ? { mobile: p.mobile } : {}) }; }),
      contact: { name: contact.name.trim(), phone: contact.phone, ...(contact.email ? { email: contact.email } : {}) },
      source, couponCode: coupon.trim().toUpperCase() || undefined, payment: { method, amount: Number(amount) },
    }));
    if (!r.ok) { map.reload(); return; }
    setDone({ id: r.data.id, pnr: r.data.pnr, total: r.data.fare.totalAmount, paid: r.data.amountPaid, due: r.data.balanceDue });
    setSelected([]); setPassengers({}); setQuote(null); setTouched(false); setContact({ name: '', phone: '', email: '' }); setCoupon('');
    map.reload();
  };

  return (
    <>
      <PageHeader title="New booking" description="Sell seats at the counter, by phone or through an agent. The server prices the seats and records the payment you received." />
      {trips.error && <ErrorState message={trips.error} onRetry={trips.reload} />}
      {trips.loading && !trips.data && <Skeleton className="h-40 rounded-card" />}
      {trips.data && trips.data.items.length === 0 && <EmptyState title="No upcoming trips" description="Schedule a trip first; seats can be sold once it exists." action={<Button asChild><Link to="/trips">Go to trips</Link></Button>} />}
      {trips.data && trips.data.items.length > 0 && (
        <div className="grid gap-6 xl:grid-cols-[1.2fr_1fr]">
          <div className="space-y-6">
            <Card className="p-5">
              <Field label="Trip" htmlFor="sell-trip">
                <Select id="sell-trip" value={tripId} onChange={(e) => setTripId(e.target.value)}>
                  <option value="">Select a trip</option>
                  {trips.data.items.map((t) => <option key={t.id} value={t.id}>{fmtDateTime(t.departureTime)} · {t.route.source} → {t.route.destination} · {t.bus.name} ({t.availableSeats} free)</option>)}
                </Select>
              </Field>
            </Card>
            {tripId && (
              <Card className="p-5">
                <h2 className="mb-1 text-lg font-bold">Seats</h2>
                <p className="mb-4 text-sm text-muted">Click available seats to add them (up to 10).</p>
                {map.error && <ErrorState message={map.error} onRetry={map.reload} />}
                {map.loading && !map.data && <Skeleton className="h-56" />}
                {map.data && (
                  <div className="grid gap-4 md:grid-cols-2">
                    {map.data.decks.map((deck) => (
                      <div key={deck.deck} className="rounded-2xl border border-line bg-slate-50/70 p-3">
                        <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-brand">{map.data!.decks.length > 1 ? `${titleCase(deck.deck)} deck` : 'Seats'}</h3>
                        <div className="grid gap-2" style={{ gridTemplateColumns: template }}>
                          {deck.seats.map((s) => {
                            const on = selected.includes(s.id);
                            return (
                              <button key={s.id} type="button" disabled={s.status !== 'AVAILABLE' && s.status !== 'RESERVED'} aria-pressed={on} aria-label={`Seat ${s.seatNumber}, ${s.status.toLowerCase()}${s.status === 'RESERVED' ? ` for ${s.reservedFor ?? ''}` : ''}, ${moneyPrecise(s.price)}`}
                                onClick={() => toggle(s)} style={{ gridColumnStart: s.colIndex + 1, gridRowStart: s.rowIndex + 1 }}
                                className={cn('flex min-h-[56px] flex-col items-center justify-center rounded-lg border-2 px-1 text-[11px] font-bold transition',
                                  on ? 'border-brand bg-brand text-white' : s.status === 'RESERVED' ? 'border-violet-400 bg-violet-100 text-violet-800 hover:border-violet-600' : s.status === 'AVAILABLE' ? 'border-brand/40 bg-white text-brand hover:border-brand hover:bg-brand-50' : s.status === 'BOOKED' ? 'cursor-not-allowed border-slate-300 bg-slate-200 text-slate-500' : 'cursor-not-allowed border-amber-300 bg-amber-100 text-amber-800')}>
                                <span className="flex items-center gap-0.5">{(s.status === 'LOCKED' || s.status === 'BLOCKED') && <Lock className="h-3 w-3" />}{s.seatNumber}</span>
                                <span className="text-[10px] font-medium opacity-80">{moneyPrecise(s.price)}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            )}
          </div>

          <div className="space-y-6">
            {chosen.length > 0 && (
              <Card className="p-5">
                <h2 className="mb-3 text-lg font-bold">Passengers</h2>
                <div className="space-y-4">
                  {chosen.map((s) => {
                    const p = passengers[s.id] ?? blank();
                    const set = (patch: Partial<PassengerForm>) => setPassengers((cur) => ({ ...cur, [s.id]: { ...p, ...patch } }));
                    return (
                      <fieldset key={s.id} className="rounded-xl border border-line p-3">
                        <legend className="px-1 text-sm font-bold text-brand">Seat {s.seatNumber}</legend>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <Field label="Name" htmlFor={`pn-${s.id}`}><Input id={`pn-${s.id}`} value={p.name} onChange={(e) => set({ name: e.target.value })} /></Field>
                          <Field label="Age" htmlFor={`pa-${s.id}`}><Input id={`pa-${s.id}`} inputMode="numeric" maxLength={3} value={p.age} onChange={(e) => set({ age: e.target.value })} /></Field>
                          <Field label="Gender" htmlFor={`pg-${s.id}`}><Select id={`pg-${s.id}`} value={p.gender} onChange={(e) => set({ gender: e.target.value as PassengerForm['gender'] })}><option value="MALE">Male</option><option value="FEMALE">Female</option><option value="OTHER">Other</option></Select></Field>
                          <Field label="Mobile (optional)" htmlFor={`pm-${s.id}`}><Input id={`pm-${s.id}`} inputMode="numeric" maxLength={10} value={p.mobile} onChange={(e) => set({ mobile: e.target.value })} /></Field>
                        </div>
                      </fieldset>
                    );
                  })}
                </div>
              </Card>
            )}

            {chosen.length > 0 && (
              <Card className="p-5">
                <h2 className="mb-3 text-lg font-bold">Journey &amp; contact</h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Boarding point" htmlFor="sell-bp"><Select id="sell-bp" value={boardingId} onChange={(e) => setBoardingId(e.target.value)}>{points.data?.boardingPoints.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
                  <Field label="Dropping point" htmlFor="sell-dp"><Select id="sell-dp" value={droppingId} onChange={(e) => setDroppingId(e.target.value)}>{points.data?.droppingPoints.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
                  <Field label="Contact name" htmlFor="sell-cn"><Input id="sell-cn" value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} /></Field>
                  <Field label="Contact mobile" htmlFor="sell-cp"><Input id="sell-cp" inputMode="numeric" maxLength={10} value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} /></Field>
                  <Field label="Contact email (optional)" htmlFor="sell-ce"><Input id="sell-ce" type="email" value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} /></Field>
                  <Field label="Sold as" htmlFor="sell-src"><Select id="sell-src" value={source} onChange={(e) => setSource(e.target.value as OfflineSource)}>{OFFLINE_SOURCES.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</Select></Field>
                </div>
              </Card>
            )}

            {chosen.length > 0 && (
              <Card className="p-5">
                <h2 className="mb-3 text-lg font-bold">Fare &amp; payment received</h2>
                <Field label="Coupon (optional)" htmlFor="sell-coupon"><Input id="sell-coupon" className="uppercase" value={coupon} onChange={(e) => setCoupon(e.target.value)} /></Field>
                {quoteError && <Alert tone="danger" className="mt-3">{quoteError}</Alert>}
                {quote && (
                  <dl className="mt-4 space-y-1.5 text-sm">
                    {([['Base fare', quote.baseFare], ['Discount', -quote.discount], ['Taxes', quote.taxes], ['Convenience fee', quote.convenienceFee]] as const).map(([l, v]) => <div key={l} className="flex justify-between"><dt className="text-muted">{l}</dt><dd>{moneyPrecise(v)}</dd></div>)}
                    <div className="flex justify-between border-t border-dashed border-line pt-2 text-base font-extrabold text-brand"><dt>Total</dt><dd>{moneyPrecise(quote.totalAmount)}</dd></div>
                  </dl>
                )}
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <Field label="Payment method" htmlFor="sell-pm"><Select id="sell-pm" value={method} onChange={(e) => setMethod(e.target.value as OfflinePaymentMethod)}>{OFFLINE_PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}</Select></Field>
                  <Field label="Amount received" htmlFor="sell-amt" hint={quote && Number(amount) < quote.totalAmount ? 'Less than the fare: recorded as a part payment with a balance due.' : undefined}><Input id="sell-amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
                </div>
                {touched && errors.length > 0 && <Alert tone="danger" className="mt-4"><ul className="list-disc pl-4">{errors.map((e) => <li key={e}>{e}</li>)}</ul></Alert>}
                <Button className="mt-4 w-full" loading={busy} onClick={submit}><Ticket className="h-4 w-4" /> Confirm booking</Button>
              </Card>
            )}
          </div>
        </div>
      )}

      <Dialog open={!!done} onClose={() => setDone(null)} title="Booking confirmed">
        {done && (
          <div className="space-y-4 text-sm">
            <p className="flex items-center gap-2 text-base font-bold text-success"><CheckCircle2 className="h-5 w-5" /> PNR <span className="font-mono text-brand">{done.pnr}</span></p>
            <p>Total {moneyPrecise(done.total)} · received {moneyPrecise(done.paid)}{done.due > 0 && <> · <b className="text-danger">balance due {moneyPrecise(done.due)}</b></>}</p>
            <div className="flex flex-wrap justify-end gap-3">
              <Button variant="outline" onClick={() => run(() => sellApi.ticket(done.id, done.pnr))}><Download className="h-4 w-4" /> Download ticket</Button>
              <Button asChild variant="outline"><Link to={`/bookings?pnr=${done.pnr}`}>View booking</Link></Button>
              <Button onClick={() => setDone(null)}>Sell another</Button>
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}
