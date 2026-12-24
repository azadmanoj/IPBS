import { NAV, SEGMENT_LABELS, type NavItem } from '@/nav';

/** Sidebar items the user may see: a screen exists for them and they hold at least one of the item's permissions. */
export function visibleNav(permissions: string[], implemented: string[], ownerScoped = false): NavItem[] {
  const paths = new Set(implemented.map((p) => `/${p}`.replace(/\/$/, '') || '/'));
  return NAV.filter((n) => paths.has(n.to) && (!n.anyOf.length || n.anyOf.some((p) => permissions.includes(p))))
    .map((n) => (ownerScoped && n.ownerLabel ? { ...n, label: n.ownerLabel } : n));
}

export interface Crumb {
  label: string;
  to?: string;
}

const isId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s) || /^\d+$/.test(s);
const pretty = (s: string) => SEGMENT_LABELS[s] ?? s.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Breadcrumb trail for a pathname. `detailLabel` replaces an id segment with the record's name when a page provides one. */
export function buildCrumbs(pathname: string, detailLabel: string | null): Crumb[] {
  const segments = pathname.split('/').filter(Boolean);
  const crumbs: Crumb[] = [{ label: 'Home', to: '/' }];
  let path = '';
  segments.forEach((seg, i) => {
    path += `/${seg}`;
    const last = i === segments.length - 1;
    const nav = i === 0 ? NAV.find((n) => n.to === path) : undefined;
    const label = isId(seg) ? detailLabel ?? 'Details' : nav?.label ?? pretty(seg);
    crumbs.push({ label, to: last ? undefined : path });
  });
  return crumbs;
}
