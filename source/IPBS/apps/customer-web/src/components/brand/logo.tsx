import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={cn('h-10 w-10', className)} aria-hidden>
      <rect width="64" height="64" rx="15" fill="#123B63" />
      <path d="M14 40V24a6 6 0 0 1 6-6h24a6 6 0 0 1 6 6v16a4 4 0 0 1-4 4H18a4 4 0 0 1-4-4Z" fill="#fff" />
      <rect x="19" y="23" width="26" height="9" rx="2" fill="#123B63" />
      <circle cx="22" cy="38" r="2.5" fill="#F59E0B" />
      <circle cx="42" cy="38" r="2.5" fill="#F59E0B" />
      <rect x="20" y="46" width="6" height="5" rx="1.5" fill="#F59E0B" />
      <rect x="38" y="46" width="6" height="5" rx="1.5" fill="#F59E0B" />
    </svg>
  );
}

export function Logo({ light, className }: { light?: boolean; className?: string }) {
  return (
    <Link to="/" aria-label="IPBS – Indore Pune Bus Service, home" className={cn('flex items-center gap-3', className)}>
      <LogoMark />
      <span className="leading-tight">
        <span className={cn('block font-display text-2xl font-extrabold tracking-tight', light ? 'text-white' : 'text-brand')}>IPBS</span>
        <span className={cn('hidden text-[11px] font-medium uppercase tracking-wider sm:block', light ? 'text-white/70' : 'text-muted')}>
          Indore Pune Bus Service
        </span>
      </span>
    </Link>
  );
}
