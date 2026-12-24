import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, Plus, Star, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { ConfirmDialog } from '@/components/admin-ui';
import { ReasonDialog } from '@/components/reason-dialog';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Alert, Badge, Card } from '@/components/ui/misc';
import { useCan, useCanAny } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { ownersApi, type OwnerBank, type OwnerContact, type OwnerDetail } from '@/lib/clients/owners';

const contactSchema = z.object({
  name: z.string().trim().min(2, 'Enter a name').max(120),
  designation: z.string().trim().max(80),
  phone: z.union([z.literal(''), z.string().trim().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit mobile number')]),
  email: z.union([z.literal(''), z.string().trim().email('Enter a valid email')]),
  isPrimary: z.boolean(),
});

function ContactDialog({ ownerId, onClose, onSaved }: { ownerId: string; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useSubmit();
  const { register, handleSubmit, formState: { errors } } = useForm<z.infer<typeof contactSchema>>({ resolver: zodResolver(contactSchema), defaultValues: { name: '', designation: '', phone: '', email: '', isPrimary: false } });
  const submit = handleSubmit(async (v) => {
    const r = await run(() => ownersApi.addContact(ownerId, { name: v.name, designation: v.designation || null, phone: v.phone || null, email: v.email || null, isPrimary: v.isPrimary }), { success: 'Contact added.' });
    if (r.ok) { onSaved(); onClose(); }
  });
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Add contact">
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Name" htmlFor="c-name" error={errors.name?.message}><Input id="c-name" invalid={!!errors.name} {...register('name')} /></Field>
        <Field label="Designation" htmlFor="c-des"><Input id="c-des" {...register('designation')} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Mobile" htmlFor="c-phone" error={errors.phone?.message}><Input id="c-phone" inputMode="numeric" maxLength={10} invalid={!!errors.phone} {...register('phone')} /></Field>
          <Field label="Email" htmlFor="c-email" error={errors.email?.message}><Input id="c-email" type="email" invalid={!!errors.email} {...register('email')} /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="h-4 w-4 accent-[#123B63]" {...register('isPrimary')} /> Primary contact</label>
        <div className="flex justify-end gap-3"><Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Add contact</Button></div>
      </form>
    </Dialog>
  );
}

const bankSchema = z.object({
  accountHolderName: z.string().trim().min(2, 'Enter the account holder'),
  bankName: z.string().trim().min(2, 'Enter the bank'),
  accountNumber: z.string().trim().regex(/^[0-9]{6,24}$/, 'Account number must be 6–24 digits'),
  ifscOrSwift: z.string().trim().regex(/^[A-Za-z0-9]{8,11}$/, 'Enter a valid IFSC / SWIFT code'),
  isPrimary: z.boolean(),
  reason: z.string().max(500),
});

function BankDialog({ owner, onClose, onSaved }: { owner: OwnerDetail; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useSubmit();
  const { register, handleSubmit, formState: { errors } } = useForm<z.infer<typeof bankSchema>>({ resolver: zodResolver(bankSchema), defaultValues: { accountHolderName: '', bankName: '', accountNumber: '', ifscOrSwift: '', isPrimary: false, reason: '' } });
  const staged = !['DRAFT', 'REJECTED', 'PENDING_APPROVAL'].includes(owner.status);
  const submit = handleSubmit(async (v) => {
    const r = await run(() => ownersApi.addBank(owner.id, { ...v, ifscOrSwift: v.ifscOrSwift.toUpperCase(), reason: v.reason || undefined }), { success: staged ? 'Bank account sent for independent approval.' : 'Bank account added.' });
    if (r.ok) { onSaved(); onClose(); }
  });
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Add bank account" description="Stored encrypted and always shown masked.">
      <form onSubmit={submit} noValidate className="space-y-4">
        {staged && <Alert tone="warning">This owner is approved, so a new bank account must be approved by a different Super Admin before it can be used for settlements.</Alert>}
        <Field label="Account holder" htmlFor="b-holder" error={errors.accountHolderName?.message}><Input id="b-holder" invalid={!!errors.accountHolderName} {...register('accountHolderName')} /></Field>
        <Field label="Bank" htmlFor="b-bank" error={errors.bankName?.message}><Input id="b-bank" invalid={!!errors.bankName} {...register('bankName')} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Account number" htmlFor="b-acc" error={errors.accountNumber?.message}><Input id="b-acc" inputMode="numeric" autoComplete="off" invalid={!!errors.accountNumber} {...register('accountNumber')} /></Field>
          <Field label="IFSC / SWIFT" htmlFor="b-ifsc" error={errors.ifscOrSwift?.message}><Input id="b-ifsc" autoComplete="off" invalid={!!errors.ifscOrSwift} {...register('ifscOrSwift')} /></Field>
        </div>
        <Field label={staged ? 'Reason (shown to the approver)' : 'Reason (optional)'} htmlFor="b-reason"><Input id="b-reason" maxLength={500} {...register('reason')} /></Field>
        <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="h-4 w-4 accent-[#123B63]" {...register('isPrimary')} /> Primary settlement account</label>
        <div className="flex justify-end gap-3"><Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Add account</Button></div>
      </form>
    </Dialog>
  );
}

/** A revealed account number disappears again after a short time so it is never left on screen. */
const REVEAL_VISIBLE_MS = 20_000;

function BankRow({ owner, bank, onChanged }: { owner: OwnerDetail; bank: OwnerBank; onChanged: () => void }) {
  const canVerify = useCan('owners.verify');
  const canReveal = useCan('owners.bank.view');
  const canEdit = useCan('owners.edit');
  const { run, busy } = useSubmit();
  const [revealed, setRevealed] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);

  useEffect(() => {
    if (!revealed) return;
    const t = setTimeout(() => setRevealed(null), REVEAL_VISIBLE_MS);
    return () => clearTimeout(t);
  }, [revealed]);

  const reveal = async () => {
    const r = await run(() => ownersApi.revealBank(owner.id, bank.id), { success: 'Account number revealed for a short time (audited).' });
    if (r.ok) setRevealed(r.data.accountNumber);
  };

  return (
    <li className="rounded-xl border border-line p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="flex flex-wrap items-center gap-2 font-bold">{bank.bankName} {bank.isPrimary && <Badge tone="brand"><Star className="h-3 w-3" /> Primary</Badge>} <StatusBadge status={bank.verificationStatus} />{!bank.isActive && <Badge>Inactive</Badge>}</p>
          <p className="text-sm text-muted">{bank.accountHolderName} · IFSC {bank.ifscOrSwift}</p>
          <p className="mt-1 font-mono text-sm">{revealed ?? bank.accountNumber}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canReveal && !revealed && <Button size="sm" variant="outline" loading={busy} onClick={reveal}><Eye className="h-4 w-4" /> Reveal</Button>}
          {canVerify && bank.verificationStatus === 'PENDING' && (
            <>
              <Button size="sm" loading={busy} onClick={async () => { const r = await run(() => ownersApi.verifyBank(owner.id, bank.id), { success: 'Bank account verified.' }); if (r.ok) onChanged(); }}>Verify</Button>
              <Button size="sm" variant="outline" onClick={() => setRejecting(true)}>Reject</Button>
            </>
          )}
          {canEdit && bank.isActive && <Button size="sm" variant="ghost" onClick={async () => { const r = await run(() => ownersApi.deactivateBank(owner.id, bank.id), { success: 'Bank account deactivated.' }); if (r.ok) onChanged(); }}>Deactivate</Button>}
        </div>
      </div>
      {rejecting && <ReasonDialog open title="Reject bank account" label="Reason" danger confirmLabel="Reject" success="Bank account rejected." onConfirm={async (r) => { await ownersApi.rejectBank(owner.id, bank.id, r); onChanged(); }} onClose={() => setRejecting(false)} />}
    </li>
  );
}

export function OwnerPeopleBankTab({ owner, onChanged }: { owner: OwnerDetail; onChanged: () => void }) {
  const canEdit = useCanAny('owners.edit', 'owners.self.edit');
  const [addContact, setAddContact] = useState(false);
  const [addBank, setAddBank] = useState(false);
  const [removing, setRemoving] = useState<OwnerContact | null>(null);
  const { run, busy } = useSubmit();

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card className="p-5">
        <div className="mb-4 flex items-center justify-between"><h2 className="text-lg font-bold">Contacts</h2>{canEdit && <Button size="sm" variant="outline" onClick={() => setAddContact(true)}><Plus className="h-4 w-4" /> Add</Button>}</div>
        {owner.contacts.length === 0 ? <p className="text-sm text-muted">No additional contacts recorded.</p> : (
          <ul className="space-y-3">
            {owner.contacts.map((c) => (
              <li key={c.id} className="flex items-start justify-between gap-3 rounded-xl border border-line p-3 text-sm">
                <div><p className="font-bold">{c.name} {c.isPrimary && <Badge tone="brand">Primary</Badge>}</p><p className="text-muted">{[c.designation, c.phone, c.email].filter(Boolean).join(' · ') || '—'}</p></div>
                {canEdit && <Button size="icon" variant="ghost" aria-label={`Remove ${c.name}`} onClick={() => setRemoving(c)}><Trash2 className="h-4 w-4 text-danger" /></Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="p-5">
        <div className="mb-4 flex items-center justify-between"><h2 className="text-lg font-bold">Bank accounts</h2>{canEdit && <Button size="sm" variant="outline" onClick={() => setAddBank(true)}><Plus className="h-4 w-4" /> Add</Button>}</div>
        {owner.bankAccounts.length === 0 ? <p className="text-sm text-muted">No bank account on file. One is needed before settlements can be paid.</p> : <ul className="space-y-3">{owner.bankAccounts.map((b) => <BankRow key={b.id} owner={owner} bank={b} onChanged={onChanged} />)}</ul>}
        <p className="mt-3 text-xs text-muted">Account numbers are masked. Revealing one needs the “view bank details” permission, is audited and hides again after {REVEAL_VISIBLE_MS / 1000} seconds.</p>
      </Card>

      {addContact && <ContactDialog ownerId={owner.id} onClose={() => setAddContact(false)} onSaved={onChanged} />}
      {addBank && <BankDialog owner={owner} onClose={() => setAddBank(false)} onSaved={onChanged} />}
      <ConfirmDialog open={!!removing} title="Remove contact?" message={<>Remove <b>{removing?.name}</b> from this owner?</>} confirmLabel="Remove" danger busy={busy} onClose={() => setRemoving(null)} onConfirm={async () => { if (!removing) return; const r = await run(() => ownersApi.deleteContact(owner.id, removing.id), { success: 'Contact removed.' }); if (r.ok) { setRemoving(null); onChanged(); } }} />
    </div>
  );
}
