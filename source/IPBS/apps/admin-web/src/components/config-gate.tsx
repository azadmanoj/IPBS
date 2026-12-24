import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ErrorState, Spinner } from '@/components/ui/misc';
import { env } from '@/lib/env';
import { runtime } from '@/lib/format';

/**
 * Loads the platform's display settings (currency, locale) from the backend before anything renders. There is no
 * built-in default: if the settings cannot be loaded or are incomplete the console says so instead of guessing.
 */
async function loadRuntimeConfig(): Promise<void> {
  const res = await fetch(`${env.apiUrl}/platform/config`);
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) throw new Error('The server did not return the platform settings.');
  const currency = json.data['financial.currency'];
  const locale = json.data['platform.locale'];
  if (typeof currency !== 'string' || !currency || typeof locale !== 'string' || !locale) {
    throw new Error('The platform currency or locale is not configured. Ask a Super Admin to set "financial.currency" and "platform.locale".');
  }
  runtime.currency = currency;
  runtime.locale = locale;
}

export function ConfigGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<'loading' | 'ready' | { error: string }>('loading');

  const load = useCallback(() => {
    setState('loading');
    loadRuntimeConfig().then(
      () => setState('ready'),
      (e: unknown) => setState({ error: e instanceof Error ? e.message : 'Could not load platform settings.' }),
    );
  }, []);

  useEffect(load, [load]);

  if (state === 'ready') return <>{children}</>;
  if (state === 'loading') return <div className="grid min-h-screen place-items-center"><Spinner className="h-8 w-8" /></div>;
  return (
    <div className="mx-auto grid min-h-screen max-w-md place-items-center p-6">
      <ErrorState message={state.error} onRetry={load} />
    </div>
  );
}
