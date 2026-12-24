import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { DefList } from '@/components/def-list';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Alert, Card } from '@/components/ui/misc';
import { useCan } from '@/hooks/use-can';
import { useSubmit } from '@/hooks/use-submit';
import { ownersApi, type OwnerDetail } from '@/lib/clients/owners';
import { fmtDateTime, titleCase } from '@/lib/format';

export function OwnerProfileTab({ owner }: { owner: OwnerDetail }) {
  const canReveal = useCan('owners.kyc.view');
  const { run, busy } = useSubmit();
  const [tax, setTax] = useState<{ pan: string | null; gstin: string | null } | null>(null);

  const reveal = async () => {
    const r = await run(() => ownersApi.getWithTaxIds(owner.id), { success: 'Tax identifiers revealed (this access is audited).' });
    if (r.ok) setTax({ pan: r.data.pan, gstin: r.data.gstin });
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
      <Card className="p-5">
        <h2 className="mb-4 text-lg font-bold">Profile</h2>
        <DefList
          items={[
            ['Legal name', owner.legalName],
            ['Display name', owner.displayName],
            ['Owner type', titleCase(owner.type)],
            ['Registration number', owner.registrationNumber],
            ['Contact person', owner.contactPerson],
            ['Mobile', owner.phone],
            ['Email', owner.email],
            ['Address', [owner.addressLine, owner.city, owner.state, owner.postalCode].filter(Boolean).join(', ')],
            ['Operating locations', owner.operatingLocations.join(', ')],
            ['Country', owner.countryCode],
          ]}
        />
        <div className="mt-6 border-t border-line pt-4">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-bold">Tax identifiers</h3>
            {canReveal && (tax ? <Button size="sm" variant="ghost" onClick={() => setTax(null)}><EyeOff className="h-4 w-4" /> Hide</Button> : <Button size="sm" variant="outline" loading={busy} onClick={reveal}><Eye className="h-4 w-4" /> Reveal</Button>)}
          </div>
          <DefList items={[['PAN', tax ? tax.pan : owner.pan], ['GSTIN', tax ? tax.gstin : owner.gstin]]} />
          {!canReveal && <p className="mt-2 text-xs text-muted">Tax identifiers are masked. Revealing them needs the “view tax identifiers” permission and is audited.</p>}
        </div>
        {owner.internalNotes !== undefined && (
          <div className="mt-6 border-t border-line pt-4">
            <h3 className="mb-1 text-sm font-bold">Internal notes <span className="font-normal text-muted">(platform only)</span></h3>
            <p className="whitespace-pre-wrap text-sm">{owner.internalNotes || '—'}</p>
          </div>
        )}
      </Card>

      <div className="space-y-6">
        <Card className="p-5">
          <h2 className="mb-4 text-lg font-bold">Lifecycle</h2>
          <DefList
            cols={1}
            items={[
              ['Status', <StatusBadge key="s" status={owner.status} />],
              ['KYC verification', <StatusBadge key="v" status={owner.verificationStatus} />],
              ['Registered', fmtDateTime(owner.createdAt)],
              ['Submitted for approval', owner.submittedAt ? fmtDateTime(owner.submittedAt) : null],
              ['Approved', owner.approvedAt ? fmtDateTime(owner.approvedAt) : null],
              ['Rejected', owner.rejectedAt ? `${fmtDateTime(owner.rejectedAt)} – ${owner.rejectionReason ?? ''}` : null],
              ['Suspended', owner.suspendedAt ? `${fmtDateTime(owner.suspendedAt)} – ${owner.suspensionReason ?? ''}` : null],
              ['Last updated', fmtDateTime(owner.updatedAt)],
            ]}
          />
        </Card>
        {owner.isPlatformOwned && <Alert tone="info">This is the platform’s own fleet. Its profile, approval and status are managed by the system.</Alert>}
      </div>
    </div>
  );
}
