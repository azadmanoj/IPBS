import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import { AuthUser } from '../../common/decorators';
import { Env } from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.module';
import { ConfigEngine } from '../config/config.engine';
import { CreateRoleDto, CreateStaffUserDto, UpdateRoleDto, UpdateStaffUserDto } from './rbac.dto';

@Injectable()
export class RbacService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    private readonly engine: ConfigEngine,
  ) {}

  // ─────────────────────────── Roles & permissions ───────────────────────────

  async listPermissions() {
    const perms = await this.prisma.permission.findMany({ orderBy: [{ module: 'asc' }, { code: 'asc' }] });
    const grouped = new Map<string, typeof perms>();
    for (const p of perms) grouped.set(p.module, [...(grouped.get(p.module) ?? []), p]);
    return [...grouped.entries()].map(([module, items]) => ({ module, permissions: items.map((i) => ({ code: i.code, description: i.description })) }));
  }

  async listRoles() {
    const roles = await this.prisma.role.findMany({
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
      include: { rolePermissions: { include: { permission: true } }, _count: { select: { users: true, ownerStaff: true } } },
    });
    return roles.map((r) => ({
      id: r.id, name: r.name, description: r.description, isSystem: r.isSystem, isActive: r.isActive, scope: r.scope,
      userCount: r._count.users + r._count.ownerStaff,
      permissions: r.rolePermissions.map((rp) => rp.permission.code).sort(),
    }));
  }

  private async validateCodes(codes: string[]) {
    const unique = [...new Set(codes)];
    const found = await this.prisma.permission.findMany({ where: { code: { in: unique } } });
    if (found.length !== unique.length) {
      const known = new Set(found.map((f) => f.code));
      throw new BadRequestException({ code: 'UNKNOWN_PERMISSION', message: `Unknown permission(s): ${unique.filter((c) => !known.has(c)).join(', ')}` });
    }
    return found;
  }

  async createRole(dto: CreateRoleDto, actor: AuthUser) {
    if (await this.prisma.role.findUnique({ where: { name: dto.name } })) throw new ConflictException('A role with this name already exists.');
    const perms = await this.validateCodes(dto.permissionCodes);
    const role = await this.prisma.$transaction(async (tx) => {
      const r = await tx.role.create({
        data: { name: dto.name, description: dto.description, scope: dto.scope, isSystem: false, rolePermissions: { create: perms.map((p) => ({ permissionId: p.id })) } },
      });
      await this.audit.log({ actor, action: 'ROLE_CREATED', entityType: 'Role', entityId: r.id, after: { name: r.name, scope: r.scope, permissions: dto.permissionCodes }, reason: dto.reason }, tx);
      return r;
    });
    return (await this.listRoles()).find((r) => r.id === role.id);
  }

  async updateRole(id: string, dto: UpdateRoleDto, actor: AuthUser) {
    const role = await this.prisma.role.findUnique({ where: { id }, include: { rolePermissions: { include: { permission: true } } } });
    if (!role) throw new NotFoundException('Role not found');
    if (role.name === 'SUPER_ADMIN' && (dto.permissionCodes || dto.isActive === false)) {
      throw new ForbiddenException({ code: 'SYSTEM_ROLE_LOCKED', message: 'SUPER_ADMIN permissions and status cannot be changed.' });
    }
    const before = { description: role.description, isActive: role.isActive, permissions: role.rolePermissions.map((rp) => rp.permission.code).sort() };
    await this.prisma.$transaction(async (tx) => {
      await tx.role.update({ where: { id }, data: { description: dto.description ?? undefined, isActive: dto.isActive ?? undefined } });
      if (dto.permissionCodes) {
        const perms = await this.validateCodes(dto.permissionCodes);
        await tx.rolePermission.deleteMany({ where: { roleId: id } });
        await tx.rolePermission.createMany({ data: perms.map((p) => ({ roleId: id, permissionId: p.id })) });
      }
      await this.audit.log({
        actor, action: 'ROLE_UPDATED', entityType: 'Role', entityId: id, before,
        after: { description: dto.description ?? role.description, isActive: dto.isActive ?? role.isActive, permissions: dto.permissionCodes ? [...new Set(dto.permissionCodes)].sort() : before.permissions },
        reason: dto.reason,
      }, tx);
    });
    return (await this.listRoles()).find((r) => r.id === id);
  }

  async deleteRole(id: string, reason: string, actor: AuthUser) {
    const role = await this.prisma.role.findUnique({ where: { id }, include: { _count: { select: { users: true, ownerStaff: true } } } });
    if (!role) throw new NotFoundException('Role not found');
    if (role.isSystem) throw new ForbiddenException({ code: 'SYSTEM_ROLE_LOCKED', message: 'System roles cannot be deleted.' });
    if (role._count.users + role._count.ownerStaff > 0) throw new ConflictException({ code: 'ROLE_IN_USE', message: 'Reassign the users of this role before deleting it.' });
    await this.prisma.$transaction(async (tx) => {
      await tx.role.delete({ where: { id } });
      await this.audit.log({ actor, action: 'ROLE_DELETED', entityType: 'Role', entityId: id, before: { name: role.name }, reason }, tx);
    });
    return { deleted: true };
  }

  // ─────────────────────────── Staff users ───────────────────────────

  async listUsers(actor: AuthUser, ownerId?: string) {
    const scopedOwner = actor.ownerId ?? ownerId;
    const users = await this.prisma.user.findMany({
      where: { role: { name: { not: 'CUSTOMER' } }, ...(scopedOwner ? { ownerStaff: { ownerId: scopedOwner } } : {}), ...(actor.ownerId ? {} : {}) },
      include: { role: true, ownerStaff: { include: { role: true, owner: { select: { id: true, displayName: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    return users.map((u) => ({
      id: u.id, name: u.name, email: u.email, phone: u.phone, isActive: u.isActive,
      role: (u.ownerStaff?.role ?? u.role).name, roleId: (u.ownerStaff?.role ?? u.role).id,
      owner: u.ownerStaff ? { id: u.ownerStaff.owner.id, name: u.ownerStaff.owner.displayName } : null,
      title: u.ownerStaff?.title ?? null, createdAt: u.createdAt,
    }));
  }

  private async permissionCodesOf(roleId: string): Promise<string[]> {
    const rows = await this.prisma.rolePermission.findMany({ where: { roleId }, select: { permission: { select: { code: true } } } });
    return rows.map((r) => r.permission.code);
  }

  /** Staff can never be given more than the person (or owner account) granting it holds. */
  private async assertWithinCeiling(actor: AuthUser, roleId: string, what: string) {
    const excess = (await this.permissionCodesOf(roleId)).filter((c) => !actor.permissions.includes(c));
    if (excess.length) {
      throw new ForbiddenException({ code: 'PERMISSION_CEILING', message: `${what} would exceed your own permissions (${excess.slice(0, 5).join(', ')}${excess.length > 5 ? ', …' : ''}).`, details: { excess } });
    }
  }

  /** Roles the caller may give to a staff account, with what each one allows (used by the staff form). */
  async assignableRoles(actor: AuthUser) {
    const roles = await this.prisma.role.findMany({ where: { isActive: true, name: { not: 'CUSTOMER' } }, include: { rolePermissions: { include: { permission: true } } }, orderBy: { name: 'asc' } });
    const assignable = actor.ownerId ? await this.engine.get('staff.owner_assignable_roles', { ownerId: actor.ownerId }) : null;
    return roles
      .filter((r) => (assignable ? assignable.includes(r.name) && r.scope === 'OWNER' : true))
      .map((r) => ({ id: r.id, name: r.name, description: r.description, scope: r.scope, permissions: r.rolePermissions.map((x) => x.permission.code).sort() }))
      .filter((r) => !actor.ownerId || r.permissions.every((c) => actor.permissions.includes(c)));
  }

  async createUser(dto: CreateStaffUserDto, actor: AuthUser) {
    const role = await this.prisma.role.findUnique({ where: { id: dto.roleId } });
    if (!role || !role.isActive) throw new BadRequestException('Select an active role.');
    if (role.name === 'CUSTOMER') throw new BadRequestException('Customers register themselves; choose a staff role.');

    let ownerId: string | null = null;
    if (actor.ownerId) {
      ownerId = actor.ownerId;
      const assignable = await this.engine.get('staff.owner_assignable_roles', { ownerId });
      if (!assignable.includes(role.name) || role.scope !== 'OWNER') {
        throw new ForbiddenException({ code: 'ROLE_NOT_ASSIGNABLE', message: `Owners may only assign: ${assignable.join(', ')}.` });
      }
      await this.assertWithinCeiling(actor, role.id, `The ${role.name} role`);
    } else if (role.scope === 'OWNER') {
      if (!dto.ownerId) throw new BadRequestException({ code: 'OWNER_REQUIRED', message: 'Choose the owner this staff account belongs to.' });
      if (!(await this.prisma.busOwner.findUnique({ where: { id: dto.ownerId } }))) throw new BadRequestException('Unknown owner.');
      ownerId = dto.ownerId;
    }

    const email = dto.email.toLowerCase();
    if (await this.prisma.user.findFirst({ where: { OR: [{ email }, ...(dto.phone ? [{ phone: dto.phone }] : [])] } })) {
      throw new ConflictException({ code: 'ACCOUNT_EXISTS', message: 'An account with this email or mobile number already exists.' });
    }
    const passwordHash = await bcrypt.hash(dto.password, this.config.get('BCRYPT_ROUNDS', { infer: true }));
    const user = await this.prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: { name: dto.name.trim(), email, phone: dto.phone, passwordHash, roleId: role.id, ...(ownerId ? { ownerStaff: { create: { ownerId, roleId: role.id, title: dto.title } } } : {}) },
      });
      await this.audit.log({ actor, action: 'USER_CREATED', entityType: 'User', entityId: u.id, ownerId, after: { email, role: role.name, ownerId } }, tx);
      return u;
    });
    return { id: user.id, name: user.name, email: user.email, role: role.name, ownerId };
  }

  async updateUser(id: string, dto: UpdateStaffUserDto, actor: AuthUser) {
    const user = await this.prisma.user.findUnique({ where: { id }, include: { ownerStaff: true, role: true } });
    if (!user || user.role.name === 'CUSTOMER') throw new NotFoundException('User not found');
    if (actor.ownerId && user.ownerStaff?.ownerId !== actor.ownerId) throw new ForbiddenException({ code: 'OWNER_ISOLATION', message: 'You can only manage your own staff.' });
    if (user.id === actor.id && dto.isActive === false) throw new BadRequestException('You cannot deactivate your own account.');
    if (actor.ownerId) {
      // Nobody changes their own role, and nobody manages an account that holds more than they do (e.g. the owner's own login).
      if (user.id === actor.id && dto.roleId) throw new ForbiddenException({ code: 'SELF_ROLE_CHANGE', message: 'You cannot change your own role.' });
      if (user.id !== actor.id) await this.assertWithinCeiling(actor, (user.ownerStaff?.roleId ?? user.roleId), 'Managing this account');
    }

    let newRole = null as null | { id: string; name: string; scope: string };
    if (dto.roleId) {
      const r = await this.prisma.role.findUnique({ where: { id: dto.roleId } });
      if (!r || !r.isActive || r.name === 'CUSTOMER') throw new BadRequestException('Select an active staff role.');
      if (actor.ownerId) {
        const assignable = await this.engine.get('staff.owner_assignable_roles', { ownerId: actor.ownerId });
        if (!assignable.includes(r.name)) throw new ForbiddenException({ code: 'ROLE_NOT_ASSIGNABLE', message: `Owners may only assign: ${assignable.join(', ')}.` });
        await this.assertWithinCeiling(actor, r.id, `The ${r.name} role`);
      }
      if (user.ownerStaff && r.scope !== 'OWNER') throw new BadRequestException('Owner staff must have an owner-scoped role.');
      newRole = r;
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: {
          isActive: dto.isActive ?? undefined,
          ...(newRole ? { roleId: newRole.id } : {}),
          ...(dto.newPassword ? { passwordHash: await bcrypt.hash(dto.newPassword, this.config.get('BCRYPT_ROUNDS', { infer: true })) } : {}),
        },
      });
      if (user.ownerStaff) {
        await tx.ownerStaff.update({ where: { userId: id }, data: { isActive: dto.isActive ?? undefined, title: dto.title ?? undefined, ...(newRole ? { roleId: newRole.id } : {}) } });
      }
      if (dto.isActive === false || dto.newPassword) await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.log({ actor, action: 'USER_UPDATED', entityType: 'User', entityId: id, ownerId: user.ownerStaff?.ownerId, after: { isActive: dto.isActive, role: newRole?.name, passwordChanged: !!dto.newPassword } }, tx);
    });
    return { id, updated: true };
  }
}
