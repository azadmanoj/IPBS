import { Timer } from 'lucide-react';
import { formatINR } from '@/lib/format';
import type { FareBreakdown as Fare } from '@/lib/types';
import { cn } from '@/lib/utils';
import { useCountdown } from '@/hooks/use-async';

export function FareBreakdown({ fare, className }: { fare: Fare; className?: string }) {
  const Row = ({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: 'green' }) => (
    <div className={cn('flex items-center justify-between text-sm', strong && 'text-base font-extrabold text-brand', tone === 'green' && 'text-success')}>
      <span className={cn(!strong && 'text-muted')}>{label}</span>
      <span className={cn(!strong && 'font-semibold')}>{value}</span>
    </div>
  );
  return (
    <div className={cn('space-y-2.5', className)}>
      <Row label="Base fare" value={formatINR(fare.baseFare, { decimals: true })} />
      {fare.discount > 0 && <Row label={`Discount${fare.couponCode ? ` (${fare.couponCode})` : ''}`} value={`− ${formatINR(fare.discount, { decimals: true })}`} tone="green" />}
      {fare.taxBreakdown?.length
        ? fare.taxBreakdown.map((t) => <Row key={t.code} label={`${t.name} (${t.percent}%)`} value={formatINR(t.amount, { decimals: true })} />)
        : <Row label="Taxes" value={formatINR(fare.taxes, { decimals: true })} />}
      <Row label="Convenience fee" value={formatINR(fare.convenienceFee, { decimals: true })} />
      <div className="border-t border-dashed border-line pt-3">
        <Row label="Total payable" value={formatINR(fare.totalAmount, { decimals: true })} strong />
      </div>
    </div>
  );
}

/** Live countdown for the seat hold; calls out urgency in the last minute. */
export function HoldTimer({ expiresAt, label = 'Seats held for' }: { expiresAt: string | null; label?: string }) {
  const { label: time, expired, secondsLeft } = useCountdown(expiresAt);
  return (
    <div
      role="timer"
      className={cn(
        'inline-flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-semibold',
        expired ? 'bg-red-100 text-red-800' : secondsLeft < 60 ? 'bg-amber-100 text-amber-900 animate-pulse' : 'bg-brand-50 text-brand',
      )}
    >
      <Timer className="h-4 w-4" />
      {expired ? 'Hold expired' : `${label} ${time}`}
    </div>
  );
}
