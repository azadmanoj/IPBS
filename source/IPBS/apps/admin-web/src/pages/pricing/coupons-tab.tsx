import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Pagination, Table, td, th } from '@/components/admin-ui';
import { OwnerSelect } from '@/components/owner-select';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCanAny, useOwnerScope } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { api } from '@/lib/api';
import { pricingApi, type Coupon } from '@/lib/clients/pricing';
import { buildIst, fmtAmount, fmtDate } from '@/lib/format';
import type { RouteItem } from '@/types/api';
import { ReasonDialog } from '@/components/reason-dialog';

function CouponForm({ coupon, onClose, onSaved }: { coupon: Coupon | 'new'; onClose: () => void; onSaved: () => void }) {
  const editing = coupon === 'new' ? null : coupon;
  const { isPlatform } = useOwnerScope();
  const { run, busy } = useSubmit();
  const routes = useAsync((s) => api.get<RouteItem[]>('/admin/routes', undefined, s), []);
  const [f, setF] = useState(() => ({
    code: editing?.code ?? '', description: editing?.description ?? '', discountType: editing?.discountType ?? ('PERCENT' as 'PERCENT' | 'FLAT'), value: String(editing?.value ?? ''),
    maxDiscount: editing?.maxDiscount != null ? String(editing.maxDiscount) : '', minAmount: editing?.minAmount != null ? String(editing.minAmount) : '',
    validFrom: editing?.validFrom ? editing.validFrom.slice(0, 10) : '', validTo: editing?.validTo ? editing.validTo.slice(0, 10) : '',
    usageLimit: editing?.usageLimit != null ? String(editing.usageLimit) : '', perUserLimit: editing?.perUserLimit != null ? String(editing.perUserLimit) : '',
    ownerId: editing?.ownerId ?? '', routeId: editing?.routeId ?? '', fundedBy: editing?.fundedBy ?? ('PLATFORM' as 'PLATFORM' | 'OWNER'), reason: '',
  }));
  const [errors, setErrors] = useState<string[]>([]);
  const set = (p: Partial<typeof f>) => setF((c) => ({ ...c, ...p }));
  const num = (s: string) => (s.trim() === '' ? undefined : Number(s));

  const save = async () => {
    const errs: string[] = [];
    if (!editing && !/^[A-Z0-9][A-Z0-9_-]{2,29}$/.test(f.code)) errs.push('Code: 3-30 characters – capital letters, digits, - or _.');
    const v = Number(f.value);
    if (!f.value || Number.isNaN(v) || v <= 0) errs.push('Enter the discount value.');
    else if (f.discountType === 'PERCENT' && v > 100) errs.push('A percentage cannot exceed 100.');
    for (const [k, label] of [['maxDiscount', 'Maximum discount'], ['minAmount', 'Minimum fare'], ['usageLimit', 'Total uses'], ['perUserLimit', 'Uses per customer']] as const) {
      const n = num(f[k]);
      if (n !== undefined && (Number.isNaN(n) || n < 0)) errs.push(`${label} must be a positive number.`);
    }
    if (f.discountType === 'FLAT' && f.maxDiscount) errs.push('A cap only applies to percentage coupons.');
    if (f.validFrom && f.validTo && f.validTo < f.validFrom) errs.push('The end date must not be before the start date.');
    if (f.usageLimit && f.perUserLimit && Number(f.perUserLimit) > Number(f.usageLimit)) errs.push('Uses per customer cannot exceed total uses.');
    if (f.reason.trim().length < 3) errs.push('Write a short reason (audit log).');
    setErrors(errs);
    if (errs.length) return;
    const shared = { maxDiscount: num(f.maxDiscount), minAmount: num(f.minAmount), usageLimit: num(f.usageLimit), perUserLimit: num(f.perUserLimit), reason: f.reason.trim() };
    const validFrom = f.validFrom ? new Date(buildIst(f.validFrom, '00:00')).toISOString() : undefined;
    const validTo = f.validTo ? new Date(buildIst(f.validTo, '23:59')).toISOString() : undefined;
    const r = await run(() => (editing
      ? pricingApi.updateCoupon(editing.id, { description: f.description || undefined, value: v, ...shared, maxDiscount: shared.maxDiscount ?? null, minAmount: shared.minAmount ?? null, usageLimit: shared.usageLimit ?? null, perUserLimit: shared.perUserLimit ?? null, validFrom: validFrom ?? null, validTo: validTo ?? null })
      : pricingApi.createCoupon({ code: f.code, description: f.description || undefined, discountType: f.discountType, value: v, ...shared, validFrom, validTo, ownerId: f.ownerId || undefined, routeId: f.routeId || undefined, fundedBy: isPlatform ? f.fundedBy : undefined })),
    { success: editing ? 'Coupon updated.' : 'Coupon created.' });
    if (r.ok) { onSaved(); onClose(); }
  };

  return (
    <Dialog open onClose={() => !busy && onClose()} title={editing ? `Edit ${editing.code}` : 'New coupon'} className="max-w-2xl" description="Bookings already made keep the discount they were priced with.">
      <div className="space-y-4">
        {errors.length > 0 && <Alert tone="danger"><ul className="list-disc pl-4">{errors.map((e) => <li key={e}>{e}</li>)}</ul></Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Code" htmlFor="cp-code"><Input id="cp-code" className="uppercase" disabled={!!editing} value={f.code} onChange={(e) => set({ code: e.target.value.toUpperCase() })} /></Field>
          <Field label="Description (optional)" htmlFor="cp-desc"><Input id="cp-desc" maxLength={200} value={f.description} onChange={(e) => set({ description: e.target.value })} /></Field>
          <Field label="Discount type" htmlFor="cp-type"><Select id="cp-type" disabled={!!editing} value={f.discountType} onChange={(e) => set({ discountType: e.target.value as 'PERCENT' | 'FLAT' })}><option value="PERCENT">Percentage of the fare</option><option value="FLAT">Fixed amount</option></Select></Field>
          <Field label={f.discountType === 'PERCENT' ? 'Percent off' : 'Amount off'} htmlFor="cp-val"><Input id="cp-val" inputMode="decimal" value={f.value} onChange={(e) => set({ value: e.target.value })} /></Field>
          {f.discountType === 'PERCENT' && <Field label="Maximum discount (optional)" htmlFor="cp-max"><Input id="cp-max" inputMode="decimal" value={f.maxDiscount} onChange={(e) => set({ maxDiscount: e.target.value })} /></Field>}
          <Field label="Minimum fare (optional)" htmlFor="cp-min"><Input id="cp-min" inputMode="decimal" value={f.minAmount} onChange={(e) => set({ minAmount: e.target.value })} /></Field>
          <Field label="Valid from (optional)" htmlFor="cp-from"><Input id="cp-from" type="date" value={f.validFrom} onChange={(e) => set({ validFrom: e.target.value })} /></Field>
          <Field label="Valid until (optional)" htmlFor="cp-to"><Input id="cp-to" type="date" min={f.validFrom || undefined} value={f.validTo} onChange={(e) => set({ validTo: e.target.value })} /></Field>
          <Field label="Total uses (optional)" htmlFor="cp-use" hint="Cancelled bookings free the use again."><Input id="cp-use" inputMode="numeric" value={f.usageLimit} onChange={(e) => set({ usageLimit: e.target.value })} /></Field>
          <Field label="Uses per customer (optional)" htmlFor="cp-user"><Input id="cp-user" inputMode="numeric" value={f.perUserLimit} onChange={(e) => set({ perUserLimit: e.target.value })} /></Field>
          {!editing && (
            <Field label="Valid on route (optional)" htmlFor="cp-route"><Select id="cp-route" value={f.routeId} onChange={(e) => set({ routeId: e.target.value })}><option value="">Every route</option>{routes.data?.map((r) => <option key={r.id} value={r.id}>{r.source.name} → {r.destination.name}</option>)}</Select></Field>
          )}
          {!editing && isPlatform && <Field label="Only for owner (optional)" htmlFor="cp-owner"><OwnerSelect id="cp-owner" allowAll value={f.ownerId} onChange={(v) => set({ ownerId: v, fundedBy: v ? 'OWNER' : 'PLATFORM' })} /></Field>}
          {!editing && isPlatform && <Field label="Who pays for the discount" htmlFor="cp-fund" hint="Shown in the ledger."><Select id="cp-fund" value={f.fundedBy} onChange={(e) => set({ fundedBy: e.target.value as 'PLATFORM' | 'OWNER' })}><option value="PLATFORM">Platform</option><option value="OWNER" disabled={!f.ownerId}>Owner</option></Select></Field>}
        </div>
        <Field label="Reason (audit log)" htmlFor="cp-reason"><Input id="cp-reason" maxLength={300} value={f.reason} onChange={(e) => set({ reason: e.target.value })} /></Field>
        <div className="flex justify-end gap-3"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>{editing ? 'Save changes' : 'Create coupon'}</Button></div>
      </div>
    </Dialog>
  );
}

export function CouponsTab() {
  const canWrite = useCanAny('pricing.manage', 'pricing.owner.manage');
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [form, setForm] = useState<Coupon | 'new' | null>(null);
  const [toggling, setToggling] = useState<Coupon | null>(null);
  const list = useAsync((s) => pricingApi.coupons({ page, q: q || undefined }, s), [page, q]);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="w-56"><label htmlFor="cp-q" className="mb-1 block text-xs font-semibold text-muted">Search code</label><Input id="cp-q" className="uppercase" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
        {canWrite && <Button onClick={() => setForm('new')}><Plus className="h-4 w-4" /> New coupon</Button>}
      </div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-48 rounded-card" />}
      {list.data && (list.data.items.length === 0 ? <EmptyState title="No coupons" description="Create a coupon to offer discounts at checkout." /> : (
        <>
          <Table minWidth={900}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Code', 'Discount', 'Conditions', 'Validity', 'Used', 'Paid by', 'Status', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.data.items.map((c) => (
                <tr key={c.id}>
                  <td className={`${td} font-mono font-bold text-brand`}>{c.code}<p className="font-sans text-xs font-normal text-muted">{c.description}</p></td>
                  <td className={td}>{c.discountType === 'PERCENT' ? `${c.value}%${c.maxDiscount ? ` (max ${fmtAmount(c.maxDiscount)})` : ''}` : fmtAmount(c.value)}</td>
                  <td className={`${td} text-xs`}>{c.minAmount ? <p>Min fare {fmtAmount(c.minAmount)}</p> : null}{c.routeId ? <p>One route only</p> : null}{c.ownerId ? <p>One owner only</p> : null}{c.perUserLimit ? <p>{c.perUserLimit} per customer</p> : null}{!c.minAmount && !c.routeId && !c.ownerId && !c.perUserLimit && '—'}</td>
                  <td className={`${td} text-xs`}>{c.validFrom ? fmtDate(c.validFrom) : 'Now'} – {c.validTo ? fmtDate(c.validTo) : 'No end'}</td>
                  <td className={td}>{c.bookings ?? 0}{c.usageLimit ? ` / ${c.usageLimit}` : ''}</td>
                  <td className={td}><Badge tone={c.fundedBy === 'OWNER' ? 'warning' : 'brand'}>{c.fundedBy === 'OWNER' ? 'Owner' : 'Platform'}</Badge></td>
                  <td className={td}><StatusBadge status={c.isActive ? 'ACTIVE' : 'INACTIVE'} /></td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    {canWrite && <Button size="sm" variant="ghost" onClick={() => setForm(c)}>Edit</Button>}
                    {canWrite && <Button size="sm" variant="ghost" onClick={() => setToggling(c)}>{c.isActive ? 'Switch off' : 'Switch on'}</Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={list.data.meta} onPage={setPage} />
        </>
      ))}
      {form && <CouponForm coupon={form} onClose={() => setForm(null)} onSaved={list.reload} />}
      <ReasonDialog open={!!toggling} title={toggling?.isActive ? `Switch off ${toggling.code}` : `Switch on ${toggling?.code ?? ''}`} danger={!!toggling?.isActive} success="Coupon updated."
        onConfirm={async (reason) => { await pricingApi.updateCoupon(toggling!.id, { isActive: !toggling!.isActive, reason }); list.reload(); }} onClose={() => setToggling(null)} />
    </>
  );
}
