import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import type { PageMeta } from '@/lib/api';
import type { BookingStatus, PaymentStatus } from '@/types/api';
import { cn } from '@/lib/utils';

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-extrabold sm:text-3xl">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Pagination({ meta, onPage }: { meta: PageMeta; onPage: (p: number) => void }) {
  if (meta.totalPages <= 1 && meta.total <= meta.pageSize) {
    return <p className="px-1 pt-3 text-sm text-muted">{meta.total} result{meta.total === 1 ? '' : 's'}</p>;
  }
  const from = (meta.page - 1) * meta.pageSize + 1;
  const to = Math.min(meta.total, meta.page * meta.pageSize);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
      <p className="text-sm text-muted">Showing {from}–{to} of {meta.total}</p>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={meta.page <= 1} onClick={() => onPage(meta.page - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /> Prev</Button>
        <span className="text-sm font-semibold">Page {meta.page} / {meta.totalPages}</span>
        <Button size="sm" variant="outline" disabled={meta.page >= meta.totalPages} onClick={() => onPage(meta.page + 1)} aria-label="Next page">Next <ChevronRight className="h-4 w-4" /></Button>
      </div>
    </div>
  );
}

export function StatCard({ label, value, hint, icon, tone = 'brand' }: { label: string; value: ReactNode; hint?: ReactNode; icon: ReactNode; tone?: 'brand' | 'accent' | 'success' | 'danger' }) {
  const tones = { brand: 'bg-brand-50 text-brand', accent: 'bg-amber-100 text-amber-700', success: 'bg-green-100 text-green-700', danger: 'bg-red-100 text-red-700' };
  return (
    <div className="rounded-card border border-line/70 bg-white p-5 shadow-card">
      <div className="flex items-start justify-between">
        <p className="text-sm font-semibold text-muted">{label}</p>
        <span className={cn('grid h-10 w-10 place-items-center rounded-xl', tones[tone])}>{icon}</span>
      </div>
      <p className="mt-3 text-3xl font-extrabold text-brand">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
}

export const th = 'px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-muted';
export const td = 'px-4 py-3 align-middle';

export function Table({ children, minWidth = 720 }: { children: ReactNode; minWidth?: number }) {
  return (
    <div className="overflow-x-auto rounded-card border border-line/70 bg-white shadow-card">
      <table className="w-full text-sm" style={{ minWidth }}>{children}</table>
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn('relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50', checked ? 'bg-success' : 'bg-slate-300')}
    >
      <span className={cn('absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform', checked && 'translate-x-5')} />
    </button>
  );
}

export function ConfirmDialog({
  open, title, message, confirmLabel = 'Confirm', danger, busy, onConfirm, onClose,
}: { open: boolean; title: string; message: ReactNode; confirmLabel?: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={() => !busy && onClose()} title={title}>
      <div className="text-sm text-slate-700">{message}</div>
      <div className="mt-6 flex justify-end gap-3">
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </Dialog>
  );
}

const bookingTone: Record<BookingStatus, 'success' | 'warning' | 'danger' | 'neutral' | 'brand'> = {
  CONFIRMED: 'success', COMPLETED: 'brand', PENDING: 'warning', CANCELLATION_REQUESTED: 'warning', CANCELLED: 'danger', EXPIRED: 'neutral', FAILED: 'danger',
};
export function BookingStatusBadge({ status }: { status: BookingStatus }) {
  return <Badge tone={bookingTone[status]}>{status === 'CANCELLATION_REQUESTED' ? 'Cancel requested' : status.charAt(0) + status.slice(1).toLowerCase()}</Badge>;
}

const payTone: Record<string, 'success' | 'warning' | 'danger' | 'neutral' | 'brand'> = { SUCCESS: 'success', FAILED: 'danger', CREATED: 'warning', REFUNDED: 'brand', NONE: 'neutral' };
export function PaymentBadge({ status }: { status: PaymentStatus | string }) {
  return <Badge tone={payTone[status] ?? 'neutral'}>{status === 'NONE' ? 'No payment' : status.charAt(0) + status.slice(1).toLowerCase()}</Badge>;
}

/** Dependency-free vertical bar chart. */
export function BarChart({ data, height = 180, format }: { data: Array<{ label: string; value: number; sub?: string }>; height?: number; format: (n: number) => string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="flex items-end gap-2" style={{ height }} role="img" aria-label="Bar chart">
      {data.map((d) => (
        <div key={d.label} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
          <span className="text-[10px] font-semibold text-muted opacity-0 transition group-hover:opacity-100">{format(d.value)}</span>
          <div className="w-full rounded-t-md bg-gradient-to-t from-brand to-brand-600 transition-all group-hover:from-accent group-hover:to-accent" style={{ height: `${Math.max(2, (d.value / max) * (height - 44))}px` }} title={`${d.label}: ${format(d.value)}${d.sub ? ` · ${d.sub}` : ''}`} />
          <span className="truncate text-[10px] text-muted">{d.label}</span>
        </div>
      ))}
    </div>
  );
}

export function ProgressBar({ value, className }: { value: number; className?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className={cn('h-2 overflow-hidden rounded-full bg-slate-200', className)} role="progressbar" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn('h-full rounded-full transition-all', v > 85 ? 'bg-danger' : v > 60 ? 'bg-accent' : 'bg-success')} style={{ width: `${v}%` }} />
    </div>
  );
}
