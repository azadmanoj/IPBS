import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { useSubmit } from '@/hooks/use-submit';
import { ownersApi, type RegisterOwnerInput } from '@/lib/clients/owners';

/** Mirrors the backend validation (PAN / GSTIN / mobile / IFSC) so mistakes are caught before the request; the API validates again. */
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const MOBILE = /^[6-9]\d{9}$/;
const IFSC = /^[A-Za-z0-9]{8,11}$/;

const optional = <T extends z.ZodTypeAny>(schema: T) => z.union([z.literal(''), schema]);

const schema = z
  .object({
    type: z.enum(['INDIVIDUAL', 'BUSINESS']),
    legalName: z.string().trim().min(2, 'Enter the legal name').max(120),
    displayName: z.string().trim().min(2, 'Enter the name shown to customers').max(120),
    contactPerson: optional(z.string().trim().min(2).max(120)),
    email: optional(z.string().trim().email('Enter a valid email')),
    phone: optional(z.string().trim().regex(MOBILE, 'Enter a valid 10-digit mobile number')),
    addressLine: optional(z.string().trim().min(3).max(250)),
    city: optional(z.string().trim().min(2).max(80)),
    state: optional(z.string().trim().min(2).max(80)),
    postalCode: optional(z.string().trim().regex(/^[0-9A-Za-z -]{3,12}$/, 'Enter a valid postal code')),
    operatingLocations: z.string().max(500),
    pan: optional(z.string().trim().toUpperCase().regex(PAN, 'PAN looks like ABCDE1234F')),
    gstin: optional(z.string().trim().toUpperCase().regex(GSTIN, 'Enter a valid 15-character GSTIN')),
    registrationNumber: optional(z.string().trim().min(2).max(60)),
    internalNotes: z.string().max(2000),
    addBank: z.boolean(),
    accountHolderName: z.string().trim(),
    bankName: z.string().trim(),
    accountNumber: z.string().trim(),
    ifscOrSwift: z.string().trim(),
  })
  .superRefine((v, ctx) => {
    if (!v.addBank) return;
    const need = (path: keyof typeof v, ok: boolean, message: string) => !ok && ctx.addIssue({ code: 'custom', path: [path], message });
    need('accountHolderName', v.accountHolderName.length >= 2, 'Enter the account holder name');
    need('bankName', v.bankName.length >= 2, 'Enter the bank name');
    need('accountNumber', /^[0-9]{6,24}$/.test(v.accountNumber), 'Account number must be 6–24 digits');
    need('ifscOrSwift', IFSC.test(v.ifscOrSwift), 'Enter a valid IFSC / SWIFT code');
  });

type FormValues = z.infer<typeof schema>;

const clean = (s: string) => (s.trim() === '' ? undefined : s.trim());

export function RegisterOwnerDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const { run, busy } = useSubmit();
  const {
    register, handleSubmit, watch, formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { type: 'BUSINESS', legalName: '', displayName: '', contactPerson: '', email: '', phone: '', addressLine: '', city: '', state: '', postalCode: '', operatingLocations: '', pan: '', gstin: '', registrationNumber: '', internalNotes: '', addBank: false, accountHolderName: '', bankName: '', accountNumber: '', ifscOrSwift: '' },
  });
  const addBank = watch('addBank');

  const submit = handleSubmit(async (v) => {
    const body: RegisterOwnerInput = {
      type: v.type, legalName: v.legalName, displayName: v.displayName, contactPerson: clean(v.contactPerson), email: clean(v.email), phone: clean(v.phone),
      addressLine: clean(v.addressLine), city: clean(v.city), state: clean(v.state), postalCode: clean(v.postalCode),
      operatingLocations: v.operatingLocations.split(',').map((x) => x.trim()).filter(Boolean),
      pan: clean(v.pan), gstin: clean(v.gstin), registrationNumber: clean(v.registrationNumber), internalNotes: clean(v.internalNotes),
      ...(v.addBank ? { bankAccount: { accountHolderName: v.accountHolderName, bankName: v.bankName, accountNumber: v.accountNumber, ifscOrSwift: v.ifscOrSwift.toUpperCase(), isPrimary: true } } : {}),
    };
    const r = await run(() => ownersApi.register(body), { success: 'Owner registered as a draft.' });
    if (r.ok) {
      onClose();
      navigate(`/owners/${r.data.id}`);
    }
  });

  return (
    <Dialog open onClose={() => !busy && onClose()} title="Register bus owner" description="Created as a draft. Add documents, then submit for approval by a different Super Admin." className="max-w-3xl">
      <form onSubmit={submit} noValidate className="space-y-5">
        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-bold text-brand">Identity</legend>
          <Field label="Owner type" htmlFor="type"><Select id="type" {...register('type')}><option value="BUSINESS">Business</option><option value="INDIVIDUAL">Individual</option></Select></Field>
          <Field label="Registration number" htmlFor="registrationNumber" error={errors.registrationNumber?.message} hint="Company / proprietorship registration, if any"><Input id="registrationNumber" invalid={!!errors.registrationNumber} {...register('registrationNumber')} /></Field>
          <Field label="Legal name" htmlFor="legalName" error={errors.legalName?.message}><Input id="legalName" invalid={!!errors.legalName} {...register('legalName')} /></Field>
          <Field label="Business / display name" htmlFor="displayName" error={errors.displayName?.message}><Input id="displayName" invalid={!!errors.displayName} {...register('displayName')} /></Field>
          <Field label="PAN" htmlFor="pan" error={errors.pan?.message}><Input id="pan" maxLength={10} autoComplete="off" invalid={!!errors.pan} {...register('pan')} /></Field>
          <Field label="GSTIN" htmlFor="gstin" error={errors.gstin?.message}><Input id="gstin" maxLength={15} autoComplete="off" invalid={!!errors.gstin} {...register('gstin')} /></Field>
        </fieldset>

        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-bold text-brand">Contact &amp; address</legend>
          <Field label="Contact person" htmlFor="contactPerson" error={errors.contactPerson?.message}><Input id="contactPerson" invalid={!!errors.contactPerson} {...register('contactPerson')} /></Field>
          <Field label="Mobile" htmlFor="phone" error={errors.phone?.message}><Input id="phone" inputMode="numeric" maxLength={10} invalid={!!errors.phone} {...register('phone')} /></Field>
          <Field label="Email" htmlFor="email" error={errors.email?.message}><Input id="email" type="email" invalid={!!errors.email} {...register('email')} /></Field>
          <Field label="Address" htmlFor="addressLine" error={errors.addressLine?.message}><Input id="addressLine" invalid={!!errors.addressLine} {...register('addressLine')} /></Field>
          <Field label="City" htmlFor="city" error={errors.city?.message}><Input id="city" invalid={!!errors.city} {...register('city')} /></Field>
          <Field label="State" htmlFor="state" error={errors.state?.message}><Input id="state" invalid={!!errors.state} {...register('state')} /></Field>
          <Field label="Postal code" htmlFor="postalCode" error={errors.postalCode?.message}><Input id="postalCode" invalid={!!errors.postalCode} {...register('postalCode')} /></Field>
          <Field label="Operating locations" htmlFor="operatingLocations" hint="Comma-separated cities"><Input id="operatingLocations" {...register('operatingLocations')} /></Field>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-bold text-brand">Settlement bank account</legend>
          <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="h-4 w-4 accent-[#123B63]" {...register('addBank')} /> Add a bank account now (stored encrypted, shown masked)</label>
          {addBank && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Account holder" htmlFor="accountHolderName" error={errors.accountHolderName?.message}><Input id="accountHolderName" invalid={!!errors.accountHolderName} {...register('accountHolderName')} /></Field>
              <Field label="Bank" htmlFor="bankName" error={errors.bankName?.message}><Input id="bankName" invalid={!!errors.bankName} {...register('bankName')} /></Field>
              <Field label="Account number" htmlFor="accountNumber" error={errors.accountNumber?.message}><Input id="accountNumber" inputMode="numeric" autoComplete="off" invalid={!!errors.accountNumber} {...register('accountNumber')} /></Field>
              <Field label="IFSC / SWIFT" htmlFor="ifscOrSwift" error={errors.ifscOrSwift?.message}><Input id="ifscOrSwift" autoComplete="off" invalid={!!errors.ifscOrSwift} {...register('ifscOrSwift')} /></Field>
            </div>
          )}
        </fieldset>

        <Field label="Internal notes (platform only)" htmlFor="internalNotes"><Textarea id="internalNotes" className="min-h-20" {...register('internalNotes')} /></Field>

        <div className="flex justify-end gap-3">
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={busy}>Register owner</Button>
        </div>
      </form>
    </Dialog>
  );
}
