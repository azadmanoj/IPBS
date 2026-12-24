import { ForbiddenException } from '@nestjs/common';
import { AuthUser } from './decorators';

/** Owner that a query must be limited to: forced for owner users, optional for platform users. */
export function ownerFilter(user: AuthUser, requested?: string | null): string | undefined {
  if (user.scope === 'OWNER' || user.ownerId) {
    if (!user.ownerId) throw new ForbiddenException('Your account is not linked to an owner.');
    if (requested && requested !== user.ownerId) throw new ForbiddenException({ code: 'OWNER_ISOLATION', message: 'You can only access your own data.' });
    return user.ownerId;
  }
  return requested ?? undefined;
}

/** Throws unless the user may act on records belonging to `ownerId`. */
export function assertOwnerAccess(user: AuthUser, ownerId: string | null | undefined): void {
  if (user.ownerId && ownerId !== user.ownerId) {
    throw new ForbiddenException({ code: 'OWNER_ISOLATION', message: 'You can only access your own data.' });
  }
  if (user.scope === 'OWNER' && !user.ownerId) throw new ForbiddenException('Your account is not linked to an owner.');
}

export const isPlatformUser = (user: AuthUser) => user.scope === 'PLATFORM' && !user.ownerId;
