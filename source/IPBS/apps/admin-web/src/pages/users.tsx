import { KeyRound, Plus, UserCheck, UserX } from 'lucide-react';
import { useState } from 'react';
import { PageHeader, Switch, Table, td, th } from '@/components/admin-ui';
import { OwnerSelect } from '@/components/owner-select';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { useOwnerScope } from '@/hooks/use-can';
import { api, errorMessage } from '@/lib/api';
import { staffApi } from '@/lib/clients/ops';
import { titleCase } from '@/lib/format';

interface StaffUser {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  isActive: boolean;
  role: string;
  roleId: string;
  owner: { id: string; name: string } | null;
  title: string | null;
}
interface Role {
  id: string;
  name: string;
  scope: 'PLATFORM' | 'OWNER';
  isActive: boolean;
  isSystem: boolean;
}

function CreateDialog({ roles, onClose, onSaved }: { roles: Role[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const { isPlatform } = useOwnerScope();
  const staffRoles = roles.filter((r) => r.isActive && r.name !== 'CUSTOMER' && (isPlatform || r.scope === 'OWNER'));
  const [f, setF] = useState({ name: '', email: '', phone: '', password: '', roleId: '', ownerId: '', title: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState('');
  const [busy, setBusy] = useState(false);
  const role = staffRoles.find((r) => r.id === f.roleId);

  const save = async () => {
    const e: Record<string, string> = {};
    if (f.name.trim().length < 2) e.name = 'Enter the full name';
    if (!/^\S+@\S+\.\S+$/.test(f.email)) e.email = 'Enter a valid email';
    if (f.phone && !/^[6-9]\d{9}$/.test(f.phone)) e.phone = 'Enter a valid 10-digit mobile number';
    if (!/^(?=.*[A-Za-z])(?=.*\d).{8,64}$/.test(f.password)) e.password = '8–64 characters with a letter and a number';
    if (!f.roleId) e.roleId = 'Select a role';
    if (isPlatform && role?.scope === 'OWNER' && !f.ownerId) e.ownerId = 'Select the owner this account belongs to';
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    setServerError('');
    try {
      await api.post('/admin/users', { name: f.name.trim(), email: f.email.trim(), phone: f.phone || undefined, password: f.password, roleId: f.roleId, ownerId: f.ownerId || undefined, title: f.title || undefined });
      toast.success('Staff account created.');
      onSaved();
      onClose();
    } catch (err) { setServerError(errorMessage(err)); } finally { setBusy(false); }
  };

  return (
    <Dialog open onClose={() => !busy && onClose()} title="Create staff account" description="They sign in to the admin console with these credentials." className="max-w-xl">
      {serverError && <Alert tone="danger" className="mb-4">{serverError}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name" htmlFor="un" error={errors.name}><Input id="un" value={f.name} invalid={!!errors.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Email" htmlFor="ue" error={errors.email}><Input id="ue" type="email" value={f.email} invalid={!!errors.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Mobile (optional)" htmlFor="up" error={errors.phone}><Input id="up" inputMode="numeric" maxLength={10} value={f.phone} invalid={!!errors.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Temporary password" htmlFor="upw" error={errors.password}><Input id="upw" type="password" autoComplete="new-password" value={f.password} invalid={!!errors.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <Field label="Role" htmlFor="ur" error={errors.roleId}>
          <Select id="ur" value={f.roleId} invalid={!!errors.roleId} onChange={(e) => setF({ ...f, roleId: e.target.value })}>
            <option value="">Select role</option>
            {staffRoles.map((r) => <option key={r.id} value={r.id}>{titleCase(r.name)}{r.scope === 'OWNER' ? ' (owner)' : ''}</option>)}
          </Select>
        </Field>
        {isPlatform && role?.scope === 'OWNER' && <Field label="Owner" htmlFor="ownerId" error={errors.ownerId}><OwnerSelect value={f.ownerId} onChange={(v) => setF({ ...f, ownerId: v })} /></Field>}
        <Field label="Job title (optional)" htmlFor="ut"><Input id="ut" value={f.title} maxLength={80} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      </div>
      <div className="mt-5 flex justify-end gap-3"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Create account</Button></div>
    </Dialog>
  );
}

export default function UsersPage() {
  const { isPlatform } = useOwnerScope();
  const [ownerId, setOwnerId] = useState('');
  const users = useAsync((s) => api.get<StaffUser[]>('/admin/users', { ownerId: ownerId || undefined }, s), [ownerId]);
  // Platform users manage every role; an owner can only hand out the roles the platform allows AND that stay within the owner's own permissions.
  const roles = useAsync(
    (s) => (isPlatform
      ? api.get<Role[]>('/admin/roles', undefined, s).catch(() => [] as Role[])
      : staffApi.roles(s).then((rs) => rs.map((r): Role => ({ id: r.id, name: r.name, scope: r.scope, isActive: true, isSystem: true })))),
    [isPlatform],
  );
  const [creating, setCreating] = useState(false);
  const [resetFor, setResetFor] = useState<StaffUser | null>(null);
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const patch = async (id: string, body: object, msg: string) => {
    try { await api.patch(`/admin/users/${id}`, body); toast.success(msg); users.reload(); return true; } catch (e) { toast.error(errorMessage(e)); return false; }
  };

  const reset = async () => {
    if (!resetFor) return;
    if (!/^(?=.*[A-Za-z])(?=.*\d).{8,64}$/.test(pw)) return toast.error('Password needs 8–64 characters with a letter and a number.');
    setBusy(true);
    if (await patch(resetFor.id, { newPassword: pw }, 'Password reset. All sessions were signed out.')) { setResetFor(null); setPw(''); }
    setBusy(false);
  };

  return (
    <>
      <PageHeader title="Staff users" description="Operations managers, accountants, conductors and other admin-console accounts." actions={<Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Create staff account</Button>} />
      {isPlatform && <div className="mb-5 max-w-xs"><OwnerSelect allowAll value={ownerId} onChange={setOwnerId} id="fo" /></div>}
      {users.error && <ErrorState message={users.error} onRetry={users.reload} />}
      {users.loading && !users.data && <Skeleton className="h-64 rounded-card" />}
      {users.data && (users.data.length === 0 ? <EmptyState title="No staff accounts" action={<Button onClick={() => setCreating(true)}>Create staff account</Button>} /> : (
        <Table minWidth={820}>
          <thead className="border-b border-line bg-slate-50"><tr>{['Name', 'Role', 'Owner', 'Contact', 'Active', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {users.data.map((u) => (
              <tr key={u.id} className="hover:bg-slate-50/70">
                <td className={td}><p className="font-semibold">{u.name}</p>{u.title && <p className="text-xs text-muted">{u.title}</p>}</td>
                <td className={td}>
                  {roles.data?.some((r) => r.id === u.roleId) ? (
                    <Select aria-label={`Role of ${u.name}`} className="h-9 w-48 text-xs" value={u.roleId} onChange={(e) => patch(u.id, { roleId: e.target.value }, 'Role updated.')}>
                      {roles.data.filter((r) => r.isActive && r.name !== 'CUSTOMER').map((r) => <option key={r.id} value={r.id}>{titleCase(r.name)}</option>)}
                    </Select>
                  ) : (
                    <Badge tone="neutral" title="You cannot change this role">{titleCase(u.role)}</Badge>
                  )}
                </td>
                <td className={td}>{u.owner ? <Badge tone="brand">{u.owner.name}</Badge> : <span className="text-xs text-muted">Platform</span>}</td>
                <td className={`${td} text-xs`}>{u.email}<br />{u.phone ?? '—'}</td>
                <td className={td}><Switch checked={u.isActive} onChange={(v) => patch(u.id, { isActive: v }, v ? 'Account activated.' : 'Account deactivated.')} label={`${u.isActive ? 'Deactivate' : 'Activate'} ${u.name}`} /></td>
                <td className={`${td} text-right`}><Button size="sm" variant="ghost" onClick={() => setResetFor(u)} aria-label={`Reset password for ${u.name}`}><KeyRound className="h-4 w-4" /></Button></td>
              </tr>
            ))}
          </tbody>
        </Table>
      ))}
      {creating && roles.data && <CreateDialog roles={roles.data} onClose={() => setCreating(false)} onSaved={users.reload} />}
      <Dialog open={!!resetFor} onClose={() => !busy && setResetFor(null)} title="Reset password" description={resetFor ? `${resetFor.name} · ${resetFor.email}` : undefined}>
        <Field label="New temporary password" htmlFor="npw"><Input id="npw" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted"><UserX className="h-3.5 w-3.5" /> All of their sessions are signed out. <UserCheck className="ml-2 h-3.5 w-3.5" /> Audited.</p>
        <div className="mt-5 flex justify-end gap-3"><Button variant="ghost" disabled={busy} onClick={() => setResetFor(null)}>Cancel</Button><Button loading={busy} onClick={reset}>Reset password</Button></div>
      </Dialog>
    </>
  );
}
