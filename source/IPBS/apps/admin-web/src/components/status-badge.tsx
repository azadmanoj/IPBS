import { Badge } from '@/components/ui/misc';
import { titleCase } from '@/lib/format';

type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger';

const TONES: Record<string, Tone> = {
  ACTIVE: 'success', APPROVED: 'success', VERIFIED: 'success', POSTED: 'success', PAID: 'success', SUCCESS: 'success', PROCESSED: 'success',
  PENDING_APPROVAL: 'warning', PENDING: 'warning', SUBMITTED: 'warning', IN_PROGRESS: 'warning', SCHEDULED: 'brand', LEGACY: 'warning', DRAFT: 'neutral',
  REJECTED: 'danger', FAILED: 'danger', SUSPENDED: 'danger', TERMINATED: 'danger', CANCELLED: 'danger', EXPIRED: 'neutral', INACTIVE: 'neutral', NOT_APPLICABLE: 'neutral',
  CRITICAL: 'danger', HIGH: 'warning', MEDIUM: 'brand', COMPLETED: 'success',
};

/** One place that decides how every lifecycle status is coloured and worded. */
export function StatusBadge({ status, className }: { status: string; className?: string }) {
  return <Badge tone={TONES[status] ?? 'neutral'} className={className}>{titleCase(status)}</Badge>;
}
