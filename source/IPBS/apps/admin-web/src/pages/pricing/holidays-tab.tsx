import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Table, td, th } from '@/components/admin-ui';
import { ReasonDialog } from '@/components/reason-dialog';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useSubmit } from '@/hooks/use-submit';
import { pricingApi, type Holiday } from '@/lib/clients/pricing';
import { fmtYmd } from '@/lib/format';

/** The holiday calendar that the "public holiday" condition of pricing rules reads. */
export function HolidaysTab() {
  const list = useAsync((s) => pricingApi.holidays({}, s), []);
  const { run, busy } = useSubmit();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Holiday | null>(null);
  const [f, setF] = useState({ date: '', name: '', regionCode: '', reason: '' });
  const [err, setErr] = useState('');

  const add = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) return setErr('Choose the date.');
    if (f.name.trim().length < 2) return setErr('Enter the holiday name.');
    if (f.reason.trim().length < 3) return setErr('Write a short reason (audit log).');
    setErr('');
    const r = await run(() => pricingApi.createHoliday({ date: f.date, name: f.name.trim(), regionCode: f.regionCode.trim() || undefined, reason: f.reason.trim() }), { success: 'Holiday added.' });
    if (r.ok) { setAdding(false); setF({ date: '', name: '', regionCode: '', reason: '' }); list.reload(); }
  };

  return (
    <>
      <div className="mb-4 flex justify-end"><Button onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add holiday</Button></div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-40 rounded-card" />}
      {list.data && (list.data.items.length === 0 ? <EmptyState title="No holidays" description="Add the dates on which holiday pricing should apply." /> : (
        <Table minWidth={520}>
          <thead className="border-b border-line bg-slate-50"><tr>{['Date', 'Holiday', 'Region', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {list.data.items.map((h) => (
              <tr key={h.id}><td className={`${td} font-semibold`}>{fmtYmd(h.date.slice(0, 10))}</td><td className={td}>{h.name}</td><td className={td}>{h.regionCode ?? 'Everywhere'}</td>
                <td className={`${td} text-right`}><Button size="icon" variant="ghost" aria-label={`Remove ${h.name}`} onClick={() => setRemoving(h)}><Trash2 className="h-4 w-4 text-danger" /></Button></td></tr>
            ))}
          </tbody>
        </Table>
      ))}
      <Dialog open={adding} onClose={() => !busy && setAdding(false)} title="Add a holiday">
        <div className="space-y-4">
          {err && <p role="alert" className="text-sm font-medium text-danger">{err}</p>}
          <Field label="Date" htmlFor="hd-date"><Input id="hd-date" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Name" htmlFor="hd-name"><Input id="hd-name" maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Region code (optional)" htmlFor="hd-reg"><Input id="hd-reg" maxLength={20} value={f.regionCode} onChange={(e) => setF({ ...f, regionCode: e.target.value })} /></Field>
          <Field label="Reason (audit log)" htmlFor="hd-reason"><Input id="hd-reason" maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
          <div className="flex justify-end gap-3"><Button variant="ghost" disabled={busy} onClick={() => setAdding(false)}>Cancel</Button><Button loading={busy} onClick={add}>Add holiday</Button></div>
        </div>
      </Dialog>
      <ReasonDialog open={!!removing} title={`Remove ${removing?.name ?? 'holiday'}`} danger confirmLabel="Remove" success="Holiday removed." onConfirm={async (reason) => { await pricingApi.deleteHoliday(removing!.id, reason); list.reload(); }} onClose={() => setRemoving(null)} />
    </>
  );
}
