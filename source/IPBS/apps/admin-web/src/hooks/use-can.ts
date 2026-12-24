import { useAppSelector } from '@/store';

/** True when the signed-in user holds every listed permission. */
export function useCan(...codes: string[]) {
  const perms = useAppSelector((s) => s.auth.user?.permissions) ?? [];
  return codes.every((c) => perms.includes(c));
}

export function useCanAny(...codes: string[]) {
  const perms = useAppSelector((s) => s.auth.user?.permissions) ?? [];
  return codes.some((c) => perms.includes(c));
}

/** Owner-bound users are confined to one owner; platform users see everything. */
export function useOwnerScope() {
  const user = useAppSelector((s) => s.auth.user);
  return { ownerId: user?.ownerId ?? null, ownerName: user?.ownerName ?? null, isPlatform: !user?.ownerId };
}
