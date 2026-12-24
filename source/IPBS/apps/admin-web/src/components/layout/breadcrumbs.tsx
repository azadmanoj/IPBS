import { ChevronRight } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { useBreadcrumbLabel } from '@/hooks/use-breadcrumb';
import { buildCrumbs } from '@/lib/nav-utils';

export function Breadcrumbs() {
  const { pathname } = useLocation();
  const detail = useBreadcrumbLabel();
  const crumbs = buildCrumbs(pathname, detail);
  if (crumbs.length <= 1) return <p className="truncate text-sm font-semibold text-brand">Dashboard</p>;
  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1 text-sm">
        {crumbs.map((c, i) => (
          <li key={`${c.label}-${i}`} className="flex min-w-0 items-center gap-1">
            {i > 0 && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />}
            {c.to ? <Link to={c.to} className="truncate text-muted hover:text-brand hover:underline">{c.label}</Link> : <span aria-current="page" className="truncate font-semibold text-brand">{c.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}
