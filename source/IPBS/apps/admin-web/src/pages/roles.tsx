import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ConfirmDialog, PageHeader } from '@/components/admin-ui';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Alert, Badge, Card, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { useCan } from '@/hooks/use-can';
import { api, errorMessage } from '@/lib/api';

interface Role {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  isActive: boolean;
  scope: 'PLATFORM' | 'OWNER';
  userCount: number;
  permissions: string[];
}
interface PermissionGroup {
  module: string;
  permissions: Array<{ code: string; description: string }>;
}

function RoleDialog({ role, groups, onClose, onSaved }: { role: Role | 'new'; groups: PermissionGroup[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const editing = role !== 'new' ? role : null;
  const locked = editing?.name === 'SUPER_ADMIN';
  const [name, setName] = useState(editing?.name ?? '');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [scope, setScope] = useState<'PLATFORM' | 'OWNER'>(editing?.scope ?? 'OWNER');
  const [isActive, setIsActive] = useState(editing?.isActive ?? true);
  const [selected, setSelected] = useState<Set<string>>(new Set(editing?.permissions ?? []));
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const toggle = (code: string) => setSelected((cur) => { const n = new Set(cur); n.has(code) ? n.delete(code) : n.add(code); return n; });
  const toggleModule = (g: PermissionGroup) => setSelected((cur) => {
    const n = new Set(cur);
    const all = g.permissions.every((p) => n.has(p.code));
    g.permissions.forEach((p) => (all ? n.delete(p.code) : n.add(p.code)));
    return n;
  });

  const save = async () => {
    setError('');
    if (!editing && !/^[A-Z][A-Z0-9_]{2,39}$/.test(name)) return setError('Role name must be UPPER_SNAKE_CASE (3–40 characters).');
    if (!reason.trim()) return setError('Enter a reason – role and permission changes are audited.');
    setBusy(true);
    try {
      if (editing) await api.patch(`/admin/roles/${editing.id}`, { description, isActive, ...(locked ? {} : { permissionCodes: [...selected] }), reason: reason.trim() });
      else await api.post('/admin/roles', { name, description: description || undefined, scope, permissionCodes: [...selected], reason: reason.trim() });
      toast.success(editing ? 'Role updated.' : 'Role created.');
      onSaved();
      onClose();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };

  return (
    <Dialog open onClose={() => !busy && onClose()} title={editing ? `Edit role: ${editing.name}` : 'Create custom role'} className="max-w-3xl">
      {locked && <Alert tone="info" className="mb-4">SUPER_ADMIN always holds every permission and cannot be restricted.</Alert>}
      {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Role name" htmlFor="rname"><Input id="rname" className="font-mono uppercase" disabled={!!editing} value={name} onChange={(e) => setName(e.target.value.toUpperCase())} placeholder="e.g. REGIONAL_MANAGER" /></Field>
        <Field label="Data scope" htmlFor="rscope" hint={scope === 'OWNER' ? 'Always confined to one bus owner’s data' : 'Can see all owners (subject to permissions)'}>
          <Select id="rscope" disabled={!!editing} value={scope} onChange={(e) => setScope(e.target.value as 'PLATFORM' | 'OWNER')}><option value="OWNER">Owner (tenant-isolated)</option><option value="PLATFORM">Platform</option></Select>
        </Field>
        <Field label="Description" htmlFor="rdesc"><Input id="rdesc" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} /></Field>
      </div>
      {editing && !locked && (
        <label className="mt-3 flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} className="h-4 w-4 accent-brand" /> Role is active</label>
      )}
      <div className="mt-5 max-h-80 space-y-4 overflow-y-auto rounded-xl border border-line p-4">
        {groups.map((g) => (
          <fieldset key={g.module} disabled={locked}>
            <legend className="mb-1 flex w-full items-center justify-between">
              <span className="text-sm font-bold capitalize text-brand">{g.module}</span>
              {!locked && <button type="button" className="text-xs font-semibold text-brand hover:underline" onClick={() => toggleModule(g)}>Toggle all</button>}
            </legend>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {g.permissions.map((p) => (
                <label key={p.code} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1 h-4 w-4 accent-brand" checked={locked || selected.has(p.code)} onChange={() => toggle(p.code)} />
                  <span><span className="font-mono text-xs font-semibold">{p.code}</span><br /><span className="text-xs text-muted">{p.description}</span></span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      <Field className="mt-4" label="Reason for change" htmlFor="rreason"><Input id="rreason" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <div className="mt-5 flex justify-end gap-3"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>{editing ? 'Save role' : 'Create role'}</Button></div>
    </Dialog>
  );
}

export default function RolesPage() {
  const canManage = useCan('roles.manage');
  const roles = useAsync((s) => api.get<Role[]>('/admin/roles', undefined, s), []);
  const perms = useAsync((s) => api.get<PermissionGroup[]>('/admin/permissions', undefined, s), []);
  const [dialog, setDialog] = useState<Role | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Role | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const totalPerms = useMemo(() => perms.data?.reduce((n, g) => n + g.permissions.length, 0) ?? 0, [perms.data]);

  const remove = async () => {
    if (!deleting) return;
    if (!reason.trim()) return toast.error('Enter a reason.');
    setBusy(true);
    try { await api.delete(`/admin/roles/${deleting.id}`, { reason: reason.trim() }); toast.success('Role deleted.'); setDeleting(null); setReason(''); roles.reload(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Roles & permissions" description="Granular, configurable access control. Owner-scoped roles are always confined to their own owner’s data." actions={canManage && <Button onClick={() => setDialog('new')}><Plus className="h-4 w-4" /> Create custom role</Button>} />
      {roles.error && <ErrorState message={roles.error} onRetry={roles.reload} />}
      {roles.loading && !roles.data && <Skeleton className="h-72 rounded-card" />}
      {roles.data && (roles.data.length === 0 ? <EmptyState title="No roles" /> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {roles.data.map((r) => (
            <Card key={r.id} className="flex flex-col p-5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-mono text-base font-extrabold text-brand">{r.name}</h2>
                  <p className="mt-1 min-h-10 text-sm text-muted">{r.description ?? '—'}</p>
                </div>
                <div className="flex flex-col items-end gap-1">
                  {r.isSystem && <Badge tone="brand">System</Badge>}
                  <Badge tone={r.scope === 'OWNER' ? 'warning' : 'neutral'}>{r.scope === 'OWNER' ? 'Owner-scoped' : 'Platform'}</Badge>
                  {!r.isActive && <Badge tone="danger">Disabled</Badge>}
                </div>
              </div>
              <p className="mt-3 text-sm"><b>{r.name === 'SUPER_ADMIN' ? totalPerms : r.permissions.length}</b> permissions · <b>{r.userCount}</b> user{r.userCount === 1 ? '' : 's'}</p>
              <div className="mt-2 flex flex-wrap gap-1">{r.permissions.slice(0, 6).map((p) => <span key={p} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">{p}</span>)}{r.permissions.length > 6 && <span className="text-xs text-muted">+{r.permissions.length - 6} more</span>}</div>
              {canManage && (
                <div className="mt-auto flex gap-2 pt-4">
                  <Button size="sm" variant="outline" onClick={() => setDialog(r)}><Pencil className="h-4 w-4" /> {r.name === 'SUPER_ADMIN' ? 'View' : 'Edit'}</Button>
                  {!r.isSystem && <Button size="sm" variant="ghost" className="text-danger hover:bg-red-50" onClick={() => setDeleting(r)} aria-label={`Delete ${r.name}`}><Trash2 className="h-4 w-4" /></Button>}
                </div>
              )}
            </Card>
          ))}
        </div>
      ))}
      {dialog && perms.data && <RoleDialog role={dialog} groups={perms.data} onClose={() => setDialog(null)} onSaved={roles.reload} />}
      <ConfirmDialog open={!!deleting} danger busy={busy} title="Delete role?" confirmLabel="Delete role" onClose={() => setDeleting(null)} onConfirm={remove}
        message={<><p>Delete <b>{deleting?.name}</b>? Roles that still have users cannot be deleted.</p><Input className="mt-3" aria-label="Reason" placeholder="Reason (audited)" value={reason} onChange={(e) => setReason(e.target.value)} /></>} />
    </>
  );
}
