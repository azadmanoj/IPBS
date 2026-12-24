import { Ban, CheckCircle2, ClipboardCheck, Pencil, Power, RotateCcw, Send, ShieldAlert, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { PageHeader } from '@/components/admin-ui';
import { ReasonDialog } from '@/components/reason-dialog';
import { StatusBadge } from '@/components/status-badge';
import { Tabs } from '@/components/tabs';
import { Button } from '@/components/ui/button';
import { Alert, Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { useCrumb } from '@/hooks/use-breadcrumb';
import { useCan, useCanAny } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { ownersApi, type OwnerDetail } from '@/lib/clients/owners';
import { useAppSelector } from '@/store';
import { EditOwnerDialog } from './edit-owner-dialog';
import { OwnerAgreementsTab, OwnerBusesTab, OwnerFinanceTab } from './tab-business';
import { OwnerDocumentsTab } from './tab-documents';
import { OwnerHistoryTab } from './tab-history';
import { OwnerPeopleBankTab } from './tab-people-bank';
import { OwnerProfileTab } from './tab-profile';

type TabId = 'profile' | 'contacts' | 'documents' | 'buses' | 'agreements' | 'finance' | 'history';
type Action = 'approve' | 'reject' | 'suspend' | 'deactivate' | 'reactivate';

export default function OwnerDetailPage() {
  const { id = '' } = useParams();
  const me = useAppSelector((s) => s.auth.user);
  const canEdit = useCanAny('owners.edit', 'owners.self.edit');
  const canApprove = useCan('owners.approve');
  const canSuspend = useCan('owners.suspend');
  const canAgreements = useCan('agreements.view');
  const canFinance = useCan('finance.view');
  const owner = useAsync((s) => ownersApi.get(id, s), [id]);
  const [tab, setTab] = useState<TabId>('profile');
  const [editing, setEditing] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const { run, busy } = useSubmit();
  const o: OwnerDetail | null = owner.data;
  useCrumb(o?.displayName);

  if (owner.error) return <ErrorState message={owner.error} onRetry={owner.reload} />;
  if (!o) return <Skeleton className="h-96 rounded-card" />;

  const selfSubmitted = !!me && o.submittedByUserId === me.id;
  const editable = o.status !== 'INACTIVE' && o.status !== 'SUSPENDED' && !o.isPlatformOwned;

  const submitForApproval = () => run(async () => { await ownersApi.submit(id); owner.reload(); }, { success: 'Submitted for approval.' });

  const ACTIONS: Record<Action, { title: string; label: string; message?: string; danger?: boolean; required: boolean; fn: (reason: string) => Promise<unknown>; done: string }> = {
    approve: { title: 'Approve this owner?', label: 'Note', message: 'The owner becomes ACTIVE and can operate buses and sell tickets. The person who submitted the owner cannot approve it.', required: false, fn: (r) => ownersApi.approve(id, r || undefined), done: 'Owner approved.' },
    reject: { title: 'Reject this owner?', label: 'Reason for rejection', danger: true, required: true, fn: (r) => ownersApi.reject(id, r), done: 'Owner rejected.' },
    suspend: { title: 'Suspend this owner?', label: 'Reason for suspension', message: 'Staff of this owner are signed out and ticket sales stop immediately.', danger: true, required: true, fn: (r) => ownersApi.suspend(id, r), done: 'Owner suspended.' },
    deactivate: { title: 'Deactivate this owner?', label: 'Reason', danger: true, required: true, fn: (r) => ownersApi.deactivate(id, r), done: 'Owner deactivated.' },
    reactivate: { title: 'Reactivate this owner?', label: 'Reason', required: true, fn: (r) => ownersApi.reactivate(id, r), done: 'Owner reactivated.' },
  };
  const current = action ? ACTIONS[action] : null;

  const tabs: Array<{ id: TabId; label: string }> = [
    { id: 'profile', label: 'Profile' },
    { id: 'contacts', label: 'Contacts & bank' },
    { id: 'documents', label: 'KYC documents' },
    { id: 'buses', label: 'Buses' },
    ...(canAgreements ? [{ id: 'agreements' as const, label: 'Agreements' }] : []),
    ...(canFinance ? [{ id: 'finance' as const, label: 'Financial summary' }] : []),
    { id: 'history', label: 'History & audit' },
  ];

  return (
    <>
      <PageHeader
        title={o.displayName}
        description={`${o.legalName} · ${o.code}`}
        actions={
          <>
            {editable && canEdit && <Button variant="outline" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> Edit profile</Button>}
            {(o.status === 'DRAFT' || o.status === 'REJECTED') && canEdit && <Button loading={busy} onClick={submitForApproval}><Send className="h-4 w-4" /> Submit for approval</Button>}
            {o.status === 'PENDING_APPROVAL' && canApprove && (
              <>
                <Button onClick={() => setAction('approve')}><CheckCircle2 className="h-4 w-4" /> Approve</Button>
                <Button variant="outline" onClick={() => setAction('reject')}><XCircle className="h-4 w-4" /> Reject</Button>
              </>
            )}
            {o.status === 'ACTIVE' && canSuspend && !o.isPlatformOwned && (
              <>
                <Button variant="outline" onClick={() => setAction('suspend')}><Ban className="h-4 w-4" /> Suspend</Button>
                <Button variant="ghost" onClick={() => setAction('deactivate')}><Power className="h-4 w-4" /> Deactivate</Button>
              </>
            )}
            {(o.status === 'SUSPENDED' || o.status === 'INACTIVE') && canSuspend && <Button onClick={() => setAction('reactivate')}><RotateCcw className="h-4 w-4" /> Reactivate</Button>}
          </>
        }
      />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <StatusBadge status={o.status} />
        <Badge tone="neutral">{o.type === 'BUSINESS' ? 'Business' : 'Individual'}</Badge>
        <span className="text-sm text-muted">KYC:</span><StatusBadge status={o.verificationStatus} />
        {o.isPlatformOwned && <Badge tone="brand">Platform-owned fleet</Badge>}
        {o.pendingChangeRequests > 0 && <Link to="/owners?tab=changes" className="inline-flex"><Badge tone="warning"><ClipboardCheck className="h-3 w-3" /> {o.pendingChangeRequests} change request{o.pendingChangeRequests > 1 ? 's' : ''} pending</Badge></Link>}
      </div>

      {o.status === 'PENDING_APPROVAL' && selfSubmitted && <Alert tone="info" className="mb-4">You submitted this owner. An independent Super Admin must approve it – the server rejects self-approval.</Alert>}
      {o.status === 'REJECTED' && <Alert tone="danger" className="mb-4"><b>Rejected{o.rejectedAt ? '' : ''}:</b> {o.rejectionReason ?? 'No reason recorded.'} Edit the profile and submit again.</Alert>}
      {o.status === 'SUSPENDED' && <Alert tone="danger" className="mb-4"><ShieldAlert className="mr-1 inline h-4 w-4" /><b>Suspended:</b> {o.suspensionReason ?? 'No reason recorded.'}</Alert>}

      <Tabs label="Owner sections" value={tab} onChange={setTab} items={tabs} />
      {tab === 'profile' && <OwnerProfileTab owner={o} />}
      {tab === 'contacts' && <OwnerPeopleBankTab owner={o} onChanged={owner.reload} />}
      {tab === 'documents' && <OwnerDocumentsTab owner={o} onChanged={owner.reload} />}
      {tab === 'buses' && <OwnerBusesTab ownerId={id} />}
      {tab === 'agreements' && canAgreements && <OwnerAgreementsTab ownerId={id} />}
      {tab === 'finance' && canFinance && <OwnerFinanceTab owner={o} />}
      {tab === 'history' && <OwnerHistoryTab ownerId={id} />}

      {editing && <EditOwnerDialog owner={o} onClose={() => setEditing(false)} onSaved={owner.reload} />}
      {action && current && (
        <ReasonDialog
          open
          title={current.title}
          message={current.message}
          label={current.label}
          required={current.required}
          danger={current.danger}
          confirmLabel={current.title.replace(' this owner?', '')}
          success={current.done}
          onConfirm={async (reason) => { await current.fn(reason); owner.reload(); }}
          onClose={() => setAction(null)}
        />
      )}
    </>
  );
}
