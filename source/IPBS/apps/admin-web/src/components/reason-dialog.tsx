import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/input';
import { useSubmit } from '@/hooks/use-submit';

/**
 * Confirmation dialog that asks for a written reason (who changed what, when and why is recorded by the backend).
 * The action runs through useSubmit, so it cannot be sent twice. The dialog closes only when the action succeeded.
 */
export function ReasonDialog({
  open, title, message, confirmLabel = 'Confirm', danger, required = true, minLength = 3, label = 'Reason', success, onConfirm, onClose,
}: {
  open: boolean;
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  required?: boolean;
  minLength?: number;
  label?: string;
  success?: string;
  onConfirm: (reason: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const { run, busy } = useSubmit();
  const tooShort = required && reason.trim().length < minLength;

  const close = () => {
    if (busy) return;
    setReason('');
    setTouched(false);
    onClose();
  };

  const submit = async () => {
    setTouched(true);
    if (tooShort) return;
    const r = await run(() => onConfirm(reason.trim()), { success });
    if (r.ok) {
      setReason('');
      setTouched(false);
      onClose();
    }
  };

  return (
    <Dialog open={open} onClose={close} title={title}>
      {message && <div className="mb-4 text-sm text-slate-700">{message}</div>}
      <Field label={required ? `${label} (required)` : label} htmlFor="reason-text" error={touched && tooShort ? `Please enter at least ${minLength} characters.` : undefined}>
        <Textarea id="reason-text" className="min-h-24" maxLength={500} value={reason} invalid={touched && tooShort} onChange={(e) => setReason(e.target.value)} autoFocus />
      </Field>
      <div className="mt-5 flex justify-end gap-3">
        <Button variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
        <Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={submit}>{confirmLabel}</Button>
      </div>
    </Dialog>
  );
}
