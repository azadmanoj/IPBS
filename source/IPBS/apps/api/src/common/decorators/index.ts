import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';

export interface AuthUser {
  id: string;
  email: string;
  role: string;
  /** PLATFORM roles may see all owners' data (subject to permissions); OWNER roles are confined to `ownerId`. */
  scope: 'PLATFORM' | 'OWNER';
  /** Owner (tenant) this user works for, or null for platform users and customers. */
  ownerId: string | null;
  permissions: string[];
}

export const IS_PUBLIC_KEY = 'isPublic';
/** Route needs no authentication (a valid token, if sent, still populates the user). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const ROLES_KEY = 'roles';
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);

export const PERMISSIONS_KEY = 'permissions';
/** Caller must hold ALL listed permissions (granular RBAC; roles are data, permissions are the contract). */
export const RequirePermissions = (...codes: string[]) => SetMetadata(PERMISSIONS_KEY, codes);

export const ANY_PERMISSION_KEY = 'permissions_any';
/** Caller must hold AT LEAST ONE of the listed permissions (e.g. platform vs owner variants of the same action). */
export const RequireAnyPermission = (...codes: string[]) => SetMetadata(ANY_PERMISSION_KEY, codes);

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser | null => {
  return ctx.switchToHttp().getRequest().user ?? null;
});
