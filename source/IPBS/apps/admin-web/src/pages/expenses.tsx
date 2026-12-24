import { Paperclip, Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { PageHeader, Pagination, Table, td, th } from '@/components/admin-ui';
import { OwnerSelect } from '@/components/owner-select';
import { ReasonDialog } from '@/components/reason-dialog';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Alert, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCan, useOwnerScope } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { api } from '@/lib/api';
import { expenseApi, type Expense } from '@/lib/clients/ops';
import { receiptsApi, type Receipt } from '@/lib/clients/payments';
import { fmtAmount, fmtDateTime, fmtYmd, todayIst } from '@/lib/format';
import type { Bus } from '@/types/api';

function ExpenseDialog({ ownerId, onClose, onSaved }: { ownerId: string; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useSubmit();
  const categories = useAsync((s) => expenseApi.categories(ownerId || undefined, s), [ownerId]);
  const buses = useAsync((s) => api.get<Bus[]>('/admin/buses', { ownerId: ownerId || undefined }, s), [ownerId]);
  const [f, setF] = useState({ categoryId: '', amount: '', incurredOn: todayIst(), busId: '', payee: '', description: '' });
  const [touched, setTouched] = useState(false);
  const errors: Record<string, string> = {};
  if (!f.categoryId) errors.categoryId = 'Select a category';
  if (!f.amount || Number.isNaN(Number(f.amount)) || Number(f.amount) <= 0 || !/^\d+(\.\d{1,2})?$/.test(f.amount)) errors.amount = 'Enter an amount (up to 2 decimals)';
  if (!f.incurredOn) errors.incurredOn = 'Select the date';

  const save = async (submit: boolean) => {
    setTouched(true);
    if (Object.keys(errors).length) return;
    const r = await run(() => expenseApi.create({ categoryId: f.categoryId, amount: Number(f.amount), incurredOn: f.incurredOn, busId: f.busId || undefined, payee: f.payee.trim() || undefined, description: f.description.trim() || undefined, submit, ownerId: ownerId || undefined }), { success: submit ? 'Expense submitted for approval.' : 'Expense saved as a draft.' });
    if (r.ok) { onSaved(); onClose(); }
  };

  return (
    <Dialog open onClose={() => !busy && onClose()} title="Record an expense" description="Approved expenses are deducted in settlements only where the agreement says so." className="max-w-xl">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Category" htmlFor="ex-cat" error={touched ? errors.categoryId : undefined}>
          <Select id="ex-cat" value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
            <option value="">Select category</option>
            {categories.data?.filter((c) => c.kind === 'EXPENSE').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Amount" htmlFor="ex-amt" error={touched ? errors.amount : undefined}><Input id="ex-amt" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Date incurred" htmlFor="ex-date" error={touched ? errors.incurredOn : undefined}><Input id="ex-date" type="date" max={todayIst()} value={f.incurredOn} onChange={(e) => setF({ ...f, incurredOn: e.target.value })} /></Field>
        <Field label="Bus (optional)" htmlFor="ex-bus"><Select id="ex-bus" value={f.busId} onChange={(e) => setF({ ...f, busId: e.target.value })}><option value="">Not bus-specific</option>{buses.data?.map((b) => <option key={b.id} value={b.id}>{b.name} · {b.registrationNumber}</option>)}</Select></Field>
        <Field label="Paid to (optional)" htmlFor="ex-payee"><Input id="ex-payee" maxLength={120} value={f.payee} onChange={(e) => setF({ ...f, payee: e.target.value })} /></Field>
      </div>
      <Field label="Description (optional)" htmlFor="ex-desc" className="mt-4"><Textarea id="ex-desc" className="min-h-20" maxLength={500} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <div className="mt-5 flex justify-end gap-3">
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button variant="outline" disabled={busy} onClick={() => save(false)}>Save draft</Button>
        <Button loading={busy} onClick={() => save(true)}>Submit for approval</Button>
      </div>
    </Dialog>
  );
}

function ReceiptsDialog({ expense, canEdit, onClose, onChanged }: { expense: Expense; canEdit: boolean; onClose: () => void; onChanged: () => void }) {
  const { run, busy } = useSubmit();
  const input = useRef<HTMLInputElement>(null);
  const list = useAsync((s) => receiptsApi.list(expense.id, s), [expense.id]);
  const editable = canEdit && (expense.status === 'DRAFT' || expense.status === 'REJECTED');
  const upload = async (file: File | undefined) => {
    if (!file) return;
    const r = await run(() => receiptsApi.upload(expense.id, file), { success: 'Receipt attached.' });
    if (input.current) input.current.value = '';
    if (r.ok) { list.reload(); onChanged(); }
  };
  const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Receipts" description={`${expense.category.name} · ${fmtAmount(expense.amount, expense.currency)}. PDF, JPG or PNG within the configured size limit.`} className="max-w-lg">
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-24 rounded-card" />}
      {list.data?.length === 0 && <p className="text-sm text-muted">No receipts attached.</p>}
      <ul className="space-y-2">
        {list.data?.map((r: Receipt) => (
          <li key={r.id} className="flex items-center justify-between gap-3 rounded-lg border border-line p-3 text-sm">
            <button type="button" className="min-w-0 text-left text-brand hover:underline" onClick={() => run(() => receiptsApi.download(expense.id, r))}><span className="block truncate font-semibold">{r.fileName}</span><span className="text-xs text-muted">{kb(r.sizeBytes)} · {fmtDateTime(r.createdAt)}</span></button>
            {editable && <Button size="sm" variant="ghost" className="text-danger hover:bg-red-50" aria-label={`Remove ${r.fileName}`} disabled={busy} onClick={() => run(async () => { await receiptsApi.remove(expense.id, r.id); list.reload(); onChanged(); }, { success: 'Receipt removed.' })}><Trash2 className="h-4 w-4" /></Button>}
          </li>
        ))}
      </ul>
      {!editable && <p className="mt-3 text-xs text-muted">Receipts are frozen once an expense is submitted, so what the approver saw is what was approved.</p>}
      <div className="mt-5 flex justify-end gap-3">
        <Button variant="ghost" disabled={busy} onClick={onClose}>Close</Button>
        {editable && (<><input ref={input} type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" className="sr-only" aria-label="Choose receipt file" onChange={(e) => upload(e.target.files?.[0])} /><Button loading={busy} onClick={() => input.current?.click()}><Paperclip className="mr-1 h-4 w-4" /> Attach receipt</Button></>)}
      </div>
    </Dialog>
  );
}

export default function ExpensesPage() {
  const { isPlatform } = useOwnerScope();
  const canCreate = useCan('expenses.create');
  const canApprove = useCan('expenses.approve');
  const { run, busy } = useSubmit();
  const [ownerId, setOwnerId] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [rejecting, setRejecting] = useState<Expense | null>(null);
  const [receipts, setReceipts] = useState<Expense | null>(null);
  const list = useAsync((s) => expenseApi.list({ page, status: status || undefined, ownerId: ownerId || undefined }, s), [page, status, ownerId]);

  const act = (fn: () => Promise<unknown>, success: string) => run(async () => { await fn(); list.reload(); }, { success });

  return (
    <>
      <PageHeader title="Expenses" description="Record operating costs. Submitted expenses wait for independent approval; the person who recorded an expense cannot approve it." actions={canCreate && (!isPlatform || ownerId) ? <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Record expense</Button> : undefined} />
      <div className="mb-5 flex flex-wrap items-end gap-4">
        {isPlatform && <div className="w-64"><label htmlFor="ex-owner" className="mb-1 block text-xs font-semibold text-muted">Owner</label><OwnerSelect id="ex-owner" allowAll value={ownerId} onChange={(v) => { setOwnerId(v); setPage(1); }} /></div>}
        <div className="w-48"><label htmlFor="ex-status" className="mb-1 block text-xs font-semibold text-muted">Status</label>
          <Select id="ex-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option>{['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED'].map((s) => <option key={s} value={s}>{s.charAt(0) + s.slice(1).toLowerCase()}</option>)}</Select>
        </div>
      </div>
      {isPlatform && !ownerId && canCreate && <Alert tone="info" className="mb-4">Choose an owner to record an expense on their behalf.</Alert>}
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-64 rounded-card" />}
      {list.data && (list.data.items.length === 0 ? <EmptyState title="No expenses" description="Recorded expenses appear here." /> : (
        <>
          <Table minWidth={860}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Date', 'Category', 'Bus', 'Details', 'Amount', 'Status', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((e) => (
                <tr key={e.id}>
                  <td className={td}>{fmtYmd(e.incurredOn.slice(0, 10))}</td>
                  <td className={`${td} font-semibold`}>{e.category.name}</td>
                  <td className={`${td} text-xs`}>{e.bus ? `${e.bus.name} (${e.bus.registrationNumber})` : '—'}</td>
                  <td className={`${td} max-w-60 text-xs`}>{e.description ?? '—'}{e.payee && <p className="text-muted">To {e.payee}</p>}{e.status === 'REJECTED' && e.rejectionReason && <p className="mt-1 text-danger">Rejected: {e.rejectionReason}</p>}</td>
                  <td className={`${td} font-semibold`}>{fmtAmount(e.amount, e.currency)}</td>
                  <td className={td}><StatusBadge status={e.status} /></td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    <Button size="sm" variant="ghost" aria-label={`Receipts for ${e.category.name}`} onClick={() => setReceipts(e)}><Paperclip className="mr-1 h-4 w-4" />{e.receiptCount ?? 0}</Button>
                    {canCreate && (e.status === 'DRAFT' || e.status === 'REJECTED') && <Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => expenseApi.submit(e.id), 'Submitted for approval.')}>Submit</Button>}{' '}
                    {canCreate && e.status === 'DRAFT' && <Button size="sm" variant="ghost" className="text-danger hover:bg-red-50" disabled={busy} onClick={() => act(() => expenseApi.remove(e.id), 'Draft deleted.')}>Delete</Button>}
                    {canApprove && e.status === 'SUBMITTED' && (<><Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => expenseApi.approve(e.id), 'Expense approved.')}>Approve</Button>{' '}<Button size="sm" variant="ghost" className="text-danger hover:bg-red-50" onClick={() => setRejecting(e)}>Reject</Button></>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </>
      ))}
      {receipts && <ReceiptsDialog expense={receipts} canEdit={canCreate} onClose={() => setReceipts(null)} onChanged={list.reload} />}
      {creating && <ExpenseDialog ownerId={ownerId} onClose={() => setCreating(false)} onSaved={list.reload} />}
      <ReasonDialog open={!!rejecting} title="Reject expense" danger confirmLabel="Reject" success="Expense rejected." onConfirm={async (reason) => { await expenseApi.reject(rejecting!.id, reason); list.reload(); }} onClose={() => setRejecting(null)} />
    </>
  );
}
