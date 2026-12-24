import { LogOut, Menu, Ticket, User, X } from 'lucide-react';
import { useEffect } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Logo } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { getSession, setSession } from '@/lib/session';
import { cn } from '@/lib/utils';
import { useAppDispatch, useAppSelector } from '@/store';
import { setMobileNavOpen } from '@/store/ui-slice';

const links = [
  { to: '/', label: 'Home', end: true },
  { to: '/my-bookings', label: 'My Bookings' },
  { to: '/contact', label: 'Contact Us' },
];

export function Header() {
  const dispatch = useAppDispatch();
  const open = useAppSelector((s) => s.ui.mobileNavOpen);
  const user = useAppSelector((s) => s.auth.user);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    dispatch(setMobileNavOpen(false));
  }, [location.pathname, dispatch]);

  const logout = async () => {
    const session = getSession();
    if (session) await api.post('/auth/logout', { refreshToken: session.refreshToken }, false).catch(() => undefined);
    setSession(null);
    navigate('/');
  };

  const navClass = ({ isActive }: { isActive: boolean }) =>
    cn('rounded-lg px-3 py-2 text-sm font-semibold transition-colors', isActive ? 'bg-brand-50 text-brand' : 'text-slate-600 hover:text-brand');

  return (
    <header className="sticky top-0 z-50 border-b border-line/80 bg-white/90 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <Logo />

        <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
          {links.map((l) => (
            <NavLink key={l.to} to={l.to} end={l.end} className={navClass}>
              {l.label}
            </NavLink>
          ))}
        </nav>

        <div className="hidden items-center gap-2 md:flex">
          {user ? (
            <>
              <Link to="/my-bookings" className="flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-brand hover:bg-brand-50">
                <span className="grid h-8 w-8 place-items-center rounded-full bg-brand text-xs font-bold text-white">{user.name.charAt(0).toUpperCase()}</span>
                {user.name.split(' ')[0]}
              </Link>
              <Button variant="outline" size="sm" onClick={logout}>
                <LogOut className="h-4 w-4" /> Logout
              </Button>
            </>
          ) : (
            <>
              <Button asChild variant="ghost" size="sm">
                <Link to="/login">Login</Link>
              </Button>
              <Button asChild size="sm">
                <Link to="/register">Register</Link>
              </Button>
            </>
          )}
        </div>

        <button
          className="grid h-10 w-10 place-items-center rounded-lg text-brand hover:bg-brand-50 md:hidden"
          aria-label={open ? 'Close menu' : 'Open menu'}
          aria-expanded={open}
          onClick={() => dispatch(setMobileNavOpen(!open))}
        >
          {open ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
        </button>
      </div>

      {open && (
        <div className="border-t border-line bg-white px-4 pb-5 pt-3 shadow-lg md:hidden animate-in slide-in-from-top-2 fade-in">
          <nav aria-label="Mobile" className="flex flex-col gap-1">
            {links.map((l) => (
              <NavLink key={l.to} to={l.to} end={l.end} className={navClass}>
                {l.label}
              </NavLink>
            ))}
          </nav>
          <div className="mt-4 flex flex-col gap-2 border-t border-line pt-4">
            {user ? (
              <>
                <p className="flex items-center gap-2 px-1 text-sm text-muted">
                  <User className="h-4 w-4" /> Signed in as <b className="text-ink">{user.name}</b>
                </p>
                <Button asChild variant="outline">
                  <Link to="/my-bookings">
                    <Ticket className="h-4 w-4" /> My bookings
                  </Link>
                </Button>
                <Button variant="ghost" onClick={logout}>
                  <LogOut className="h-4 w-4" /> Logout
                </Button>
              </>
            ) : (
              <>
                <Button asChild variant="outline">
                  <Link to="/login">Login</Link>
                </Button>
                <Button asChild>
                  <Link to="/register">Register</Link>
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
