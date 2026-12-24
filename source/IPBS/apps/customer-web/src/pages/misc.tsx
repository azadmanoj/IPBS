import { zodResolver } from '@hookform/resolvers/zod';
import { CheckCircle2, Mail, MapPin, Phone, ShieldCheck, ShieldX } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Alert, Card, EmptyState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { api, errorMessage } from '@/lib/api';
import { formatDate, formatTime } from '@/lib/format';
import { describeRefundSlabs, usePublicConfig } from '@/lib/runtime-config';

const schema = z.object({
  name: z.string().trim().min(2, 'Enter your name'),
  email: z.string().trim().min(1, 'Email is required').email('Enter a valid email'),
  message: z.string().trim().min(10, 'Please write at least 10 characters').max(1000),
});

export function ContactPage() {
  const cfg = usePublicConfig();
  const [sent, setSent] = useState('');
  const [serverError, setServerError] = useState('');
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { name: '', email: '', message: '' } });

  const submit = handleSubmit(async (v) => {
    setServerError('');
    try {
      const res = await api.post<{ message: string }>('/contact', v, false);
      setSent(res.message);
      reset();
    } catch (e) {
      setServerError(errorMessage(e));
    }
  });

  return (
    <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
      <h1 className="text-3xl font-extrabold sm:text-4xl">Contact us</h1>
      <p className="mt-2 text-muted">Questions about a booking, luggage or boarding? We're here to help.</p>

      <div className="mt-8 grid gap-6 md:grid-cols-[1fr_1.4fr]">
        <Card className="space-y-5 p-6">
          {[
            [Phone, 'Call us', cfg?.['business.support_phone'] ?? '—'],
            [Mail, 'Email', cfg?.['business.support_email'] ?? '—'],
            [MapPin, 'Operator', cfg?.['business.display_name'] ?? '—'],
          ].map(([Icon, label, value]) => {
            const I = Icon as typeof Phone;
            return (
              <div key={label as string} className="flex gap-4">
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand"><I className="h-5 w-5" /></span>
                <div><p className="text-sm font-semibold text-muted">{label as string}</p><p className="font-semibold">{value as string}</p></div>
              </div>
            );
          })}
          <p className="text-xs text-muted">Contact details are demo placeholders for local development.</p>
        </Card>

        <Card className="p-6">
          {sent ? (
            <div className="py-8 text-center">
              <CheckCircle2 className="mx-auto h-12 w-12 text-success" />
              <h2 className="mt-3 text-xl font-bold">Message sent</h2>
              <p className="mt-1 text-muted">{sent}</p>
              <Button className="mt-5" variant="outline" onClick={() => setSent('')}>Send another message</Button>
            </div>
          ) : (
            <form onSubmit={submit} noValidate className="space-y-4">
              {serverError && <Alert tone="danger">{serverError}</Alert>}
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Your name" htmlFor="name" error={errors.name?.message}><Input id="name" invalid={!!errors.name} {...register('name')} /></Field>
                <Field label="Email" htmlFor="email" error={errors.email?.message}><Input id="email" type="email" invalid={!!errors.email} {...register('email')} /></Field>
              </div>
              <Field label="How can we help?" htmlFor="message" error={errors.message?.message}><Textarea id="message" invalid={!!errors.message} {...register('message')} /></Field>
              <Button type="submit" size="lg" loading={isSubmitting}>Send message</Button>
            </form>
          )}
        </Card>
      </div>
    </div>
  );
}

// ───────────────────────── Ticket verification (QR target) ─────────────────────────
interface VerifyResult {
  valid: boolean;
  pnr?: string;
  status?: string;
  route?: string;
  journeyDate?: string;
  departureTime?: string;
  bus?: string;
  boardingPoint?: string;
  passengers?: Array<{ name: string; seatNumber: string }>;
}

export function VerifyPage() {
  const [params] = useSearchParams();
  const pnr = params.get('pnr') ?? '';
  const sig = params.get('sig') ?? '';
  const { data, loading, error } = useAsync((signal) => api.get<VerifyResult>('/bookings/verify', { pnr, sig }, signal), [pnr, sig]);

  return (
    <div className="mx-auto max-w-xl px-4 py-12">
      <h1 className="mb-6 text-center text-3xl font-extrabold">Ticket verification</h1>
      {loading && <Skeleton className="h-64 rounded-card" />}
      {error && <Alert tone="danger">{error}</Alert>}
      {data && (
        <Card className="p-6">
          {data.valid ? (
            <>
              <div className="flex items-center gap-3 text-success"><ShieldCheck className="h-9 w-9" /><div><p className="text-xl font-extrabold">Valid ticket</p><p className="text-sm text-muted">PNR {data.pnr}</p></div></div>
              <dl className="mt-5 space-y-2 text-sm">
                <div className="flex justify-between"><dt className="text-muted">Route</dt><dd className="font-semibold">{data.route}</dd></div>
                <div className="flex justify-between"><dt className="text-muted">Departure</dt><dd className="font-semibold">{formatDate(data.departureTime!)} · {formatTime(data.departureTime!)}</dd></div>
                <div className="flex justify-between"><dt className="text-muted">Bus</dt><dd className="font-semibold">{data.bus}</dd></div>
                <div className="flex justify-between"><dt className="text-muted">Boarding</dt><dd className="font-semibold">{data.boardingPoint}</dd></div>
              </dl>
              <ul className="mt-4 divide-y divide-line rounded-xl border border-line">
                {data.passengers?.map((p) => <li key={p.seatNumber} className="flex justify-between px-4 py-2.5 text-sm"><span className="font-semibold">{p.name}</span><b className="text-brand">Seat {p.seatNumber}</b></li>)}
              </ul>
            </>
          ) : (
            <div className="flex items-center gap-3 text-danger"><ShieldX className="h-9 w-9" /><div><p className="text-xl font-extrabold">Invalid or cancelled ticket</p><p className="text-sm text-muted">This QR code could not be verified.</p></div></div>
          )}
        </Card>
      )}
    </div>
  );
}

// ───────────────────────── Policies ─────────────────────────
const policies: Record<string, { title: string; body: Array<[string, string]> }> = {
  cancellation: {
    title: 'Cancellation & refund policy',
    body: [
      ['How to cancel', 'Open My Bookings, choose the journey and send a cancellation request. Our team reviews and approves it; seats are released and any refund is initiated automatically.'],
      ['Refund slabs', '__SLABS__'],
      ['Refund timeline', 'Approved refunds are sent to the original payment method. In this demo build, refunds are simulated instantly.'],
      ['Unpaid bookings', 'Seats are held for a limited time (shown during booking). If payment is not completed, the hold expires and the seats are released automatically.'],
    ],
  },
  terms: {
    title: 'Terms of service',
    body: [
      ['Using IPBS', 'IPBS operates its own buses between Indore and Pune. A ticket is valid only for the named passengers, seats, date and boarding point on the e-ticket.'],
      ['Boarding', 'Please reach the boarding point {{reporting}} and carry a valid photo ID. Passengers who miss the bus are not eligible for a refund.'],
      ['Fares', 'Fares are shown in {{currency}}. Applicable taxes and the convenience fee are added at checkout and are included in the final payable amount.'],
      ['Demo notice', 'This is a demonstration environment. Payments are mocked and no real transactions occur.'],
    ],
  },
  privacy: {
    title: 'Privacy policy',
    body: [
      ['What we collect', 'Name, contact details and passenger information needed to issue tickets, plus booking and payment status.'],
      ['How we use it', 'To issue and manage tickets, send journey updates, prevent fraud and improve our service. We never sell personal data.'],
      ['Payments', 'Card and UPI details are handled by our payment gateway and are never stored on IPBS servers.'],
      ['Your choices', 'You can update your profile or request deletion of your account by contacting support.'],
    ],
  },
};

export function PolicyPage() {
  const { slug = '' } = useParams();
  const cfg = usePublicConfig();
  const slabs = describeRefundSlabs(cfg?.['cancellation.refund_slabs']);
  const policy = policies[slug];
  if (!policy) return <NotFoundPage />;
  // Values quoted in policy text come from the backend configuration.
  const reportMinutes = cfg?.['booking.reporting_minutes_before_boarding'];
  const fill = (t: string) =>
    t
      .replace('{{reporting}}', reportMinutes ? `${reportMinutes} minutes early` : 'in good time before the boarding time')
      .replace('{{currency}}', cfg?.['financial.currency'] ?? 'the configured currency');
  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
      <h1 className="text-3xl font-extrabold">{policy.title}</h1>
      <div className="mt-8 space-y-6">
        {policy.body.map(([h, t]) => (
          <section key={h}><h2 className="text-lg font-bold">{h}</h2>{t === '__SLABS__' ? <ul className="mt-1 list-disc pl-5 leading-relaxed text-slate-700">{slabs.length ? slabs.map((x) => <li key={x}>{x}</li>) : <li>Loading policy…</li>}<li>Operator-initiated cancellations are refunded in full.</li></ul> : <p className="mt-1 leading-relaxed text-slate-700">{fill(t)}</p>}</section>
        ))}
      </div>
      <div className="mt-10 flex flex-wrap gap-3 text-sm font-semibold">
        {Object.entries(policies).filter(([k]) => k !== slug).map(([k, p]) => <Link key={k} to={`/policies/${k}`} className="text-brand hover:underline">{p.title}</Link>)}
      </div>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-xl px-4 py-20">
      <EmptyState title="Page not found" description="The page you are looking for does not exist or has moved." action={<Button asChild><Link to="/">Back to home</Link></Button>} />
    </div>
  );
}
