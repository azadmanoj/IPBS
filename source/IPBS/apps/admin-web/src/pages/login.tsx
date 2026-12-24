import { zodResolver } from '@hookform/resolvers/zod';
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Navigate, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { LogoMark } from '@/components/logo';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Alert, Card } from '@/components/ui/misc';
import { api, errorMessage } from '@/lib/api';
import { setSession, type Session } from '@/lib/session';
import { useAppSelector } from '@/store';

const schema = z.object({ email: z.string().trim().min(1, 'Email is required').email('Enter a valid email'), password: z.string().min(1, 'Password is required') });

export default function LoginPage() {
  const user = useAppSelector((s) => s.auth.user);
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { email: '', password: '' } });

  if (user?.permissions?.length) return <Navigate to="/" replace />;

  const submit = handleSubmit(async (v) => {
    setError('');
    try {
      const s = await api.post<Session>('/auth/login', v, false);
      if (!s.user.permissions?.length) {
        setError('This account does not have access to the admin console.');
        return;
      }
      setSession(s);
      navigate('/', { replace: true });
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  return (
    <div className="grid min-h-screen place-items-center bg-gradient-to-br from-brand-700 via-brand to-brand-600 px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center text-white">
          <LogoMark className="mx-auto mb-4 h-14 w-14" />
          <h1 className="font-display text-3xl font-extrabold !text-white">IPBS Admin</h1>
          <p className="mt-1 text-white/70">Sign in to manage the platform, your fleet and bookings</p>
        </div>
        <Card className="p-6 sm:p-8">
          {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
          <form onSubmit={submit} noValidate className="space-y-4">
            <Field label="Email" htmlFor="email" error={errors.email?.message}><Input id="email" type="email" autoComplete="username" invalid={!!errors.email} {...register('email')} /></Field>
            <Field label="Password" htmlFor="password" error={errors.password?.message}><Input id="password" type="password" autoComplete="current-password" invalid={!!errors.password} {...register('password')} /></Field>
            <Button type="submit" size="lg" className="w-full" loading={isSubmitting}><ShieldCheck className="h-4 w-4" /> Sign in</Button>
          </form>
          <div className="mt-5 rounded-xl border border-dashed border-accent/60 bg-amber-50 p-3 text-xs text-amber-900">
            <b>Demo Super Admin (local development only)</b><br />
            admin@ipbs.local / Admin@12345{' '}
            <button type="button" className="ml-1 font-bold underline" onClick={() => { setValue('email', 'admin@ipbs.local'); setValue('password', 'Admin@12345'); }}>Fill</button>
          </div>
        </Card>
      </div>
    </div>
  );
}
