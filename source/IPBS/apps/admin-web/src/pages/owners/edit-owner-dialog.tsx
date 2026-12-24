import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/misc';
import { Field, Input, Textarea } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { useSubmit } from '@/hooks/use-submit';
import { ownersApi, type OwnerDetail, type RegisterOwnerInput } from '@/lib/clients/owners';

const optional = <T extends z.ZodTypeAny>(s: T) => z.union([z.literal(''), s]);
const schema = z.object({
  legalName: z.string().trim().min(2, 'Enter the legal name').max(120),
  displayName: z.string().trim().min(2, 'Enter the display name').max(120),
  registrationNumber: optional(z.string().trim().min(2).max(60)),
  contactPerson: optional(z.string().trim().min(2).max(120)),
  email: optional(z.string().trim().email('Enter a valid email')),
  phone: optional(z.string().trim().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit mobile number')),
  addressLine: optional(z.string().trim().min(3).max(250)),
  city: optional(z.string().trim().min(2).max(80)),
  state: optional(z.string().trim().min(2).max(80)),
  postalCode: optional(z.string().trim().regex(/^[0-9A-Za-z -]{3,12}$/, 'Enter a valid postal code')),
  operatingLocations: z.string().max(500),
  pan: optional(z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'PAN looks like ABCDE1234F')),
  gstin: optional(z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GSTIN')),
  internalNotes: z.string().max(2000),
  reason: z.string().max(500),
});
type Values = z.infer<typeof schema>;

export function EditOwnerDialog({ owner, onClose, onSaved }: { owner: OwnerDetail; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useSubmit();
  const toast = useToast();
  const initial: Values = {
    legalName: owner.legalName, displayName: owner.displayName, registrationNumber: owner.registrationNumber ?? '', contactPerson: owner.contactPerson ?? '', email: owner.email ?? '', phone: owner.phone ?? '',
    addressLine: owner.addressLine ?? '', city: owner.city ?? '', state: owner.state ?? '', postalCode: owner.postalCode ?? '', operatingLocations: owner.operatingLocations.join(', '),
    pan: '', gstin: '', internalNotes: owner.internalNotes ?? '', reason: '',
  };
  const { register, handleSubmit, formState: { errors, dirtyFields } } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial });
  const approved = !['DRAFT', 'REJECTED', 'PENDING_APPROVAL'].includes(owner.status);
  const sensitive = (['legalName', 'registrationNumber', 'pan', 'gstin'] as const).some((k) => dirtyFields[k]);

  const submit = handleSubmit(async (v) => {
    const body: Partial<RegisterOwnerInput> & { reason?: string } = {};
    const changed = <K extends keyof Values>(k: K) => v[k] !== initial[k];
    for (const k of ['legalName', 'displayName', 'registrationNumber', 'contactPerson', 'email', 'phone', 'addressLine', 'city', 'state', 'postalCode'] as const) if (changed(k) && v[k] !== '') (body as Record<string, unknown>)[k] = v[k];
    if (changed('operatingLocations')) body.operatingLocations = v.operatingLocations.split(',').map((x) => x.trim()).filter(Boolean);
    if (v.pan) body.pan = v.pan;
    if (v.gstin) body.gstin = v.gstin;
    if (owner.internalNotes !== undefined && changed('internalNotes')) body.internalNotes = v.internalNotes;
    if (v.reason.trim()) body.reason = v.reason.trim();
    if (Object.keys(body).filter((k) => k !== 'reason').length === 0) {
      onClose();
      return;
    }
    const r = await run(() => ownersApi.update(owner.id, body));
    if (r.ok) {
      const staged = typeof r.data === 'object' && r.data !== null && 'pendingChange' in r.data;
      toast.success(staged ? 'Sensitive changes were sent for independent approval.' : 'Profile updated.');
      onSaved();
      onClose();
    }
  });

  return (
    <Dialog open onClose={() => !busy && onClose()} title="Edit owner profile" className="max-w-3xl">
      <form onSubmit={submit} noValidate className="space-y-4">
        {approved && <Alert tone="warning">Changing the legal name, registration number, PAN or GSTIN of an approved owner is sent to an independent approver instead of being applied at once.</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Legal name" htmlFor="e-legal" error={errors.legalName?.message}><Input id="e-legal" invalid={!!errors.legalName} {...register('legalName')} /></Field>
          <Field label="Display name" htmlFor="e-display" error={errors.displayName?.message}><Input id="e-display" invalid={!!errors.displayName} {...register('displayName')} /></Field>
          <Field label="PAN" htmlFor="e-pan" error={errors.pan?.message} hint={`Currently ${owner.pan ?? 'not set'} – leave blank to keep`}><Input id="e-pan" maxLength={10} autoComplete="off" invalid={!!errors.pan} {...register('pan')} /></Field>
          <Field label="GSTIN" htmlFor="e-gstin" error={errors.gstin?.message} hint={`Currently ${owner.gstin ?? 'not set'} – leave blank to keep`}><Input id="e-gstin" maxLength={15} autoComplete="off" invalid={!!errors.gstin} {...register('gstin')} /></Field>
          <Field label="Registration number" htmlFor="e-reg" error={errors.registrationNumber?.message}><Input id="e-reg" invalid={!!errors.registrationNumber} {...register('registrationNumber')} /></Field>
          <Field label="Contact person" htmlFor="e-contact" error={errors.contactPerson?.message}><Input id="e-contact" invalid={!!errors.contactPerson} {...register('contactPerson')} /></Field>
          <Field label="Mobile" htmlFor="e-phone" error={errors.phone?.message}><Input id="e-phone" inputMode="numeric" maxLength={10} invalid={!!errors.phone} {...register('phone')} /></Field>
          <Field label="Email" htmlFor="e-email" error={errors.email?.message}><Input id="e-email" type="email" invalid={!!errors.email} {...register('email')} /></Field>
          <Field label="Address" htmlFor="e-addr" error={errors.addressLine?.message}><Input id="e-addr" invalid={!!errors.addressLine} {...register('addressLine')} /></Field>
          <Field label="City" htmlFor="e-city" error={errors.city?.message}><Input id="e-city" invalid={!!errors.city} {...register('city')} /></Field>
          <Field label="State" htmlFor="e-state" error={errors.state?.message}><Input id="e-state" invalid={!!errors.state} {...register('state')} /></Field>
          <Field label="Postal code" htmlFor="e-pin" error={errors.postalCode?.message}><Input id="e-pin" invalid={!!errors.postalCode} {...register('postalCode')} /></Field>
          <Field className="sm:col-span-2" label="Operating locations" htmlFor="e-loc" hint="Comma-separated cities"><Input id="e-loc" {...register('operatingLocations')} /></Field>
        </div>
        {owner.internalNotes !== undefined && <Field label="Internal notes (platform only)" htmlFor="e-notes"><Textarea id="e-notes" className="min-h-20" {...register('internalNotes')} /></Field>}
        <Field label={sensitive && approved ? 'Reason for the sensitive change (required)' : 'Reason (optional)'} htmlFor="e-reason"><Input id="e-reason" maxLength={500} {...register('reason')} /></Field>
        <div className="flex justify-end gap-3">
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={busy}>Save changes</Button>
        </div>
      </form>
    </Dialog>
  );
}
