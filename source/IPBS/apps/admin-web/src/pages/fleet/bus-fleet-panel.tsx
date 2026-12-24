import { Download, Plus, Trash2, Wrench } from 'lucide-react';
import { useRef, useState } from 'react';
import { ConfirmDialog, Table, td, th } from '@/components/admin-ui';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Alert, Badge, Card, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCan } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { busApi } from '@/lib/clients/ops';
import { ReasonDialog } from '@/components/reason-dialog';
import { StatusBadge } from '@/components/status-badge';
import { BUS_DOCUMENT_TYPES, fleetApi, type BusDocument, type BusDocumentType, type MaintenanceTask } from '@/lib/clients/fleet';
import { fmtDate, titleCase, todayIst } from '@/lib/format';
import type { Bus } from '@/types/api';

const daysLeft = (ymd: string | null) => (ymd ? Math.round((Date.parse(`${ymd}T00:00:00Z`) - Date.parse(`${todayIst()}T00:00:00Z`)) / 86_400_000) : null);

function ExpiryBadge({ ymd }: { ymd: string | null }) {
  const d = daysLeft(ymd);
  if (d === null) return <Badge tone="neutral">No expiry</Badge>;
  if (d < 0) return <Badge tone="danger">Expired {-d}d ago</Badge>;
  if (d <= 30) return <Badge tone="warning">{d}d left</Badge>;
  return <Badge tone="success">{d}d left</Badge>;
}

function DocumentDialog({ busId, onClose, onSaved }: { busId: string; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useSubmit();
  const fileRef = useRef<HTMLInputElement>(null);
  const [f, setF] = useState({ type: 'INSURANCE' as BusDocumentType, number: '', issuedOn: '', expiresOn: '', notes: '' });
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  const save = async () => {
    setError('');
    if (!f.expiresOn) return setError('Enter the expiry date – it drives the expiry alerts.');
    if (f.issuedOn && f.issuedOn > f.expiresOn) return setError('The issue date cannot be after the expiry date.');
    const r = await run(() => fleetApi.addDocument(busId, { type: f.type, number: f.number.trim() || undefined, issuedOn: f.issuedOn || undefined, expiresOn: f.expiresOn, notes: f.notes.trim() || undefined }, file ?? undefined), { success: 'Document added.' });
    if (r.ok) { onSaved(); onClose(); }
  };
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Add vehicle document">
      {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Type" htmlFor="vd-type"><Select id="vd-type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as BusDocumentType })}>{BUS_DOCUMENT_TYPES.map((t) => <option key={t} value={t}>{titleCase(t)}</option>)}</Select></Field>
        <Field label="Document number" htmlFor="vd-no"><Input id="vd-no" value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} /></Field>
        <Field label="Issued on" htmlFor="vd-iss"><Input id="vd-iss" type="date" value={f.issuedOn} onChange={(e) => setF({ ...f, issuedOn: e.target.value })} /></Field>
        <Field label="Expires on" htmlFor="vd-exp"><Input id="vd-exp" type="date" value={f.expiresOn} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} /></Field>
        <Field className="sm:col-span-2" label="File (optional)" htmlFor="vd-file" hint="Size and types follow the platform upload policy."><input id="vd-file" ref={fileRef} type="file" accept=".pdf,.png,.jpg,.jpeg" className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-brand-50 file:px-3 file:py-2.5 file:font-semibold file:text-brand" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <Field className="sm:col-span-2" label="Notes" htmlFor="vd-notes"><Textarea id="vd-notes" className="min-h-20" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
      <div className="mt-5 flex justify-end gap-3"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Add document</Button></div>
    </Dialog>
  );
}

function MaintenanceDialog({ busId, onClose, onSaved }: { busId: string; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useSubmit();
  const [f, setF] = useState({ title: '', description: '', dueOn: '', repeat: '' });
  const [error, setError] = useState('');
  const save = async () => {
    setError('');
    if (f.title.trim().length < 2) return setError('Enter what needs doing.');
    if (!f.dueOn) return setError('Enter the due date.');
    if (f.repeat && !/^\d+$/.test(f.repeat)) return setError('Repeat interval must be whole days.');
    const r = await run(() => fleetApi.addMaintenance(busId, { title: f.title.trim(), description: f.description.trim() || undefined, dueOn: f.dueOn, repeatEveryDays: f.repeat ? Number(f.repeat) : undefined }), { success: 'Maintenance scheduled.' });
    if (r.ok) { onSaved(); onClose(); }
  };
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Schedule maintenance">
      {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
      <div className="grid gap-4">
        <Field label="Task" htmlFor="m-title"><Input id="m-title" maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Due on" htmlFor="m-due"><Input id="m-due" type="date" value={f.dueOn} onChange={(e) => setF({ ...f, dueOn: e.target.value })} /></Field>
          <Field label="Repeat every (days, optional)" htmlFor="m-rep"><Input id="m-rep" inputMode="numeric" value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value })} /></Field>
        </div>
        <Field label="Details" htmlFor="m-desc"><Textarea id="m-desc" className="min-h-20" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      </div>
      <div className="mt-5 flex justify-end gap-3"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Schedule</Button></div>
    </Dialog>
  );
}

function CompleteDialog({ busId, task, onClose, onSaved }: { busId: string; task: MaintenanceTask; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useSubmit();
  const [done, setDone] = useState(todayIst());
  const [cost, setCost] = useState('');
  const save = async () => {
    const r = await run(() => fleetApi.completeMaintenance(busId, task.id, { completedOn: done, cost: cost ? Number(cost) : undefined }), { success: 'Marked complete.' });
    if (r.ok) { onSaved(); onClose(); }
  };
  return (
    <Dialog open onClose={() => !busy && onClose()} title={`Complete: ${task.title}`}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Completed on" htmlFor="mc-done"><Input id="mc-done" type="date" value={done} onChange={(e) => setDone(e.target.value)} /></Field>
        <Field label="Cost (optional)" htmlFor="mc-cost"><Input id="mc-cost" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></Field>
      </div>
      {task.repeatEveryDays && <p className="mt-3 text-sm text-muted">This task repeats every {task.repeatEveryDays} days; the next one is scheduled automatically.</p>}
      <div className="mt-5 flex justify-end gap-3"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Mark complete</Button></div>
    </Dialog>
  );
}

export function BusFleetPanel({ bus }: { bus: Bus }) {
  const canManage = useCan('fleet.manage');
  const canReview = useCan('buses.approve');
  const [rejectingDoc, setRejectingDoc] = useState<BusDocument | null>(null);
  const { run, busy } = useSubmit();
  const docs = useAsync((s) => fleetApi.documents(bus.id, s), [bus.id]);
  const maint = useAsync((s) => fleetApi.maintenance(bus.id, s), [bus.id]);
  const [addDoc, setAddDoc] = useState(false);
  const [addTask, setAddTask] = useState(false);
  const [removing, setRemoving] = useState<BusDocument | null>(null);
  const [completing, setCompleting] = useState<MaintenanceTask | null>(null);

  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <Card className="p-5">
        <div className="mb-3 flex items-center justify-between"><h3 className="text-lg font-bold">Documents &amp; expiry</h3>{canManage && <Button size="sm" variant="outline" onClick={() => setAddDoc(true)}><Plus className="h-4 w-4" /> Add</Button>}</div>
        {docs.error && <ErrorState message={docs.error} onRetry={docs.reload} />}
        {!docs.data && !docs.error && <Skeleton className="h-28" />}
        {docs.data?.length === 0 && <p className="text-sm text-muted">No insurance, permit, fitness or pollution documents recorded for this bus.</p>}
        {docs.data && docs.data.length > 0 && (
          <Table minWidth={520}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Document', 'Expires', 'Expiry', 'Review', ''].map((h, i) => <th key={`${h}${i}`} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {docs.data.map((d) => (
                <tr key={d.id}>
                  <td className={td}><b>{titleCase(d.type)}</b><p className="text-xs text-muted">{d.number ?? ''}</p></td>
                  <td className={td}>{d.expiresOn ? fmtDate(d.expiresOn) : '—'}</td>
                  <td className={td}><ExpiryBadge ymd={d.expiresOn} /></td>
                  <td className={td}>
                    <StatusBadge status={d.status} />
                    {d.status === 'REJECTED' && d.rejectionReason && <p className="mt-1 max-w-48 text-xs text-danger">{d.rejectionReason}</p>}
                    {canReview && d.status !== 'VERIFIED' && <button className="mt-1 block text-xs font-semibold text-brand hover:underline" onClick={() => run(async () => { await busApi.verifyDocument(bus.id, d.id); docs.reload(); }, { success: 'Document verified.' })}>Verify</button>}
                    {canReview && d.status === 'PENDING' && <button className="block text-xs font-semibold text-danger hover:underline" onClick={() => setRejectingDoc(d)}>Reject</button>}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>
                    {d.hasFile && <Button size="icon" variant="ghost" aria-label={`Download ${d.type}`} onClick={() => run(() => fleetApi.downloadDocument(bus.id, d))}><Download className="h-4 w-4" /></Button>}
                    {canManage && <Button size="icon" variant="ghost" aria-label={`Delete ${d.type}`} onClick={() => setRemoving(d)}><Trash2 className="h-4 w-4 text-danger" /></Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Card className="p-5">
        <div className="mb-3 flex items-center justify-between"><h3 className="text-lg font-bold">Maintenance</h3>{canManage && <Button size="sm" variant="outline" onClick={() => setAddTask(true)}><Wrench className="h-4 w-4" /> Schedule</Button>}</div>
        {maint.error && <ErrorState message={maint.error} onRetry={maint.reload} />}
        {!maint.data && !maint.error && <Skeleton className="h-28" />}
        {maint.data?.length === 0 && <p className="text-sm text-muted">No maintenance scheduled.</p>}
        {maint.data && maint.data.length > 0 && (
          <ul className="divide-y divide-line">
            {maint.data.map((m) => {
              const d = daysLeft(m.dueOn);
              const open = m.status === 'SCHEDULED' || m.status === 'IN_PROGRESS';
              return (
                <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                  <div>
                    <p className="font-semibold">{m.title} <StatusBadge status={m.status} /></p>
                    <p className="text-xs text-muted">Due {fmtDate(m.dueOn)}{open && d !== null ? (d < 0 ? ` · overdue by ${-d}d` : ` · in ${d}d`) : ''}{m.completedOn ? ` · done ${fmtDate(m.completedOn)}` : ''}{m.repeatEveryDays ? ` · every ${m.repeatEveryDays}d` : ''}</p>
                  </div>
                  {open && canManage && (
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => setCompleting(m)}>Complete</Button>
                      <Button size="sm" variant="ghost" loading={busy} onClick={async () => { const r = await run(() => fleetApi.cancelMaintenance(bus.id, m.id), { success: 'Task cancelled.' }); if (r.ok) maint.reload(); }}>Cancel</Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <ReasonDialog open={!!rejectingDoc} title="Reject document" danger confirmLabel="Reject" message={<>The owner is asked to upload a corrected <b>{rejectingDoc ? titleCase(rejectingDoc.type) : ''}</b>.</>} success="Document rejected."
        onConfirm={async (reason) => { await busApi.rejectDocument(bus.id, rejectingDoc!.id, reason); docs.reload(); }} onClose={() => setRejectingDoc(null)} />
      {addDoc && <DocumentDialog busId={bus.id} onClose={() => setAddDoc(false)} onSaved={docs.reload} />}
      {addTask && <MaintenanceDialog busId={bus.id} onClose={() => setAddTask(false)} onSaved={maint.reload} />}
      {completing && <CompleteDialog busId={bus.id} task={completing} onClose={() => setCompleting(null)} onSaved={maint.reload} />}
      <ConfirmDialog open={!!removing} title="Delete document?" message={<>Delete the <b>{removing ? titleCase(removing.type) : ''}</b> record{removing?.hasFile ? ' and its file' : ''}?</>} confirmLabel="Delete" danger busy={busy} onClose={() => setRemoving(null)} onConfirm={async () => { if (!removing) return; const r = await run(() => fleetApi.deleteDocument(bus.id, removing.id), { success: 'Document deleted.' }); if (r.ok) { setRemoving(null); docs.reload(); } }} />
    </div>
  );
}
