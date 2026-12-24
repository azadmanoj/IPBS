import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { PageHeader, Switch, Table, td, th } from '@/components/admin-ui';
import { OwnerSelect } from '@/components/owner-select';
import { useOwnerScope } from '@/hooks/use-can';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Alert, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Staff } from '@/types/api';

type Role = 'drivers' | 'conductors';

function StaffDialog({ role, staff, onClose, onSaved }: { role: Role; staff: Staff | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const editing = staff && staff !== 'new' ? staff : null;
  const { isPlatform } = useOwnerScope();
  const [ownerId, setOwnerId] = useState('');
  const [f, setF] = useState({ name: '', phone: '', licenseNumber: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState('');
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState('');
  const k = staff ? `${role}:${editing?.id ?? 'new'}` : '';
  if (staff && k !== key) {
    setKey(k);
    setF({ name: editing?.name ?? '', phone: editing?.phone ?? '', licenseNumber: editing?.licenseNumber ?? '' });
    setErrors({});
    setServerError('');
  }

  const save = async () => {
    const e: Record<string, string> = {};
    if (f.name.trim().length < 2) e.name = 'Enter the full name';
    if (!/^[6-9]\d{9}$/.test(f.phone)) e.phone = 'Enter a valid 10-digit mobile number';
    if (role === 'drivers' && !editing && f.licenseNumber.trim().length < 5) e.licenseNumber = 'Enter the licence number';
    if (isPlatform && !editing && !ownerId) e.ownerId = 'Select the owner';
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    setServerError('');
    try {
      if (editing) await api.patch(`/admin/${role}/${editing.id}`, { name: f.name.trim(), phone: f.phone });
      else await api.post(`/admin/${role}`, { ownerId: ownerId || undefined, name: f.name.trim(), phone: f.phone, ...(role === 'drivers' ? { licenseNumber: f.licenseNumber.trim() } : {}) });
      toast.success(editing ? 'Details updated.' : `${role === 'drivers' ? 'Driver' : 'Conductor'} added.`);
      onSaved();
      onClose();
    } catch (err) { setServerError(errorMessage(err)); } finally { setBusy(false); }
  };

  return (
    <Dialog open={!!staff} onClose={onClose} title={`${editing ? 'Edit' : 'Add'} ${role === 'drivers' ? 'driver' : 'conductor'}`}>
      {serverError && <Alert tone="danger" className="mb-4">{serverError}</Alert>}
      <div className="space-y-4">
        {isPlatform && !editing && <Field label="Owner" htmlFor="ownerId" error={errors.ownerId}><OwnerSelect value={ownerId} onChange={setOwnerId} /></Field>}
        <Field label="Full name" htmlFor="sn" error={errors.name}><Input id="sn" value={f.name} invalid={!!errors.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Mobile number" htmlFor="sp" error={errors.phone}><Input id="sp" inputMode="numeric" maxLength={10} value={f.phone} invalid={!!errors.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        {role === 'drivers' && <Field label="Licence number" htmlFor="sl" error={errors.licenseNumber} hint={editing ? 'Licence number cannot be changed.' : undefined}><Input id="sl" disabled={!!editing} value={f.licenseNumber} invalid={!!errors.licenseNumber} onChange={(e) => setF({ ...f, licenseNumber: e.target.value })} /></Field>}
      </div>
      <div className="mt-5 flex justify-end gap-3"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save</Button></div>
    </Dialog>
  );
}

export default function StaffPage() {
  const [role, setRole] = useState<Role>('drivers');
  const list = useAsync((s) => api.get<Staff[]>(`/admin/${role}`, undefined, s), [role]);
  const [dialog, setDialog] = useState<Staff | 'new' | null>(null);
  const toast = useToast();

  const toggle = async (s: Staff, isActive: boolean) => {
    try { await api.patch(`/admin/${role}/${s.id}`, { isActive }); toast.success(isActive ? 'Marked active.' : 'Marked inactive.'); list.reload(); } catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <>
      <PageHeader title="Drivers & conductors" description="Crew you can assign to trips." actions={<Button onClick={() => setDialog('new')}><Plus className="h-4 w-4" /> Add {role === 'drivers' ? 'driver' : 'conductor'}</Button>} />
      <div role="tablist" className="mb-5 inline-flex rounded-xl bg-white p-1 shadow-card ring-1 ring-line">
        {(['drivers', 'conductors'] as const).map((r) => <button key={r} role="tab" aria-selected={role === r} onClick={() => setRole(r)} className={cn('rounded-lg px-5 py-2 text-sm font-semibold capitalize transition', role === r ? 'bg-brand text-white shadow' : 'text-slate-600 hover:text-brand')}>{r}</button>)}
      </div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-60 rounded-card" />}
      {list.data && (list.data.length === 0 ? <EmptyState title={`No ${role} yet`} action={<Button onClick={() => setDialog('new')}>Add {role === 'drivers' ? 'driver' : 'conductor'}</Button>} /> : (
        <Table minWidth={600}>
          <thead className="border-b border-line bg-slate-50"><tr>{['Name', 'Mobile', ...(role === 'drivers' ? ['Licence'] : []), 'Active', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {list.data.map((s) => (
              <tr key={s.id} className="hover:bg-slate-50/70">
                <td className={`${td} font-semibold`}>{s.name}</td><td className={td}>{s.phone}</td>
                {role === 'drivers' && <td className={`${td} font-mono text-xs`}>{s.licenseNumber}</td>}
                <td className={td}><Switch checked={s.isActive} onChange={(v) => toggle(s, v)} label={`Toggle ${s.name}`} /></td>
                <td className={`${td} text-right`}><Button size="sm" variant="ghost" onClick={() => setDialog(s)} aria-label={`Edit ${s.name}`}><Pencil className="h-4 w-4" /></Button></td>
              </tr>
            ))}
          </tbody>
        </Table>
      ))}
      <StaffDialog role={role} staff={dialog} onClose={() => setDialog(null)} onSaved={list.reload} />
    </>
  );
}
