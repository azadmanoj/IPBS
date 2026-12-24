import { zodResolver } from '@hookform/resolvers/zod';
import { Check, Eye, FileText, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { ConfirmDialog, PageHeader, Switch, Table, td, th } from '@/components/admin-ui';
import { LayoutPreview } from '@/components/layout-preview';
import { OwnerSelect } from '@/components/owner-select';
import { ReasonDialog } from '@/components/reason-dialog';
import { StatusBadge } from '@/components/status-badge';
import { useCan, useOwnerScope } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { busApi } from '@/lib/clients/ops';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { api, errorMessage } from '@/lib/api';
import { titleCase } from '@/lib/format';
import type { Bus, SeatLayoutDetail, SeatLayoutSummary } from '@/types/api';

const AMENITIES = ['AC', 'Charging point', 'Reading light', 'Blanket', 'Water bottle', 'Live tracking', 'WiFi', 'Snacks'];

const createSchema = z.object({
  registrationNumber: z.string().trim().min(4, 'Enter the registration number').max(20).regex(/^[A-Za-z0-9][A-Za-z0-9 -]+$/, 'Use letters, numbers, spaces or hyphens'),
  name: z.string().trim().min(2, 'Enter a bus name').max(80),
  busType: z.enum(['SEATER', 'SLEEPER', 'SEATER_SLEEPER']),
  isAc: z.boolean(),
  seatLayoutId: z.string().min(1, 'Select a seat layout'),
});
type CreateForm = z.infer<typeof createSchema>;

function BusDialog({ bus, onClose, onSaved }: { bus: Bus | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const editing = bus && bus !== 'new' ? bus : null;
  const layouts = useAsync((s) => api.get<SeatLayoutSummary[]>('/admin/seat-layouts', undefined, s), []);
  const [amenities, setAmenities] = useState<string[]>([]);
  const { isPlatform } = useOwnerScope();
  const [ownerId, setOwnerId] = useState('');
  const [error, setError] = useState('');
  const [previewId, setPreviewId] = useState('');
  const preview = useAsync((s) => (previewId ? api.get<SeatLayoutDetail>(`/admin/seat-layouts/${previewId}`, undefined, s) : Promise.resolve(null)), [previewId]);

  const defaults = useMemo<CreateForm>(
    () => editing ? { registrationNumber: editing.registrationNumber, name: editing.name, busType: editing.busType, isAc: editing.isAc, seatLayoutId: editing.seatLayout.id } : { registrationNumber: '', name: '', busType: 'SLEEPER', isAc: true, seatLayoutId: '' },
    [editing],
  );
  const { register, handleSubmit, reset, watch, setValue, formState: { errors, isSubmitting } } = useForm<CreateForm>({ resolver: zodResolver(createSchema), defaultValues: defaults });
  useEffect(() => { reset(defaults); setAmenities(editing?.amenities ?? ['AC', 'Charging point']); setError(''); setPreviewId(editing?.seatLayout.id ?? ''); }, [defaults, editing, reset, bus]);

  const layoutId = watch('seatLayoutId');
  useEffect(() => { if (layoutId) setPreviewId(layoutId); }, [layoutId]);

  const submit = handleSubmit(async (v) => {
    setError('');
    if (!editing && isPlatform && !ownerId) return setError('Select the owner of this bus.');
    try {
      if (editing) {
        await api.patch(`/admin/buses/${editing.id}`, { name: v.name, busType: v.busType, isAc: v.isAc, amenities });
        toast.success('Bus updated.');
      } else {
        await api.post('/admin/buses', { ...v, amenities, ownerId: ownerId || undefined });
        toast.success(isPlatform ? 'Bus added.' : 'Bus submitted for approval. Upload its documents, then the platform team will review it.');
      }
      onSaved();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  return (
    <Dialog open={!!bus} onClose={onClose} title={editing ? 'Edit bus' : 'Add bus'} className="max-w-2xl">
      {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
      <form onSubmit={submit} noValidate className="space-y-4">
        {isPlatform && !editing && <Field label="Owner" htmlFor="ownerId"><OwnerSelect value={ownerId} onChange={setOwnerId} /></Field>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Registration number" htmlFor="reg" error={errors.registrationNumber?.message}><Input id="reg" disabled={!!editing} className="uppercase" placeholder="MP09-IP-0006" invalid={!!errors.registrationNumber} {...register('registrationNumber')} /></Field>
          <Field label="Bus name" htmlFor="name" error={errors.name?.message}><Input id="name" invalid={!!errors.name} {...register('name')} /></Field>
          <Field label="Bus type" htmlFor="busType"><Select id="busType" {...register('busType')}><option value="SLEEPER">Sleeper</option><option value="SEATER">Seater</option><option value="SEATER_SLEEPER">Seater + Sleeper</option></Select></Field>
          <Field label="AC configuration" htmlFor="isAc"><Select id="isAc" value={String(watch('isAc'))} onChange={(e) => setValue('isAc', e.target.value === 'true')}><option value="true">AC</option><option value="false">Non-AC</option></Select></Field>
        </div>
        <Field label="Seat layout" htmlFor="layout" error={errors.seatLayoutId?.message} hint={editing ? 'Layout cannot be changed after a bus is created.' : 'Create new layouts under “Seat layouts”.'}>
          <Select id="layout" disabled={!!editing} invalid={!!errors.seatLayoutId} {...register('seatLayoutId')}>
            <option value="">Select layout</option>
            {layouts.data?.map((l) => <option key={l.id} value={l.id}>{l.name} · {l.totalSeats} seats / {l.totalBerths} berths</option>)}
          </Select>
        </Field>
        {preview.data && <LayoutPreview seats={preview.data.seats} rows={preview.data.rows} columns={preview.data.columns} />}
        <div>
          <p className="mb-2 text-sm font-medium">Amenities</p>
          <div className="flex flex-wrap gap-2">
            {AMENITIES.map((a) => {
              const on = amenities.includes(a);
              return <button key={a} type="button" aria-pressed={on} onClick={() => setAmenities((cur) => (on ? cur.filter((x) => x !== a) : [...cur, a]))} className={`rounded-full border px-3 py-1 text-sm font-semibold transition ${on ? 'border-brand bg-brand text-white' : 'border-line bg-white text-slate-600 hover:border-brand/40'}`}>{a}</button>;
            })}
          </div>
        </div>
        <div className="flex justify-end gap-3 pt-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" loading={isSubmitting}>{editing ? 'Save changes' : 'Add bus'}</Button></div>
      </form>
    </Dialog>
  );
}

export default function BusesPage() {
  const list = useAsync((s) => api.get<Bus[]>('/admin/buses', undefined, s), []);
  const [params, setParams] = useSearchParams();
  const approval = params.get('status') ?? '';
  const { isPlatform } = useOwnerScope();
  const canApprove = useCan('buses.approve');
  const { run, busy: acting } = useSubmit();
  const [rejecting, setRejecting] = useState<Bus | null>(null);
  const [dialog, setDialog] = useState<Bus | 'new' | null>(null);
  const [removing, setRemoving] = useState<Bus | null>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<Bus | null>(null);
  const viewLayout = useAsync((s) => (view ? api.get<SeatLayoutDetail>(`/admin/seat-layouts/${view.seatLayout.id}`, undefined, s) : Promise.resolve(null)), [view?.seatLayout.id]);
  const toast = useToast();

  const visible = list.data?.filter((b) => !approval || b.approvalStatus === approval);
  const pendingCount = list.data?.filter((b) => b.approvalStatus === 'PENDING_APPROVAL').length ?? 0;

  const setActive = async (b: Bus, isActive: boolean) => {
    try {
      await api.patch(`/admin/buses/${b.id}`, { isActive });
      toast.success(isActive ? 'Bus activated.' : 'Bus deactivated.');
      list.reload();
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      const res = await api.delete<{ deleted: boolean; deactivated: boolean }>(`/admin/buses/${removing.id}`);
      toast.success(res.deleted ? 'Bus deleted.' : 'Bus has trip history, so it was deactivated instead.');
      setRemoving(null);
      list.reload();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Buses" description="New buses are reviewed by the platform before they can run trips." actions={<Button onClick={() => setDialog('new')}><Plus className="h-4 w-4" /> {isPlatform ? 'Add bus' : 'Register bus'}</Button>} />
      <div className="mb-4 flex items-center gap-3">
        <label htmlFor="bus-status" className="text-sm font-semibold text-muted">Approval</label>
        <Select id="bus-status" className="w-56" value={approval} onChange={(e) => setParams(e.target.value ? { status: e.target.value } : {}, { replace: true })}>
          <option value="">All buses</option>
          <option value="PENDING_APPROVAL">Awaiting approval{pendingCount ? ` (${pendingCount})` : ''}</option>
          <option value="APPROVED">Approved</option>
          <option value="REJECTED">Rejected</option>
        </Select>
      </div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-72 rounded-card" />}
      {visible && (visible.length === 0 ? <EmptyState title={approval ? 'No buses with this approval status' : 'No buses yet'} action={approval ? undefined : <Button onClick={() => setDialog('new')}>{isPlatform ? 'Add bus' : 'Register bus'}</Button>} /> : (
        <Table minWidth={900}>
          <thead className="border-b border-line bg-slate-50"><tr>{['Bus', 'Owner', 'Registration', 'Type', 'Layout', 'Seats / berths', 'Trips', 'Approval', 'Active', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {visible.map((b) => (
              <tr key={b.id} className="hover:bg-slate-50/70">
                <td className={`${td} font-semibold`}>{b.name}</td>
                <td className={`${td} text-xs`}>{(b as any).owner?.name ?? '—'}</td>
                <td className={`${td} font-mono text-xs`}>{b.registrationNumber}</td>
                <td className={td}><Badge tone={b.isAc ? 'brand' : 'neutral'}>{b.isAc ? 'AC' : 'Non-AC'}</Badge> <span className="text-xs text-muted">{titleCase(b.busType)}</span></td>
                <td className={td}>{b.seatLayout.name}</td>
                <td className={td}>{b.totalSeats} / {b.totalBerths}</td>
                <td className={td}>{b.tripCount}</td>
                <td className={td}>
                  <StatusBadge status={b.approvalStatus} />
                  {b.approvalStatus === 'REJECTED' && b.rejectionReason && <p className="mt-1 max-w-44 text-xs text-danger">{b.rejectionReason}</p>}
                </td>
                <td className={td}><Switch checked={b.isActive && b.approvalStatus === 'APPROVED'} disabled={b.approvalStatus !== 'APPROVED'} onChange={(v) => setActive(b, v)} label={`${b.isActive ? 'Deactivate' : 'Activate'} ${b.name}`} /></td>
                <td className={`${td} whitespace-nowrap text-right`}>
                  {canApprove && b.approvalStatus === 'PENDING_APPROVAL' && (
                    <>
                      <Button size="sm" variant="outline" disabled={acting} onClick={() => run(async () => { await busApi.approve(b.id); list.reload(); }, { success: `${b.name} approved.` })}><Check className="h-4 w-4" /> Approve</Button>{' '}
                      <Button size="sm" variant="ghost" className="text-danger hover:bg-red-50" onClick={() => setRejecting(b)}><X className="h-4 w-4" /> Reject</Button>
                    </>
                  )}
                  {!canApprove && b.approvalStatus === 'REJECTED' && <Button size="sm" variant="outline" disabled={acting} onClick={() => run(async () => { await busApi.resubmit(b.id); list.reload(); }, { success: 'Resubmitted for approval.' })}><RotateCcw className="h-4 w-4" /> Resubmit</Button>}
                  <Button asChild size="sm" variant="ghost" aria-label="Documents"><Link to="/fleet?tab=buses" title="Documents & maintenance"><FileText className="h-4 w-4" /></Link></Button>
                  <Button size="sm" variant="ghost" onClick={() => setView(b)} aria-label="View layout"><Eye className="h-4 w-4" /></Button>
                  <Button size="sm" variant="ghost" onClick={() => setDialog(b)} aria-label="Edit bus"><Pencil className="h-4 w-4" /></Button>
                  <Button size="sm" variant="ghost" className="text-danger hover:bg-red-50" onClick={() => setRemoving(b)} aria-label="Delete bus"><Trash2 className="h-4 w-4" /></Button>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      ))}
      <ReasonDialog open={!!rejecting} title={`Reject ${rejecting?.name ?? 'bus'}`} danger confirmLabel="Reject bus" message="The owner sees this reason and can correct the details and resubmit." success="Bus rejected."
        onConfirm={async (reason) => { await busApi.reject(rejecting!.id, reason); list.reload(); }} onClose={() => setRejecting(null)} />
      <BusDialog bus={dialog} onClose={() => setDialog(null)} onSaved={list.reload} />
      <ConfirmDialog open={!!removing} title="Delete or deactivate bus?" danger busy={busy} confirmLabel="Delete" onClose={() => setRemoving(null)} onConfirm={remove}
        message={<>Buses with trip history are deactivated instead of deleted. <b>{removing?.name}</b> has {removing?.tripCount ?? 0} trip(s).</>} />
      <Dialog open={!!view} onClose={() => setView(null)} title={view ? `${view.name} – seat layout` : ''} description={view ? `${view.totalSeats} seats · ${view.totalBerths} berths` : undefined} className="max-w-2xl">
        {viewLayout.loading ? <Skeleton className="h-48" /> : viewLayout.data && <LayoutPreview seats={viewLayout.data.seats} rows={viewLayout.data.rows} columns={viewLayout.data.columns} />}
      </Dialog>
    </>
  );
}
