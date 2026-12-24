import { Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { Navigate, NavLink, Outlet, useLocation } from 'react-router-dom';
import { LogoMark } from '@/components/logo';
import { Breadcrumbs } from '@/components/layout/breadcrumbs';
import { ProfileMenu } from '@/components/layout/profile-menu';
import { BreadcrumbProvider } from '@/hooks/use-breadcrumb';
import { visibleNav } from '@/lib/nav-utils';
import { PAGE_ROUTES } from '@/page-routes';
import { cn } from '@/lib/utils';
import { useAppDispatch, useAppSelector } from '@/store';
import { setSidebarOpen, toggleSidebarCollapsed } from '@/store/ui-slice';

/** Any signed-in user with at least one permission is staff; customers (no permissions) are rejected. */
export function RequireStaff() {
  const user = useAppSelector((s) => s.auth.user);
  const location = useLocation();
  if (!user || !(user.permissions?.length)) return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  return <Outlet />;
}

export function RequirePermission({ anyOf, children }: { anyOf: string[]; children: React.ReactNode }) {
  const perms = useAppSelector((s) => s.auth.user?.permissions) ?? [];
  if (anyOf.length && !anyOf.some((p) => perms.includes(p))) {
    return (
      <div className="mx-auto max-w-lg py-20 text-center">
        <h1 className="text-2xl font-extrabold">Access restricted</h1>
        <p className="mt-2 text-muted">Your role does not include permission for this screen. Ask a Super Admin if you need access.</p>
      </div>
    );
  }
  return <>{children}</>;
}

export function AdminLayout() {
  const open = useAppSelector((s) => s.ui.sidebarOpen);
  const collapsed = useAppSelector((s) => s.ui.sidebarCollapsed);
  const user = useAppSelector((s) => s.auth.user);
  const dispatch = useAppDispatch();
  const location = useLocation();

  useEffect(() => {
    dispatch(setSidebarOpen(false));
    window.scrollTo({ top: 0 });
  }, [location.pathname, dispatch]);

  const groups = useMemo(() => {
    const visible = visibleNav(user?.permissions ?? [], PAGE_ROUTES.map((r) => r.path), !!user?.ownerId);
    const map = new Map<string, typeof visible>();
    for (const n of visible) map.set(n.group, [...(map.get(n.group) ?? []), n]);
    return [...map.entries()];
  }, [user?.permissions, user?.ownerId]);

  /** `compact` = the desktop icons-only sidebar; the mobile drawer is always full width. */
  const sidebar = (compact: boolean) => (
    <div className="flex h-full flex-col overflow-y-auto bg-brand-700 text-white">
      <div className={cn('flex items-center gap-3 py-5', compact ? 'justify-center px-2' : 'px-5')}>
        <LogoMark className="h-10 w-10 shrink-0" />
        {!compact && (
          <div className="leading-tight">
            <p className="font-display text-xl font-extrabold">IPBS</p>
            <p className="text-[11px] font-medium uppercase tracking-wider text-white/60">{user?.ownerName ?? 'Admin console'}</p>
          </div>
        )}
      </div>
      <nav className="flex-1 space-y-4 px-2 py-2" aria-label="Admin">
        {groups.map(([group, items]) => (
          <div key={group}>
            {!compact && <p className="mb-1 px-3 text-[10px] font-bold uppercase tracking-widest text-white/40">{group}</p>}
            <div className="space-y-0.5">
              {items.map(({ to, label, icon: Icon, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  title={compact ? label : undefined}
                  aria-label={label}
                  className={({ isActive }) =>
                    cn('flex items-center rounded-xl py-2 text-sm font-semibold transition', compact ? 'justify-center px-0' : 'gap-3 px-3.5', isActive ? 'bg-white/15 text-white shadow-inner' : 'text-white/70 hover:bg-white/10 hover:text-white')
                  }
                >
                  <Icon className="h-[18px] w-[18px] shrink-0" /> {!compact && label}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>
      {!compact && (
        <div className="border-t border-white/10 p-4">
          <p className="text-xs font-semibold text-accent">Indore to Pune, Comfortably Connected.</p>
          <p className="mt-1 text-[11px] text-white/50">Local development build</p>
        </div>
      )}
    </div>
  );

  return (
    <BreadcrumbProvider>
      <div className={cn('min-h-screen bg-surface transition-[padding] duration-200', collapsed ? 'lg:pl-[4.5rem]' : 'lg:pl-64')}>
        <aside className={cn('fixed inset-y-0 left-0 z-40 hidden transition-[width] duration-200 lg:block', collapsed ? 'w-[4.5rem]' : 'w-64')}>{sidebar(collapsed)}</aside>
        {open && (
          <div className="fixed inset-0 z-50 lg:hidden">
            <div className="absolute inset-0 bg-slate-900/50" onClick={() => dispatch(setSidebarOpen(false))} />
            <aside className="relative h-full w-64 animate-in slide-in-from-left">{sidebar(false)}</aside>
          </div>
        )}

        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-line bg-white/90 px-4 backdrop-blur sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <button className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-brand hover:bg-brand-50 lg:hidden" aria-label={open ? 'Close menu' : 'Open menu'} onClick={() => dispatch(setSidebarOpen(!open))}>
              {open ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
            </button>
            <button className="hidden h-10 w-10 shrink-0 place-items-center rounded-lg text-brand hover:bg-brand-50 lg:grid" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-pressed={collapsed} onClick={() => dispatch(toggleSidebarCollapsed())}>
              {collapsed ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
            </button>
            <Breadcrumbs />
          </div>
          <ProfileMenu />
        </header>

        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
          <Outlet />
        </main>
      </div>
    </BreadcrumbProvider>
  );
}
