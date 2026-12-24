import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Public, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { ownerFilter } from '../common/owner-scope';
import { PrismaService } from '../prisma/prisma.service';
import { CATALOG } from './catalog/config-catalog';
import { ConfigEngine } from './config/config.engine';
import { AuditQuery, ConfigListQuery, DecisionDto, DeleteRoleDto, EffectiveConfigQuery, ProposeConfigDto, SetActiveDto } from './platform.dto';
import { CreateRoleDto, CreateStaffUserDto, UpdateRoleDto, UpdateStaffUserDto } from './rbac/rbac.dto';
import { RbacService } from './rbac/rbac.service';

const PUBLIC_KEYS = [
  'business.display_name', 'business.support_email', 'business.support_phone', 'financial.currency', 'booking.max_seats_per_booking',
  'seat_lock.minutes', 'cancellation.refund_slabs', 'cancellation.allow_customer_request', 'platform.timezone', 'platform.locale',
  'platform.supported_languages', 'platform.search_departure_slots', 'customer.passenger_age_min', 'customer.passenger_age_max', 'booking.reporting_minutes_before_boarding',
] as const;

@ApiTags('Platform – configuration')
@ApiBearerAuth()
@Controller({ path: 'admin/config', version: '1' })
export class ConfigController {
  constructor(
    private readonly engine: ConfigEngine,
    private readonly prisma: PrismaService,
  ) {}

  @Get('definitions')
  @RequirePermissions('config.view')
  definitions() {
    return this.engine.definitions();
  }

  @Get()
  @RequirePermissions('config.view')
  async list(@Query() q: ConfigListQuery, @CurrentUser() user: AuthUser) {
    const rows = await this.engine.list({ category: q.category, key: q.key, scopeType: q.scopeType, scopeId: q.scopeId });
    if (!user.ownerId) return rows;
    // Owners see platform defaults (read-only) plus configuration for their own owner and buses.
    const buses = await this.prisma.bus.findMany({ where: { ownerId: user.ownerId }, select: { id: true } });
    const own = new Set([user.ownerId, ...buses.map((b) => b.id)]);
    return rows.filter((r) => r.scopeType === 'GLOBAL' || (r.scopeId && own.has(r.scopeId)));
  }

  @Get('effective')
  @RequirePermissions('config.view')
  async effective(@Query() q: EffectiveConfigQuery, @CurrentUser() user: AuthUser) {
    const ownerId = ownerFilter(user, q.ownerId);
    if (!(q.key in CATALOG)) return { error: 'UNKNOWN_KEY' };
    return this.engine.explain(q.key as keyof typeof CATALOG, { ownerId, routeId: q.routeId, busId: q.busId, tripId: q.tripId });
  }

  @Get('approvals')
  @RequirePermissions('config.approve')
  approvals() {
    return this.engine.pendingApprovals();
  }

  @Get(':id/history')
  @RequirePermissions('config.view')
  history(@Param('id', ParseUUIDPipe) id: string) {
    return this.engine.history(id);
  }

  @RequireAnyPermission('config.edit', 'config.owner.edit')
  @Post()
  propose(@Body() dto: ProposeConfigDto, @CurrentUser() user: AuthUser) {
    return this.engine.propose(dto, user);
  }

  @RequireAnyPermission('config.edit', 'config.owner.edit')
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ProposeConfigDto, @CurrentUser() user: AuthUser) {
    return this.engine.propose(dto, user, id);
  }

  @RequireAnyPermission('config.edit', 'config.owner.edit')
  @Post(':id/active')
  setActive(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetActiveDto, @CurrentUser() user: AuthUser) {
    return this.engine.setActive(id, dto.isActive, dto.reason, user);
  }

  @Post('versions/:versionId/approve')
  @RequirePermissions('config.approve')
  approve(@Param('versionId', ParseUUIDPipe) versionId: string, @Body() dto: DecisionDto, @CurrentUser() user: AuthUser) {
    return this.engine.decide(versionId, true, user, dto.note);
  }

  @Post('versions/:versionId/reject')
  @RequirePermissions('config.approve')
  reject(@Param('versionId', ParseUUIDPipe) versionId: string, @Body() dto: DecisionDto, @CurrentUser() user: AuthUser) {
    return this.engine.decide(versionId, false, user, dto.note);
  }
}

/** Non-sensitive configuration for web and mobile clients (never contains secrets). */
@ApiTags('Platform – public configuration')
@Controller({ path: 'platform', version: '1' })
export class PublicConfigController {
  constructor(private readonly engine: ConfigEngine) {}

  @Public()
  @Get('config')
  async publicConfig() {
    const entries = await Promise.all(PUBLIC_KEYS.map(async (k) => [k, await this.engine.get(k).catch(() => null)] as const));
    return Object.fromEntries(entries);
  }
}

@ApiTags('Platform – roles, users & audit')
@ApiBearerAuth()
@Controller({ path: 'admin', version: '1' })
export class RbacController {
  constructor(
    private readonly rbac: RbacService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('permissions')
  @RequirePermissions('roles.view')
  permissions() {
    return this.rbac.listPermissions();
  }

  @Get('roles')
  @RequirePermissions('roles.view')
  roles() {
    return this.rbac.listRoles();
  }

  @Post('roles')
  @RequirePermissions('roles.manage')
  createRole(@Body() dto: CreateRoleDto, @CurrentUser() user: AuthUser) {
    return this.rbac.createRole(dto, user);
  }

  @Patch('roles/:id')
  @RequirePermissions('roles.manage')
  updateRole(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRoleDto, @CurrentUser() user: AuthUser) {
    return this.rbac.updateRole(id, dto, user);
  }

  @Delete('roles/:id')
  @RequirePermissions('roles.manage')
  deleteRole(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DeleteRoleDto, @CurrentUser() user: AuthUser) {
    return this.rbac.deleteRole(id, dto.reason, user);
  }

  @Get('staff-roles')
  @RequirePermissions('users.manage')
  staffRoles(@CurrentUser() user: AuthUser) {
    return this.rbac.assignableRoles(user);
  }

  @Get('users')
  @RequirePermissions('users.manage')
  users(@CurrentUser() user: AuthUser, @Query('ownerId') ownerId?: string) {
    return this.rbac.listUsers(user, ownerId);
  }

  @Post('users')
  @RequirePermissions('users.manage')
  createUser(@Body() dto: CreateStaffUserDto, @CurrentUser() user: AuthUser) {
    return this.rbac.createUser(dto, user);
  }

  @Patch('users/:id')
  @RequirePermissions('users.manage')
  updateUser(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateStaffUserDto, @CurrentUser() user: AuthUser) {
    return this.rbac.updateUser(id, dto, user);
  }

  @Get('audit-logs')
  @RequirePermissions('audit.view')
  async audit(@Query() q: AuditQuery, @CurrentUser() user: AuthUser) {
    const ownerId = ownerFilter(user, q.ownerId);
    const where = {
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
      ...(q.action ? { action: { contains: q.action, mode: 'insensitive' as const } } : {}),
      ...(q.actorUserId ? { actorUserId: q.actorUserId } : {}),
      ...(ownerId ? { ownerId } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 25;
    const [total, rows] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize,
        include: { actor: { select: { name: true, email: true } } },
      }),
    ]);
    return paginate(rows, total, page, pageSize);
  }
}
