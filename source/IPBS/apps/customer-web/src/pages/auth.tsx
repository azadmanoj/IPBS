import { zodResolver } from '@hookform/resolvers/zod';
import { KeyRound, Smartphone } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { LogoMark } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Alert, Card } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { setSession, type Session } from '@/lib/session';
import { cn } from '@/lib/utils';
import { useAppSelector } from '@/store';

function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="mx-auto grid min-h-[70vh] max-w-md place-items-center px-4 py-12">
      <div className="w-full">
        <div className="mb-6 text-center">
          <LogoMark className="mx-auto mb-4 h-14 w-14" />
          <h1 className="text-2xl font-extrabold">{title}</h1>
          <p className="mt-1 text-sm text-muted">{subtitle}</p>
        </div>
        <Card className="p-6 sm:p-8">{children}</Card>
      </div>
    </div>
  );
}

const password = z.string().min(8, 'Use at least 8 characters').max(64).regex(/[A-Za-z]/, 'Include a letter').regex(/\d/, 'Include a number');
const mobile = z.string().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit mobile number');

function useRedirect() {
  const [params] = useSearchParams();
  const raw = params.get('redirect') ?? '/';
  return raw.startsWith('/') && !raw.startsWith('//') ? raw : '/';
}

// ───────────────────────── Login ─────────────────────────
const loginSchema = z.object({ email: z.string().trim().min(1, 'Email is required').email('Enter a valid email'), password: z.string().min(1, 'Password is required') });
const otpSchema = z.object({ phone: mobile });

export function LoginPage() {
  const user = useAppSelector((s) => s.auth.user);
  const redirect = useRedirect();
  const navigate = useNavigate();
  const toast = useToast();
  const [mode, setMode] = useState<'password' | 'otp'>('password');
  const [serverError, setServerError] = useState('');
  const [otpSent, setOtpSent] = useState<{ phone: string; devOtp?: string } | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [busy, setBusy] = useState(false);

  const form = useForm<z.infer<typeof loginSchema>>({ resolver: zodResolver(loginSchema), defaultValues: { email: '', password: '' } });
  const otpForm = useForm<z.infer<typeof otpSchema>>({ resolver: zodResolver(otpSchema), defaultValues: { phone: '' } });

  if (user) return <Navigate to={redirect} replace />;

  const finish = (s: Session) => {
    setSession(s);
    toast.success(`Welcome back, ${s.user.name.split(' ')[0]}!`);
    navigate(redirect, { replace: true });
  };

  const submit = form.handleSubmit(async (v) => {
    setServerError('');
    try {
      finish(await api.post<Session>('/auth/login', v, false));
    } catch (e) {
      setServerError(errorMessage(e));
    }
  });

  const requestOtp = otpForm.handleSubmit(async (v) => {
    setServerError('');
    try {
      const res = await api.post<{ message: string; devOtp?: string }>('/auth/otp/request', v, false);
      setOtpSent({ phone: v.phone, devOtp: res.devOtp });
    } catch (e) {
      setServerError(errorMessage(e));
    }
  });

  const verifyOtp = async () => {
    if (!otpSent) return;
    if (!/^\d{6}$/.test(otpCode)) return setServerError('Enter the 6-digit OTP.');
    setBusy(true);
    setServerError('');
    try {
      finish(await api.post<Session>('/auth/otp/verify', { phone: otpSent.phone, code: otpCode }, false));
    } catch (e) {
      setServerError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const fillDemo = () => {
    setMode('password');
    form.setValue('email', 'customer@ipbs.local');
    form.setValue('password', 'Customer@12345');
  };

  return (
    <AuthShell title="Welcome back" subtitle="Sign in to manage your bookings">
      <div className="mb-5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1" role="tablist">
        {([['password', 'Password', KeyRound], ['otp', 'Mobile OTP', Smartphone]] as const).map(([id, label, Icon]) => (
          <button key={id} type="button" role="tab" aria-selected={mode === id} onClick={() => { setMode(id); setServerError(''); }}
            className={cn('flex items-center justify-center gap-2 rounded-lg py-2 text-sm font-semibold transition', mode === id ? 'bg-white text-brand shadow' : 'text-slate-500')}>
            <Icon className="h-4 w-4" /> {label}
          </button>
        ))}
      </div>

      {serverError && <Alert tone="danger" className="mb-4">{serverError}</Alert>}

      {mode === 'password' ? (
        <form onSubmit={submit} noValidate className="space-y-4">
          <Field label="Email" htmlFor="email" error={form.formState.errors.email?.message}>
            <Input id="email" type="email" autoComplete="email" invalid={!!form.formState.errors.email} {...form.register('email')} />
          </Field>
          <Field label="Password" htmlFor="password" error={form.formState.errors.password?.message}>
            <Input id="password" type="password" autoComplete="current-password" invalid={!!form.formState.errors.password} {...form.register('password')} />
          </Field>
          <div className="text-right"><Link to="/forgot-password" className="text-sm font-semibold text-brand hover:underline">Forgot password?</Link></div>
          <Button type="submit" size="lg" className="w-full" loading={form.formState.isSubmitting}>Login</Button>
        </form>
      ) : !otpSent ? (
        <form onSubmit={requestOtp} noValidate className="space-y-4">
          <Field label="Registered mobile number" htmlFor="otp-phone" error={otpForm.formState.errors.phone?.message}>
            <Input id="otp-phone" inputMode="numeric" maxLength={10} placeholder="10-digit number" invalid={!!otpForm.formState.errors.phone} {...otpForm.register('phone')} />
          </Field>
          <Button type="submit" size="lg" className="w-full" loading={otpForm.formState.isSubmitting}>Send OTP</Button>
          <p className="text-center text-xs text-muted">SMS delivery is stubbed locally – the OTP is shown here in development.</p>
        </form>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-muted">Enter the OTP sent to <b className="text-ink">{otpSent.phone}</b></p>
          {otpSent.devOtp && <Alert tone="info">Local development OTP: <b className="font-mono tracking-widest">{otpSent.devOtp}</b></Alert>}
          <Field label="6-digit OTP" htmlFor="otp">
            <Input id="otp" inputMode="numeric" maxLength={6} value={otpCode} onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <Button size="lg" className="w-full" loading={busy} onClick={verifyOtp}>Verify & login</Button>
          <button type="button" className="w-full text-center text-sm font-semibold text-brand" onClick={() => { setOtpSent(null); setOtpCode(''); }}>Use a different number</button>
        </div>
      )}

      <p className="mt-6 text-center text-sm text-muted">
        New to IPBS? <Link to={`/register${redirect !== '/' ? `?redirect=${encodeURIComponent(redirect)}` : ''}`} className="font-semibold text-brand hover:underline">Create an account</Link>
      </p>

      <div className="mt-5 rounded-xl border border-dashed border-accent/60 bg-amber-50 p-3 text-xs text-amber-900">
        <b>Demo customer (local development only)</b><br />
        customer@ipbs.local / Customer@12345{' '}
        <button type="button" onClick={fillDemo} className="ml-1 font-bold underline">Fill</button>
      </div>
    </AuthShell>
  );
}

// ───────────────────────── Register ─────────────────────────
const registerSchema = z
  .object({
    name: z.string().trim().min(2, 'Enter your full name').max(80),
    email: z.string().trim().min(1, 'Email is required').email('Enter a valid email'),
    phone: mobile,
    password,
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'Passwords do not match' });

export function RegisterPage() {
  const user = useAppSelector((s) => s.auth.user);
  const redirect = useRedirect();
  const navigate = useNavigate();
  const toast = useToast();
  const [serverError, setServerError] = useState('');
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof registerSchema>>({ resolver: zodResolver(registerSchema), defaultValues: { name: '', email: '', phone: '', password: '', confirm: '' } });

  if (user) return <Navigate to={redirect} replace />;

  const submit = handleSubmit(async ({ confirm: _c, ...v }) => {
    setServerError('');
    try {
      const s = await api.post<Session>('/auth/register', v, false);
      setSession(s);
      toast.success('Account created. Welcome to IPBS!');
      navigate(redirect, { replace: true });
    } catch (e) {
      setServerError(errorMessage(e));
    }
  });

  return (
    <AuthShell title="Create your account" subtitle="Book faster and manage trips in one place">
      {serverError && <Alert tone="danger" className="mb-4">{serverError}</Alert>}
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Full name" htmlFor="name" error={errors.name?.message}><Input id="name" autoComplete="name" invalid={!!errors.name} {...register('name')} /></Field>
        <Field label="Email" htmlFor="email" error={errors.email?.message}><Input id="email" type="email" autoComplete="email" invalid={!!errors.email} {...register('email')} /></Field>
        <Field label="Mobile number" htmlFor="phone" error={errors.phone?.message}><Input id="phone" inputMode="numeric" maxLength={10} autoComplete="tel-national" invalid={!!errors.phone} {...register('phone')} /></Field>
        <Field label="Password" htmlFor="password" error={errors.password?.message} hint="At least 8 characters with a letter and a number">
          <Input id="password" type="password" autoComplete="new-password" invalid={!!errors.password} {...register('password')} />
        </Field>
        <Field label="Confirm password" htmlFor="confirm" error={errors.confirm?.message}><Input id="confirm" type="password" autoComplete="new-password" invalid={!!errors.confirm} {...register('confirm')} /></Field>
        <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>Create account</Button>
      </form>
      <p className="mt-6 text-center text-sm text-muted">Already have an account? <Link to="/login" className="font-semibold text-brand hover:underline">Login</Link></p>
    </AuthShell>
  );
}

// ───────────────────────── Forgot / reset password ─────────────────────────
export function ForgotPasswordPage() {
  const [result, setResult] = useState<{ message: string; devResetToken?: string } | null>(null);
  const [serverError, setServerError] = useState('');
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<{ email: string }>({ resolver: zodResolver(z.object({ email: z.string().trim().min(1, 'Email is required').email('Enter a valid email') })), defaultValues: { email: '' } });

  const submit = handleSubmit(async (v) => {
    setServerError('');
    try {
      setResult(await api.post('/auth/forgot-password', v, false));
    } catch (e) {
      setServerError(errorMessage(e));
    }
  });

  return (
    <AuthShell title="Forgot password?" subtitle="We'll email you a link to reset it">
      {serverError && <Alert tone="danger" className="mb-4">{serverError}</Alert>}
      {result ? (
        <div className="space-y-4">
          <Alert tone="success">{result.message}</Alert>
          {result.devResetToken && (
            <Alert tone="info">
              Local development shortcut (no email provider configured):{' '}
              <Link className="font-bold underline" to={`/reset-password?token=${result.devResetToken}`}>Open reset link</Link>
            </Alert>
          )}
          <Button asChild variant="outline" className="w-full"><Link to="/login">Back to login</Link></Button>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="space-y-4">
          <Field label="Email" htmlFor="email" error={errors.email?.message}><Input id="email" type="email" autoComplete="email" invalid={!!errors.email} {...register('email')} /></Field>
          <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>Send reset link</Button>
          <p className="text-center text-sm"><Link to="/login" className="font-semibold text-brand hover:underline">Back to login</Link></p>
        </form>
      )}
    </AuthShell>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const navigate = useNavigate();
  const toast = useToast();
  const [serverError, setServerError] = useState('');
  const schema = z.object({ password, confirm: z.string() }).refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'Passwords do not match' });
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { password: '', confirm: '' } });

  const submit = handleSubmit(async (v) => {
    setServerError('');
    try {
      await api.post('/auth/reset-password', { token, password: v.password }, false);
      toast.success('Password updated. Please sign in.');
      navigate('/login', { replace: true });
    } catch (e) {
      setServerError(errorMessage(e));
    }
  });

  return (
    <AuthShell title="Set a new password" subtitle="Choose a strong password for your account">
      {!token && <Alert tone="danger" className="mb-4">This reset link is missing its token. <Link to="/forgot-password" className="font-bold underline">Request a new one</Link>.</Alert>}
      {serverError && <Alert tone="danger" className="mb-4">{serverError}</Alert>}
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="New password" htmlFor="password" error={errors.password?.message}><Input id="password" type="password" autoComplete="new-password" invalid={!!errors.password} {...register('password')} /></Field>
        <Field label="Confirm password" htmlFor="confirm" error={errors.confirm?.message}><Input id="confirm" type="password" autoComplete="new-password" invalid={!!errors.confirm} {...register('confirm')} /></Field>
        <Button type="submit" size="lg" className="w-full" loading={isSubmitting} disabled={!token}>Update password</Button>
      </form>
    </AuthShell>
  );
}
