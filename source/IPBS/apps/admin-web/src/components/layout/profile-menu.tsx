import { ChevronDown, LogOut, Shield, UserRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/admin-ui';
import { api } from '@/lib/api';
import { getSession, setSession } from '@/lib/session';
import { useAppSelector } from '@/store';
import { useNavigate } from 'react-router-dom';

export function ProfileMenu() {
  const user = useAppSelector((s) => s.auth.user);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const logout = async () => {
    setBusy(true);
    const s = getSession();
    if (s) await api.post('/auth/logout', { refreshToken: s.refreshToken }, false).catch(() => undefined);
    setSession(null);
    navigate('/login');
  };

  const role = (user?.role ?? '').replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());
  const initials = (user?.name ?? '?').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();

  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} className="flex items-center gap-2.5 rounded-xl border border-line px-2.5 py-1.5 hover:bg-brand-50">
        <span className="grid h-8 w-8 place-items-center rounded-full bg-brand text-xs font-bold text-white">{initials}</span>
        <span className="hidden text-left leading-tight sm:block">
          <span className="block text-sm font-bold">{user?.name}</span>
          <span className="block text-xs text-muted">{role}</span>
        </span>
        <ChevronDown className="h-4 w-4 text-muted" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-50 mt-2 w-72 overflow-hidden rounded-2xl border border-line bg-white shadow-xl">
          <div className="border-b border-line p-4">
            <p className="font-bold">{user?.name}</p>
            <p className="truncate text-sm text-muted">{user?.email}</p>
            <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-brand"><Shield className="h-3.5 w-3.5" /> {role}{user?.ownerName ? ` · ${user.ownerName}` : ' · Platform'}</p>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-muted"><UserRound className="h-3.5 w-3.5" /> {user?.permissions?.length ?? 0} permissions</p>
          </div>
          <button role="menuitem" onClick={() => { setOpen(false); setConfirming(true); }} className="flex w-full items-center gap-2 px-4 py-3 text-sm font-semibold text-danger hover:bg-red-50">
            <LogOut className="h-4 w-4" /> Log out
          </button>
        </div>
      )}
      <ConfirmDialog open={confirming} title="Log out?" message="You will need to sign in again to continue." confirmLabel="Log out" busy={busy} onConfirm={logout} onClose={() => setConfirming(false)} />
    </div>
  );
}
