import { UnauthorizedException } from '@nestjs/common';
import { AuthUser } from '../common/decorators';
import { PrismaService } from '../prisma/prisma.service';

const roleSelect = { id: true, name: true, scope: true, isActive: true, rolePermissions: { select: { permission: { select: { code: true } } } } } as const;

export interface Principal extends AuthUser {
  name: string;
  ownerName: string | null;
}

/**
 * Resolves the effective role, permissions and tenant of a user. Owner staff act with the role assigned within
 * their owner. Loaded on every request (and at login) so permission changes take effect immediately.
 */
export async function loadPrincipal(prisma: PrismaService, userId: string): Promise<Principal> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, name: true, email: true, isActive: true,
      role: { select: roleSelect },
      ownerStaff: { select: { isActive: true, ownerId: true, owner: { select: { status: true, displayName: true } }, role: { select: roleSelect } } },
    },
  });
  if (!user || !user.isActive) throw new UnauthorizedException('Account is not active.');

  const staff = user.ownerStaff;
  if (staff) {
    if (!staff.isActive) throw new UnauthorizedException('Your staff account is not active.');
    if (['SUSPENDED', 'TERMINATED', 'INACTIVE'].includes(staff.owner.status)) {
      throw new UnauthorizedException({ code: 'OWNER_SUSPENDED', message: 'This owner account is suspended. Contact the platform administrator.' });
    }
  }
  const role = staff?.role ?? user.role;
  if (!role.isActive) throw new UnauthorizedException('Your role is disabled.');
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: role.name,
    scope: role.scope,
    ownerId: staff?.ownerId ?? null,
    ownerName: staff?.owner.displayName ?? null,
    permissions: role.rolePermissions.map((rp) => rp.permission.code).sort(),
  };
}
