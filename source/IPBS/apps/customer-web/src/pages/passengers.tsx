import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight, BadgePercent, MapPin, ShieldCheck, UserRound } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { FareBreakdown, HoldTimer } from '@/components/booking/fare';
import { BookingSteps } from '@/components/booking/steps';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { Alert, Card, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync, useCountdown } from '@/hooks/use-async';
import { api, ApiError, errorMessage } from '@/lib/api';
import { formatDate, formatINR, formatTime, seatTypeLabel } from '@/lib/format';
import type { Booking, FareBreakdown as Fare, TripSummary } from '@/lib/types';
import { describeRefundSlabs, limits, usePublicConfig } from '@/lib/runtime-config';
import { cn } from '@/lib/utils';
import { useAppDispatch, useAppSelector } from '@/store';
import { clearDraft, saveForm, setBookingId, setLockExpiry } from '@/store/booking-slice';

const mobile = z.string().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit mobile number');
const email = z.string().trim().min(1, 'Email is required').email('Enter a valid email address');
const personName = z
  .string()
  .trim()
  .min(2, 'Enter the full name')
  .max(60)
  .regex(/^[A-Za-z][A-Za-z .'-]*$/, 'Use letters only');

const schema = z.object({
  boardingPointId: z.string().min(1, 'Select a boarding point'),
  droppingPointId: z.string().min(1, 'Select a dropping point'),
  contact: z.object({ name: personName, phone: mobile, email }),
  passengers: z.array(
    z.object({
      name: personName,
      age: z.string().refine((v) => /^\d+$/.test(v) && +v >= limits.ageMin && +v <= limits.ageMax, () => ({ message: `Age must be between ${limits.ageMin} and ${limits.ageMax}` })),
      gender: z.enum(['MALE', 'FEMALE', 'OTHER'], { errorMap: () => ({ message: 'Select gender' }) }),
      mobile,
      email,
    }),
  ),
});
type FormValues = z.infer<typeof schema>;

/** Stable hash so that identical re-submissions are idempotent but edited details create a new attempt. */
function hash(input: string) {
  let h = 5381;
  for (let i = 0; i < input.length; i++) h = ((h << 5) + h + input.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export default function PassengersPage() {
  const draft = useAppSelector((s) => s.booking);
  const user = useAppSelector((s) => s.auth.user);
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const toast = useToast();
  const { expired } = useCountdown(draft.lockExpiresAt);

  const hasDraft = !!draft.tripId && draft.seats.length > 0;
  const trip = useAsync((signal) => (draft.tripId ? api.get<TripSummary>(`/trips/${draft.tripId}`, undefined, signal) : Promise.resolve(null)), [draft.tripId]);

  const [fare, setFare] = useState<Fare | null>(null);
  const [fareError, setFareError] = useState('');
  const [couponInput, setCouponInput] = useState(draft.couponCode);
  const [couponMsg, setCouponMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [priceChanged, setPriceChanged] = useState<{ from: number; to: number } | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [termsError, setTermsError] = useState(false);
  const cfg = usePublicConfig();
  const slabs = describeRefundSlabs(cfg?.['cancellation.refund_slabs']);
  const allowRequest = cfg?.['cancellation.allow_customer_request'];

  const defaults = useMemo<FormValues>(
    () => ({
      boardingPointId: draft.boardingPointId,
      droppingPointId: draft.droppingPointId,
      contact: {
        name: draft.contact.name || user?.name || '',
        phone: draft.contact.phone || user?.phone || '',
        email: draft.contact.email || user?.email || '',
      },
      passengers: draft.seats.map((s) => ({
        name: draft.passengers[s.id]?.name ?? '',
        age: draft.passengers[s.id]?.age ?? '',
        gender: (draft.passengers[s.id]?.gender ?? '') as 'MALE',
        mobile: draft.passengers[s.id]?.mobile ?? '',
        email: draft.passengers[s.id]?.email ?? '',
      })),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const {
    register,
    handleSubmit,
    getValues,
    setValue,
    watch,
    formState: { errors },
  } = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: defaults, mode: 'onTouched' });

  const seatIds = draft.seats.map((s) => s.id).join(',');
  const boardingId = watch('boardingPointId');
  const droppingId = watch('droppingPointId');

  const loadQuote = async (code: string) => {
    if (!draft.tripId) return;
    try {
      // Pricing rules can depend on the boarding / dropping point, so the quote uses the points currently selected.
      const q = await api.post<Fare>('/bookings/quote', {
        tripId: draft.tripId, seatIds: draft.seats.map((s) => s.id), couponCode: code || undefined,
        boardingPointId: getValues('boardingPointId') || undefined, droppingPointId: getValues('droppingPointId') || undefined,
      });
      setFare(q);
      setFareError('');
      return q;
    } catch (e) {
      if (code) throw e;
      setFareError(errorMessage(e));
    }
  };

  useEffect(() => {
    if (hasDraft) void loadQuote(draft.couponCode).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seatIds, boardingId, droppingId]);

  // Default boarding/dropping to the first point once the trip loads.
  useEffect(() => {
    const t = trip.data;
    if (!t) return;
    if (!getValues('boardingPointId')) setValue('boardingPointId', t.boardingPoints[0]?.id ?? '');
    if (!getValues('droppingPointId')) setValue('droppingPointId', t.droppingPoints[t.droppingPoints.length - 1]?.id ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip.data]);

  if (!hasDraft) return <Navigate to="/" replace />;

  const applyCoupon = async () => {
    const code = couponInput.trim().toUpperCase();
    if (!code) {
      dispatch(saveForm({ ...snapshot(), couponCode: '' }));
      setCouponMsg(null);
      await loadQuote('');
      return;
    }
    try {
      const q = await loadQuote(code);
      dispatch(saveForm({ ...snapshot(), couponCode: code }));
      setCouponMsg({ ok: true, text: `${code} applied – you save ${formatINR(q?.discount ?? 0)}.` });
    } catch (e) {
      setCouponMsg({ ok: false, text: errorMessage(e) });
    }
  };

  const snapshot = () => {
    const v = getValues();
    return {
      boardingPointId: v.boardingPointId,
      droppingPointId: v.droppingPointId,
      contact: v.contact,
      couponCode: draft.couponCode,
      passengers: Object.fromEntries(draft.seats.map((s, i) => [s.id, v.passengers[i]])) as never,
    };
  };

  const onSubmit = async (values: FormValues) => {
    if (expired) return;
    if (!agreed) {
      setTermsError(true);
      return;
    }
    setSubmitting(true);
    const passengers = draft.seats.map((s, i) => ({ seatId: s.id, ...values.passengers[i], age: Number(values.passengers[i].age) }));
    try {
      const booking = await api.post<Booking>('/bookings', {
        tripId: draft.tripId,
        boardingPointId: values.boardingPointId,
        droppingPointId: values.droppingPointId,
        passengers,
        contactName: values.contact.name,
        contactPhone: values.contact.phone,
        contactEmail: values.contact.email,
        couponCode: draft.couponCode || undefined,
        // The server refuses the booking if the price is no longer the one the customer reviewed.
        expectedTotal: fare?.totalAmount,
        idempotencyKey: `web-${hash(JSON.stringify({ t: draft.tripId, passengers, v: values.boardingPointId + values.droppingPointId + values.contact.phone, c: draft.couponCode }))}`,
      });
      dispatch(saveForm({ ...snapshot() }));
      dispatch(setBookingId(booking.id));
      dispatch(setLockExpiry(booking.lockExpiresAt));
      navigate('/booking/payment');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'PRICE_CHANGED') {
        const d = e.details as { expectedTotal: number; currentTotal: number; fare: Fare };
        setPriceChanged({ from: d.expectedTotal, to: d.currentTotal });
        setFare(d.fare);
        setAgreed(false);
        return;
      }
      toast.error(errorMessage(e));
      if (e instanceof ApiError && (e.code === 'SEAT_LOCK_EXPIRED' || e.code === 'TRIP_DEPARTED')) {
        dispatch(setLockExpiry(new Date(0).toISOString()));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const t = trip.data;

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <BookingSteps current={2} />

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">Passenger details</h1>
        <HoldTimer expiresAt={draft.lockExpiresAt} />
      </div>

      {expired && (
        <Alert tone="danger" className="mt-4">
          Your seat hold has expired. <Link to={t ? `/bus/${t.id}/seats` : '/'} className="font-bold underline" onClick={() => dispatch(clearDraft())}>Select seats again</Link> to continue.
        </Alert>
      )}
      {trip.error && <div className="mt-6"><ErrorState message={trip.error} onRetry={trip.reload} /></div>}

      <form onSubmit={handleSubmit(onSubmit)} noValidate className="mt-6 grid gap-6 lg:grid-cols-[1fr_380px]">
        <div className="space-y-6">
          <Card className="p-5 sm:p-6">
            <h2 className="mb-4 flex items-center gap-2 text-lg font-bold"><MapPin className="h-5 w-5 text-accent" /> Boarding & dropping</h2>
            {!t ? <Skeleton className="h-24" /> : (
              <div className="grid gap-5 md:grid-cols-2">
                <Field label="Boarding point" htmlFor="boarding" error={errors.boardingPointId?.message}>
                  <Select id="boarding" invalid={!!errors.boardingPointId} {...register('boardingPointId')}>
                    {t.boardingPoints.map((p) => <option key={p.id} value={p.id}>{p.name} · {formatTime(p.time)}</option>)}
                  </Select>
                </Field>
                <Field label="Dropping point" htmlFor="dropping" error={errors.droppingPointId?.message}>
                  <Select id="dropping" invalid={!!errors.droppingPointId} {...register('droppingPointId')}>
                    {t.droppingPoints.map((p) => <option key={p.id} value={p.id}>{p.name} · {formatTime(p.time)}</option>)}
                  </Select>
                </Field>
              </div>
            )}
          </Card>

          <Card className="p-5 sm:p-6">
            <h2 className="mb-1 text-lg font-bold">Contact details</h2>
            <p className="mb-4 text-sm text-muted">Your ticket and journey updates are sent here.</p>
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Full name" htmlFor="c-name" error={errors.contact?.name?.message}>
                <Input id="c-name" autoComplete="name" invalid={!!errors.contact?.name} {...register('contact.name')} />
              </Field>
              <Field label="Mobile number" htmlFor="c-phone" error={errors.contact?.phone?.message}>
                <Input id="c-phone" inputMode="numeric" maxLength={10} autoComplete="tel-national" placeholder="10-digit number" invalid={!!errors.contact?.phone} {...register('contact.phone')} />
              </Field>
              <Field label="Email address" htmlFor="c-email" error={errors.contact?.email?.message}>
                <Input id="c-email" type="email" autoComplete="email" invalid={!!errors.contact?.email} {...register('contact.email')} />
              </Field>
            </div>
          </Card>

          {draft.seats.map((seat, i) => {
            const e = errors.passengers?.[i];
            return (
              <Card key={seat.id} className="p-5 sm:p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-lg font-bold"><UserRound className="h-5 w-5 text-accent" /> Passenger {i + 1}</h2>
                  <span className="rounded-full bg-brand-50 px-3 py-1 text-sm font-semibold text-brand">
                    Seat {seat.seatNumber} · {seatTypeLabel(seat.seatType)} · {formatINR(seat.price)}
                  </span>
                </div>
                <div className="grid gap-4 md:grid-cols-6">
                  <Field label="Full name" htmlFor={`p${i}-name`} error={e?.name?.message} className="md:col-span-3">
                    <Input id={`p${i}-name`} autoComplete="off" invalid={!!e?.name} {...register(`passengers.${i}.name`)} />
                  </Field>
                  <Field label="Age" htmlFor={`p${i}-age`} error={e?.age?.message} className="md:col-span-1">
                    <Input id={`p${i}-age`} inputMode="numeric" maxLength={3} invalid={!!e?.age} {...register(`passengers.${i}.age`)} />
                  </Field>
                  <Field label="Gender" htmlFor={`p${i}-gender`} error={e?.gender?.message} className="md:col-span-2">
                    <Select id={`p${i}-gender`} invalid={!!e?.gender} defaultValue="" {...register(`passengers.${i}.gender`)}>
                      <option value="" disabled>Select</option>
                      <option value="MALE">Male</option>
                      <option value="FEMALE">Female</option>
                      <option value="OTHER">Other</option>
                    </Select>
                  </Field>
                  <Field label="Mobile number" htmlFor={`p${i}-mobile`} error={e?.mobile?.message} className="md:col-span-3">
                    <Input id={`p${i}-mobile`} inputMode="numeric" maxLength={10} invalid={!!e?.mobile} {...register(`passengers.${i}.mobile`)} />
                  </Field>
                  <Field label="Email address" htmlFor={`p${i}-email`} error={e?.email?.message} className="md:col-span-3">
                    <Input id={`p${i}-email`} type="email" invalid={!!e?.email} {...register(`passengers.${i}.email`)} />
                  </Field>
                </div>
                {i === 0 && (
                  <button
                    type="button"
                    className="mt-3 text-sm font-semibold text-brand hover:underline"
                    onClick={() => {
                      const c = getValues('contact');
                      setValue('passengers.0.name', c.name, { shouldValidate: true });
                      setValue('passengers.0.mobile', c.phone, { shouldValidate: true });
                      setValue('passengers.0.email', c.email, { shouldValidate: true });
                    }}
                  >
                    Same as contact details
                  </button>
                )}
              </Card>
            );
          })}
        </div>

        <aside>
          <Card className="sticky top-24 p-5 sm:p-6">
            <h2 className="text-lg font-bold">Booking summary</h2>
            {t ? (
              <div className="mt-3 space-y-1 rounded-xl bg-brand-50 p-4 text-sm">
                <p className="font-bold text-brand">{t.route.source} → {t.route.destination}</p>
                <p className="text-slate-600">{formatDate(t.departureTime)} · {formatTime(t.departureTime)}</p>
                <p className="text-slate-600">{t.bus.name}</p>
              </div>
            ) : <Skeleton className="mt-3 h-24" />}

            <p className="mt-4 text-sm text-muted">Seats</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {draft.seats.map((s) => <span key={s.id} className="rounded-lg bg-white px-2.5 py-1 text-sm font-bold text-brand ring-1 ring-brand/30">{s.seatNumber}</span>)}
            </div>

            <div className="mt-5">
              <label htmlFor="coupon" className="mb-1.5 flex items-center gap-1.5 text-sm font-medium"><BadgePercent className="h-4 w-4 text-accent" /> Have a coupon?</label>
              <div className="flex gap-2">
                <Input id="coupon" placeholder="e.g. WELCOME10" value={couponInput} onChange={(e) => setCouponInput(e.target.value.toUpperCase())} />
                <Button type="button" variant="outline" onClick={applyCoupon}>Apply</Button>
              </div>
              {couponMsg && <p role="status" className={cn('mt-1.5 text-xs font-medium', couponMsg.ok ? 'text-success' : 'text-danger')}>{couponMsg.text}</p>}
            </div>

            <div className="mt-5 border-t border-line pt-5">
              {fare ? <FareBreakdown fare={fare} /> : fareError ? <p className="text-sm text-danger">{fareError}</p> : <Skeleton className="h-32" />}
            </div>

            {priceChanged && (
              <Alert tone="warning" className="mt-4">
                The fare changed from <b>{formatINR(priceChanged.from, { decimals: true })}</b> to <b>{formatINR(priceChanged.to, { decimals: true })}</b> while you were booking. Please review the updated total and confirm again.
              </Alert>
            )}

            <div className="mt-5 rounded-xl border border-line p-4 text-sm" aria-label="Terms">
              <p className="flex items-center gap-1.5 font-bold"><ShieldCheck className="h-4 w-4 text-accent" /> Cancellation &amp; refund terms</p>
              {slabs.length ? (
                <ul className="mt-2 list-disc space-y-0.5 pl-5 text-slate-700">{slabs.map((x) => <li key={x}>{x}</li>)}</ul>
              ) : <p className="mt-2 text-slate-700">Refunds follow the cancellation policy.</p>}
              {allowRequest === false && <p className="mt-2 text-xs text-muted">Online cancellation requests are not available; contact support to cancel.</p>}
              <p className="mt-2 text-xs text-muted">The convenience fee may be non-refundable. Read the full <Link to="/policies/cancellation" className="font-semibold text-brand hover:underline" target="_blank">cancellation policy</Link> and <Link to="/policies/terms" className="font-semibold text-brand hover:underline" target="_blank">terms of use</Link>.</p>
              <label className="mt-3 flex cursor-pointer items-start gap-2">
                <input id="agree-terms" type="checkbox" className="mt-0.5 h-4 w-4 accent-brand" checked={agreed} onChange={(e) => { setAgreed(e.target.checked); setTermsError(false); if (e.target.checked) setPriceChanged(null); }} aria-describedby={termsError ? 'terms-err' : undefined} />
                <span>I have reviewed the fare{fare ? <> of <b>{formatINR(fare.totalAmount, { decimals: true })}</b></> : null} and agree to these terms.</span>
              </label>
              {termsError && <p id="terms-err" role="alert" className="mt-1 text-xs font-medium text-danger">Please confirm to continue.</p>}
            </div>

            <Button type="submit" size="lg" variant="accent" className="mt-5 w-full" loading={submitting} disabled={expired || !fare}>
              Proceed to payment <ArrowRight className="h-4 w-4" />
            </Button>
            <p className="mt-3 text-center text-xs text-muted">Final amount is always calculated securely by our server.</p>
          </Card>
        </aside>
      </form>
    </div>
  );
}
