export interface SessionUser {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: string;
  scope?: 'PLATFORM' | 'OWNER';
  ownerId?: string | null;
  ownerName?: string | null;
  /** Effective permissions – menus and actions are driven from these (the backend enforces them again). */
  permissions?: string[];
}

export interface Session {
  user: SessionUser;
  accessToken: string;
  refreshToken: string;
}

const KEY = 'ipbs.admin.session';
const listeners = new Set<(s: Session | null) => void>();

export function getSession(): Session | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function setSession(session: Session | null) {
  if (session) localStorage.setItem(KEY, JSON.stringify(session));
  else localStorage.removeItem(KEY);
  listeners.forEach((l) => l(session));
}

export function onSessionChange(fn: (s: Session | null) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
