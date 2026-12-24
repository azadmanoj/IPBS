import { useState } from 'react';
import { Pagination } from '@/components/admin-ui';
import { StatusBadge } from '@/components/status-badge';
import { Card, ErrorState, Skeleton } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { ownersApi } from '@/lib/clients/owners';
import { fmtDateTime, titleCase } from '@/lib/format';

export function OwnerHistoryTab({ ownerId }: { ownerId: string }) {
  const [page, setPage] = useState(1);
  const history = useAsync((s) => ownersApi.history(ownerId, s), [ownerId]);
  const activity = useAsync((s) => ownersApi.activity(ownerId, page, s), [ownerId, page]);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_1.3fr]">
      <Card className="p-5">
        <h2 className="mb-4 text-lg font-bold">Approval &amp; status history</h2>
        {history.error && <ErrorState message={history.error} onRetry={history.reload} />}
        {!history.data && !history.error && <Skeleton className="h-32" />}
        {history.data?.length === 0 && <p className="text-sm text-muted">No status changes recorded.</p>}
        <ol className="relative space-y-4 border-l-2 border-line pl-5">
          {history.data?.map((h) => (
            <li key={h.id} className="relative">
              <span className="absolute -left-[1.6rem] top-1.5 h-3 w-3 rounded-full bg-brand ring-4 ring-white" />
              <p className="flex flex-wrap items-center gap-2 text-sm font-bold">{titleCase(h.action)} {h.from && <><StatusBadge status={h.from} /> →</>} <StatusBadge status={h.to} /></p>
              <p className="text-xs text-muted">{h.actorName ?? 'System'} · {fmtDateTime(h.createdAt)}</p>
              {h.reason && <p className="mt-0.5 text-sm text-slate-700">“{h.reason}”</p>}
            </li>
          ))}
        </ol>
      </Card>

      <Card className="p-5">
        <h2 className="mb-4 text-lg font-bold">Audit trail</h2>
        <p className="mb-3 text-xs text-muted">Who changed what, when and why. Sensitive values are masked and the log cannot be edited.</p>
        {activity.error && <ErrorState message={activity.error} onRetry={activity.reload} />}
        {!activity.data && !activity.error && <Skeleton className="h-40" />}
        {activity.data?.items.length === 0 && <p className="text-sm text-muted">Nothing recorded yet.</p>}
        <ul className="divide-y divide-line">
          {activity.data?.items.map((a) => (
            <li key={a.id} className="py-3 text-sm">
              <p className="font-semibold">{titleCase(a.action)} <span className="font-normal text-muted">· {a.entityType}</span></p>
              <p className="text-xs text-muted">{a.actorName ?? 'System'}{a.actorRole ? ` (${titleCase(a.actorRole)})` : ''} · {fmtDateTime(a.createdAt)}</p>
              {a.reason && <p className="mt-0.5 text-slate-700">“{a.reason}”</p>}
            </li>
          ))}
        </ul>
        {activity.data && <Pagination meta={activity.data.meta} onPage={setPage} />}
      </Card>
    </div>
  );
}
