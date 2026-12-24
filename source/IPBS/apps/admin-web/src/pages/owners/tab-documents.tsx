import { Download, FileCheck2, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/admin-ui';
import { ReasonDialog } from '@/components/reason-dialog';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { Alert, Card } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { useCan, useCanAny } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { api } from '@/lib/api';
import { ownersApi, type OwnerDetail, type OwnerDocument } from '@/lib/clients/owners';
import { fmtDate, titleCase } from '@/lib/format';

const kb = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function OwnerDocumentsTab({ owner, onChanged }: { owner: OwnerDetail; onChanged: () => void }) {
  const canDownload = useCanAny('owners.documents.view', 'owners.self.edit');
  const canVerify = useCan('owners.verify');
  const canEdit = useCanAny('owners.edit', 'owners.self.edit');
  const toast = useToast();
  const { run, busy } = useSubmit();
  const fileRef = useRef<HTMLInputElement>(null);
  const [type, setType] = useState('');
  const [expires, setExpires] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [rejecting, setRejecting] = useState<OwnerDocument | null>(null);
  const [removing, setRemoving] = useState<OwnerDocument | null>(null);

  // Document types are configuration (registration.document_types); fall back to free text if the user cannot read configuration.
  const types = useAsync(async (s) => {
    try {
      const r = await api.get<{ value: string[] }>('/admin/config/effective', { key: 'registration.document_types' }, s);
      return Array.isArray(r.value) ? r.value : [];
    } catch {
      return [] as string[];
    }
  }, []);
  const required = useAsync(async (s) => {
    try {
      const r = await api.get<{ value: string[] }>('/admin/config/effective', { key: 'registration.required_document_types' }, s);
      return Array.isArray(r.value) ? r.value : [];
    } catch {
      return [] as string[];
    }
  }, []);

  const missing = (required.data ?? []).filter((t) => !owner.documents.some((d) => d.type === t && d.status !== 'REJECTED'));
  const unverified = owner.documents.filter((d) => d.status === 'PENDING').length;

  const upload = async () => {
    if (!type || !file) { toast.error('Choose a document type and a file first.'); return; }
    const r = await run(() => ownersApi.uploadDocument(owner.id, type, file, expires || undefined), { success: 'Document uploaded.' });
    if (r.ok) { setFile(null); setExpires(''); if (fileRef.current) fileRef.current.value = ''; onChanged(); }
  };

  return (
    <div className="space-y-6">
      {missing.length > 0 && <Alert tone="warning"><b>Required documents not yet on file:</b> {missing.map((m) => titleCase(m)).join(', ')}.</Alert>}
      {unverified > 0 && canVerify && <Alert tone="info">{unverified} document{unverified > 1 ? 's' : ''} waiting for review.</Alert>}

      <Card className="p-5">
        <h2 className="mb-4 text-lg font-bold">Documents</h2>
        {owner.documents.length === 0 ? <p className="text-sm text-muted">No documents uploaded yet.</p> : (
          <ul className="divide-y divide-line">
            {owner.documents.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-semibold"><FileCheck2 className="h-4 w-4 text-brand" /> {titleCase(d.type)} <StatusBadge status={d.status} /></p>
                  <p className="truncate text-sm text-muted">{d.fileName} · {kb(d.sizeBytes)}{d.expiresOn ? ` · expires ${fmtDate(d.expiresOn)}` : ''}</p>
                  {d.rejectionReason && <p className="text-sm text-danger">Rejected: {d.rejectionReason}</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  {canDownload && <Button size="sm" variant="outline" onClick={() => run(() => ownersApi.downloadDocument(owner.id, d))}><Download className="h-4 w-4" /> Download</Button>}
                  {canVerify && d.status === 'PENDING' && (
                    <>
                      <Button size="sm" loading={busy} onClick={async () => { const r = await run(() => ownersApi.verifyDocument(owner.id, d.id), { success: 'Document verified.' }); if (r.ok) onChanged(); }}>Verify</Button>
                      <Button size="sm" variant="outline" onClick={() => setRejecting(d)}>Reject</Button>
                    </>
                  )}
                  {canEdit && <Button size="icon" variant="ghost" aria-label={`Delete ${d.fileName}`} onClick={() => setRemoving(d)}><Trash2 className="h-4 w-4 text-danger" /></Button>}
                </div>
              </li>
            ))}
          </ul>
        )}
        {!canDownload && owner.documents.length > 0 && <p className="mt-3 text-xs text-muted">Your role can see that documents exist but cannot download them.</p>}
      </Card>

      {canEdit && (
        <Card className="p-5">
          <h2 className="mb-4 text-lg font-bold">Upload a document</h2>
          <div className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.4fr_auto]">
            <Field label="Document type" htmlFor="doc-type">
              {types.data && types.data.length > 0 ? (
                <Select id="doc-type" value={type} onChange={(e) => setType(e.target.value)}><option value="">Select type</option>{types.data.map((t) => <option key={t} value={t}>{titleCase(t)}</option>)}</Select>
              ) : <Input id="doc-type" placeholder="e.g. IDENTITY_PROOF" value={type} onChange={(e) => setType(e.target.value.toUpperCase())} />}
            </Field>
            <Field label="Expiry date (optional)" htmlFor="doc-exp"><Input id="doc-exp" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></Field>
            <Field label="File" htmlFor="doc-file" hint="PDF or image. Size and types follow the platform upload policy."><input id="doc-file" ref={fileRef} type="file" accept=".pdf,.png,.jpg,.jpeg" className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-brand-50 file:px-3 file:py-2.5 file:font-semibold file:text-brand" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
            <Button loading={busy} onClick={upload}><Upload className="h-4 w-4" /> Upload</Button>
          </div>
        </Card>
      )}

      {rejecting && <ReasonDialog open title={`Reject ${titleCase(rejecting.type)}`} label="Reason" danger confirmLabel="Reject" success="Document rejected." onConfirm={async (r) => { await ownersApi.rejectDocument(owner.id, rejecting.id, r); onChanged(); }} onClose={() => setRejecting(null)} />}
      <ConfirmDialog open={!!removing} title="Delete document?" message={<>Delete <b>{removing?.fileName}</b>? This also removes the stored file.</>} confirmLabel="Delete" danger busy={busy} onClose={() => setRemoving(null)} onConfirm={async () => { if (!removing) return; const r = await run(() => ownersApi.deleteDocument(owner.id, removing.id), { success: 'Document deleted.' }); if (r.ok) { setRemoving(null); onChanged(); } }} />
    </div>
  );
}
