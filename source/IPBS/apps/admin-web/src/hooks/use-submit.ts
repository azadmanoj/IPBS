import { useCallback, useRef, useState } from 'react';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';

export type SubmitResult<T> = { ok: true; data: T } | { ok: false };

/**
 * Guards a mutation against duplicate submission: while one call is in flight further calls are ignored (not queued),
 * so a double click or Enter-then-click can never send the same request twice. Errors are shown as a toast.
 */
export function useSubmit() {
  const inflight = useRef(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const run = useCallback(
    async <T,>(fn: () => Promise<T>, opts: { success?: string; error?: (e: unknown) => string | undefined } = {}): Promise<SubmitResult<T>> => {
      if (inflight.current) return { ok: false };
      inflight.current = true;
      setBusy(true);
      try {
        const data = await fn();
        if (opts.success) toast.success(opts.success);
        return { ok: true, data };
      } catch (e) {
        toast.error(opts.error?.(e) ?? errorMessage(e));
        return { ok: false };
      } finally {
        inflight.current = false;
        setBusy(false);
      }
    },
    [toast],
  );

  return { run, busy };
}
