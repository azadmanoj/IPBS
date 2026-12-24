import { ConflictException, ForbiddenException } from '@nestjs/common';
import { BusOwner, OwnerStatus } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { assertOwnerAccess, isPlatformUser } from '../common/owner-scope';

/** Statuses in which owner users may still edit their own profile, contacts and documents. */
export const OWNER_SELF_EDIT_STATUSES: OwnerStatus[] = ['DRAFT', 'REJECTED', 'ACTIVE'];

/**
 * Statuses in which identity fields (legal name, type, PAN, GSTIN, registration number) and bank accounts can still be
 * changed directly. After the first approval these changes need an independent approver (OwnerChangeRequest).
 */
export const OWNER_DIRECT_SENSITIVE_STATUSES: OwnerStatus[] = ['DRAFT', 'PENDING_APPROVAL', 'REJECTED'];

/** Allowed lifecycle moves. Anything else is refused with INVALID_STATE_TRANSITION. */
export const OWNER_TRANSITIONS: Record<string, OwnerStatus[]> = {
  submit: ['DRAFT', 'REJECTED'],
  approve: ['PENDING_APPROVAL'],
  reject: ['PENDING_APPROVAL'],
  suspend: ['ACTIVE'],
  deactivate: ['ACTIVE', 'SUSPENDED'],
  reactivate: ['SUSPENDED', 'INACTIVE'],
};

export const OWNER_TARGET: Record<keyof typeof OWNER_TRANSITIONS, OwnerStatus> = {
  submit: 'PENDING_APPROVAL',
  approve: 'ACTIVE',
  reject: 'REJECTED',
  suspend: 'SUSPENDED',
  deactivate: 'INACTIVE',
  reactivate: 'ACTIVE',
};

export function assertTransition(action: keyof typeof OWNER_TRANSITIONS, from: OwnerStatus): void {
  if (!OWNER_TRANSITIONS[action].includes(from)) {
    throw new ConflictException({
      code: 'INVALID_STATE_TRANSITION',
      message: `An owner in status ${from} cannot be ${action === 'submit' ? 'submitted for approval' : `${action}d`}. Allowed from: ${OWNER_TRANSITIONS[action].join(', ')}.`,
      details: { from, action },
    });
  }
}

/** Platform staff only (owner users, however privileged their role, can never perform platform-level decisions). */
export function assertPlatform(user: AuthUser, message = 'This action is reserved for platform administrators.'): void {
  if (!isPlatformUser(user)) throw new ForbiddenException({ code: 'PLATFORM_ONLY', message });
}

/** May the caller read this owner's data? Owner users only ever see their own owner. */
export function assertCanRead(user: AuthUser, ownerId: string): void {
  assertOwnerAccess(user, ownerId);
  const ok = user.ownerId ? user.permissions.includes('owners.self.edit') || user.permissions.includes('owners.view') : user.permissions.includes('owners.view');
  if (!ok) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to view this owner.' });
}

/** May the caller edit this owner's profile / contacts / documents? */
export function assertCanEdit(user: AuthUser, owner: Pick<BusOwner, 'id' | 'status'>): void {
  assertOwnerAccess(user, owner.id);
  if (user.ownerId) {
    if (!user.permissions.includes('owners.self.edit')) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to edit your profile.' });
    if (!OWNER_SELF_EDIT_STATUSES.includes(owner.status)) {
      throw new ConflictException({ code: 'OWNER_LOCKED', message: `Your profile cannot be edited while it is ${owner.status.replace('_', ' ').toLowerCase()}.` });
    }
    return;
  }
  if (!user.permissions.includes('owners.edit')) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to edit owners.' });
}

/** Sensitive changes (identity, bank accounts) apply immediately only before the owner was ever approved. */
export const appliesDirectly = (status: OwnerStatus): boolean => OWNER_DIRECT_SENSITIVE_STATUSES.includes(status);
