import { Download, FilePlus2, Pencil, Send, ShieldX, ThumbsDown, ThumbsUp, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { PageHeader, Pagination, Table, td, th } from '@/components/admin-ui';
import { DefList } from '@/components/def-list';
import { ReasonDialog } from '@/components/reason-dialog';
import { StatusBadge } from '@/components/status-badge';
import { Tabs } from '@/components/tabs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Alert, Badge, Card, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { useCrumb } from '@/hooks/use-breadcrumb';
import { useCan } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { agreementsApi, type AgreementDetail, type AgreementMeta, type AgreementVersion } from '@/lib/clients/agreements';
import { fmtAmount, fmtDate, fmtDateTime, titleCase } from '@/lib/format';
import { useAppSelector } from '@/store';
import { AgreementTermsForm, termsFromVersion, toTermsInput } from './agreement-form';

const rateText = (c: AgreementVersion['components'][number], currency: string) => (c.rate !== null ? `${c.rate}%` : c.amount !== null ? fmtAmount(c.amount, currency) : '—');

function VersionCard({ v, agreement, current }: { v: AgreementVersion; agreement: AgreementDetail; current: boolean }) {
  const [open, setOpen] = useState(current);
  return (
    <Card className="overflow-hidden">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex w-full flex-wrap items-center justify-between gap-3 p-4 text-left hover:bg-slate-50">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-base font-extrabold text-brand">Version {v.version}</span>
          <StatusBadge status={v.status} />
          {v.agreementType && <Badge tone="neutral">{titleCase(v.agreementType)}</Badge>}
        </div>
        <span className="text-sm text-muted">{fmtDate(v.effectiveFrom)} → {v.effectiveTo ? fmtDate(v.effectiveTo) : 'open-ended'}</span>
      </button>
      {open && (
        <div className="space-y-5 border-t border-line p-4">
          <Table minWidth={820}>
            <thead className="border-b border-line bg-slate-50"><tr>{['Component', 'Type', 'Basis', 'Rate / amount', 'Min / max', 'Charged', 'Tax', 'On refund'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {v.components.map((c) => (
                <tr key={c.id ?? c.label}>
                  <td className={`${td} font-semibold`}>{c.label}{c.description && <p className="text-xs font-normal text-muted">{c.description}</p>}</td>
                  <td className={td}>{titleCase(c.type)}</td>
                  <td className={td}>{titleCase(c.basis)}</td>
                  <td className={`${td} font-bold`}>{rateText(c, v.currency)}</td>
                  <td className={td}>{c.minAmount !== null || c.maxAmount !== null ? `${c.minAmount !== null ? fmtAmount(c.minAmount, v.currency) : '—'} / ${c.maxAmount !== null ? fmtAmount(c.maxAmount, v.currency) : '—'}` : '—'}</td>
                  <td className={td}>{titleCase(c.frequency)}</td>
                  <td className={td}>{c.taxCodes.length ? c.taxCodes.join(', ') : 'None'}</td>
                  <td className={td}>{titleCase(c.refundTreatment)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
          <DefList cols={3} items={[
            ['Currency', v.currency],
            ['Settlement', `${titleCase(v.settlementTerms.frequency)} · hold ${v.settlementTerms.holdDays}d · min payout ${fmtAmount(v.settlementTerms.minimumPayout, v.currency)}`],
            ['Payment terms', `${v.settlementTerms.paymentTermsDays} days`],
            ['Expenses in settlement', v.settlementTerms.deductExpenses ? 'Deducted' : 'Not deducted'],
            ['Reason', v.changeReason],
            ['Notes', v.notes],
            ['Created', fmtDateTime(v.createdAt)],
            ['Submitted', v.submittedAt ? fmtDateTime(v.submittedAt) : null],
            ['Owner accepted', v.acceptedAt ? fmtDateTime(v.acceptedAt) : null],
            ['Approved', v.approvedAt ? fmtDateTime(v.approvedAt) : null],
            ['Rejected', v.rejectedAt ? `${fmtDateTime(v.rejectedAt)} – ${v.rejectionReason ?? ''}` : null],
          ]} />
          {agreement.versions.length > 1 && v.version !== agreement.versions[0].version && <p className="text-xs text-muted">Historical terms are kept exactly as they were; a newer version supersedes them going forward only.</p>}
        </div>
      )}
    </Card>
  );
}

function Documents({ agreement, meta, onChanged }: { agreement: AgreementDetail; meta: AgreementMeta | null; onChanged: () => void }) {
  const canEdit = useCan('agreements.create');
  const toast = useToast();
  const { run, busy } = useSubmit();
  const fileRef = useRef<HTMLInputElement>(null);
  const [type, setType] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const upload = async () => {
    if (!type || !file) { toast.error('Choose a document type and a file first.'); return; }
    const r = await run(() => agreementsApi.uploadDocument(agreement.id, type, file), { success: 'Document attached.' });
    if (r.ok) { setFile(null); if (fileRef.current) fileRef.current.value = ''; onChanged(); }
  };
  return (
    <Card className="p-5">
      <h2 className="mb-4 text-lg font-bold">Supporting documents</h2>
      {agreement.documents.length === 0 ? <p className="text-sm text-muted">No documents attached.</p> : (
        <ul className="divide-y divide-line">
          {agreement.documents.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm">
              <span><b>{titleCase(d.type)}</b> · {d.fileName} <span className="text-muted">· {fmtDate(d.createdAt)}</span></span>
              <Button size="sm" variant="outline" onClick={() => run(() => agreementsApi.downloadDocument(agreement.id, d))}><Download className="h-4 w-4" /> Download</Button>
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <div className="mt-4 grid items-end gap-3 border-t border-line pt-4 sm:grid-cols-[1fr_1.5fr_auto]">
          <Field label="Type" htmlFor="ad-type">
            {meta && meta.documentTypes.length ? <Select id="ad-type" value={type} onChange={(e) => setType(e.target.value)}><option value="">Select type</option>{meta.documentTypes.map((t) => <option key={t} value={t}>{titleCase(t)}</option>)}</Select> : <Input id="ad-type" value={type} onChange={(e) => setType(e.target.value.toUpperCase())} />}
          </Field>
          <Field label="File" htmlFor="ad-file"><input id="ad-file" ref={fileRef} type="file" accept=".pdf,.png,.jpg,.jpeg" className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-brand-50 file:px-3 file:py-2.5 file:font-semibold file:text-brand" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
          <Button loading={busy} onClick={upload}><Upload className="h-4 w-4" /> Attach</Button>
        </div>
      )}
    </Card>
  );
}

function AuditTrail({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  const list = useAsync((s) => agreementsApi.activity(id, page, s), [id, page]);
  return (
    <Card className="p-5">
      <h2 className="mb-1 text-lg font-bold">Audit trail</h2>
      <p className="mb-3 text-xs text-muted">Every creation, edit, submission, approval, rejection and termination – who, when and why.</p>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {!list.data && !list.error && <Skeleton className="h-32" />}
      {list.data?.items.length === 0 && <p className="text-sm text-muted">Nothing recorded yet.</p>}
      <ul className="divide-y divide-line">
        {list.data?.items.map((a) => (
          <li key={a.id} className="py-3 text-sm">
            <p className="font-semibold">{titleCase(a.action)} <span className="font-normal text-muted">· {titleCase(a.entityType)}</span></p>
            <p className="text-xs text-muted">{a.actorName ?? 'System'}{a.actorRole ? ` (${titleCase(a.actorRole)})` : ''} · {fmtDateTime(a.createdAt)}</p>
            {a.reason && <p className="mt-0.5 text-slate-700">“{a.reason}”</p>}
          </li>
        ))}
      </ul>
      {list.data && <Pagination meta={list.data.meta} onPage={setPage} />}
    </Card>
  );
}

type Action = 'approve' | 'reject' | 'terminate' | null;

export default function AgreementDetailPage() {
  const { id = '' } = useParams();
  const me = useAppSelector((s) => s.auth.user);
  const canCreate = useCan('agreements.create');
  const canApprove = useCan('agreements.approve');
  const canAccept = useCan('agreements.accept');
  const canTerminate = useCan('agreements.terminate');
  const detail = useAsync((s) => agreementsApi.get(id, s), [id]);
  const meta = useAsync((s) => agreementsApi.meta(s), []);
  const { run, busy } = useSubmit();
  const [tab, setTab] = useState<'versions' | 'documents' | 'audit'>('versions');
  const [action, setAction] = useState<Action>(null);
  const [form, setForm] = useState<'edit' | 'version' | null>(null);
  const a = detail.data;
  useCrumb(a?.name);

  if (detail.error) return <ErrorState message={detail.error} onRetry={detail.reload} />;
  if (!a) return <Skeleton className="h-96 rounded-card" />;

  const latest = a.versions[0];
  const editable = ['DRAFT', 'REJECTED'].includes(latest.status) && canCreate;
  const pending = latest.status === 'PENDING_APPROVAL';
  const mineToApprove = !!me && (latest.createdByUserId === me.id || latest.submittedByUserId === me.id);
  const refresh = () => detail.reload();

  const submitVersion = () => run(async () => { await agreementsApi.submit(a.id, latest.version); refresh(); }, { success: 'Submitted for approval.' });
  const acceptVersion = () => run(async () => { await agreementsApi.accept(a.id, latest.version); refresh(); }, { success: 'Terms accepted.' });

  return (
    <>
      <PageHeader
        title={a.name}
        description={a.description ?? undefined}
        actions={
          <>
            {editable && <Button variant="outline" onClick={() => setForm('edit')}><Pencil className="h-4 w-4" /> Edit v{latest.version}</Button>}
            {editable && <Button loading={busy} onClick={submitVersion}><Send className="h-4 w-4" /> Submit for approval</Button>}
            {pending && canAccept && !latest.acceptedAt && <Button loading={busy} variant="outline" onClick={acceptVersion}>Accept terms</Button>}
            {pending && canApprove && (
              <>
                <Button onClick={() => setAction('approve')}><ThumbsUp className="h-4 w-4" /> Approve</Button>
                <Button variant="outline" onClick={() => setAction('reject')}><ThumbsDown className="h-4 w-4" /> Reject</Button>
              </>
            )}
            {['ACTIVE', 'EXPIRED'].includes(a.status) && canCreate && <Button variant="outline" onClick={() => setForm('version')}><FilePlus2 className="h-4 w-4" /> New version</Button>}
            {a.status === 'ACTIVE' && canTerminate && <Button variant="ghost" onClick={() => setAction('terminate')}><ShieldX className="h-4 w-4 text-danger" /> Terminate</Button>}
          </>
        }
      />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <StatusBadge status={a.status} />
        {a.agreementType && <Badge tone="neutral">{titleCase(a.agreementType)}</Badge>}
        <Badge tone="brand">Scope: {titleCase(a.scope.type)}</Badge>
        <Link to={`/owners/${a.ownerId}`} className="text-sm font-semibold text-brand hover:underline">{a.ownerName}</Link>
      </div>

      {pending && mineToApprove && <Alert tone="info" className="mb-4">You created or submitted this version. A different Super Admin must approve it – the server rejects self-approval.</Alert>}
      {a.status === 'TERMINATED' && <Alert tone="danger" className="mb-4"><b>Terminated {a.terminatedAt ? fmtDate(a.terminatedAt) : ''}:</b> {a.terminationReason}</Alert>}
      {latest.status === 'REJECTED' && <Alert tone="danger" className="mb-4"><b>Version {latest.version} rejected:</b> {latest.rejectionReason}. Edit it and submit again.</Alert>}
      {a.status === 'ACTIVE' && <Alert tone="info" className="mb-4">Approved terms are never edited. To change them, create a <b>new version</b>; it goes through approval and takes over from its start date.</Alert>}

      <Tabs label="Agreement sections" value={tab} onChange={setTab} items={[{ id: 'versions', label: 'Versions', count: a.versions.length }, { id: 'documents', label: 'Documents', count: a.documents.length }, { id: 'audit', label: 'Audit trail' }]} />
      {tab === 'versions' && <div className="space-y-4">{a.versions.map((v, i) => <VersionCard key={v.id} v={v} agreement={a} current={i === 0} />)}</div>}
      {tab === 'documents' && <Documents agreement={a} meta={meta.data} onChanged={refresh} />}
      {tab === 'audit' && <AuditTrail id={a.id} />}

      {form && meta.data && (
        <Dialog open onClose={() => !busy && setForm(null)} title={form === 'edit' ? `Edit version ${latest.version}` : 'New version'} description={form === 'edit' ? 'Only drafts and rejected versions can be edited.' : 'Creates a new draft version. The current version stays in force until the new one is approved and starts.'} className="max-w-5xl">
          <AgreementTermsForm
            meta={meta.data}
            defaultValues={termsFromVersion(latest)}
            submitLabel={form === 'edit' ? 'Save changes' : 'Create version'}
            busy={busy}
            showReasonHint="Recorded in the audit trail with your name."
            onCancel={() => setForm(null)}
            onSubmit={async (v) => {
              const body = toTermsInput(v);
              const r = await run(() => (form === 'edit' ? agreementsApi.updateVersion(a.id, latest.version, body) : agreementsApi.newVersion(a.id, body)), { success: form === 'edit' ? 'Version updated.' : 'New draft version created.' });
              if (r.ok) { setForm(null); refresh(); }
            }}
          />
        </Dialog>
      )}

      {action === 'approve' && <ReasonDialog open title={`Approve version ${latest.version}?`} message="Once approved the terms are final. The previous version is closed on this version's start date. You cannot approve a version you created or submitted." label="Note" required={false} confirmLabel="Approve" success="Agreement version approved." onConfirm={async (note) => { await agreementsApi.approve(a.id, latest.version, note || undefined); refresh(); }} onClose={() => setAction(null)} />}
      {action === 'reject' && <ReasonDialog open title={`Reject version ${latest.version}?`} label="Reason for rejection" danger confirmLabel="Reject" success="Version rejected." onConfirm={async (r) => { await agreementsApi.reject(a.id, latest.version, r); refresh(); }} onClose={() => setAction(null)} />}
      {action === 'terminate' && <ReasonDialog open title="Terminate this agreement?" message="Termination takes effect now. Without another approved agreement, new bookings of this owner cannot be priced or posted to the ledger. History is kept." label="Reason for termination" danger confirmLabel="Terminate" success="Agreement terminated." onConfirm={async (r) => { await agreementsApi.terminate(a.id, r); refresh(); }} onClose={() => setAction(null)} />}
    </>
  );
}
