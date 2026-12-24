import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { IntegrationProvider, IntegrationType, Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { AuditService } from '../platform/audit/audit.module';
import { PrismaService } from '../prisma/prisma.service';
import { envPresence, isProduction, missingEnv } from './env';
import { IntegrationRegistry, isForbiddenInProduction } from './integration.registry';
import { OWNER_MANAGEABLE_TYPES, REQUIRED_TYPES, SECRET_KEY_PATTERN } from './integration.types';
import { CreateProviderDto, IntegrationListQuery } from './integrations.dto';

const MAX_SETTINGS_BYTES = 8 * 1024;

/** Drops anything secret-looking so even a hand-edited row can never leak through the API. */
export function redactSettings(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSettings);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([k]) => !SECRET_KEY_PATTERN.test(k))
        .map(([k, v]) => [k, redactSettings(v)]),
    );
  }
  return value;
}

export function findSecretKeys(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => findSecretKeys(v, `${path}[${i}]`));
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => [
      ...(SECRET_KEY_PATTERN.test(k) ? [path ? `${path}.${k}` : k] : []),
      ...findSecretKeys(v, path ? `${path}.${k}` : k),
    ]);
  }
  return [];
}

@Injectable()
export class IntegrationsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: IntegrationRegistry,
    private readonly audit: AuditService,
  ) {}

  // ───────────────────────── Views ─────────────────────────

  private view(p: IntegrationProvider, user?: AuthUser) {
    const adapter = this.registry.adapterFor(p.type, p.providerKey);
    const required = adapter?.requiredEnv() ?? [];
    const missing = missingEnv(required);
    return {
      id: p.id,
      type: p.type,
      providerKey: p.providerKey,
      name: p.name,
      isEnabled: p.isEnabled,
      isDefault: p.isDefault,
      ownerId: p.ownerId,
      settings: redactSettings(p.settings ?? {}),
      adapterAvailable: !!adapter,
      requiredEnv: required,
      missingEnv: missing,
      credentialsPresent: !!adapter && missing.length === 0,
      readOnly: user ? !this.canManage(user, p) : false,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  }

  private canManage(user: AuthUser, p: Pick<IntegrationProvider, 'ownerId' | 'type'>): boolean {
    if (!user.ownerId) return true;
    return p.ownerId === user.ownerId && OWNER_MANAGEABLE_TYPES.has(p.type);
  }

  async list(q: IntegrationListQuery, user: AuthUser) {
    if (user.ownerId && q.ownerId && q.ownerId !== user.ownerId) {
      throw new ForbiddenException({ code: 'OWNER_ISOLATION', message: 'You can only access your own data.' });
    }
    const where: Prisma.IntegrationProviderWhereInput = {
      ...(q.type ? { type: q.type } : {}),
      ...(user.ownerId ? { OR: [{ ownerId: user.ownerId }, { ownerId: null }] } : q.ownerId ? { ownerId: q.ownerId } : {}),
    };
    const rows = await this.prisma.integrationProvider.findMany({ where, orderBy: [{ type: 'asc' }, { ownerId: 'asc' }, { providerKey: 'asc' }] });
    return rows.map((p) => this.view(p, user));
  }

  async health(user: AuthUser) {
    const rows = await this.prisma.integrationProvider.findMany({
      where: user.ownerId ? { OR: [{ ownerId: user.ownerId }, { ownerId: null }] } : {},
      orderBy: [{ type: 'asc' }, { providerKey: 'asc' }],
    });
    const types = [...new Set(rows.map((r) => r.type))];
    const effective = await Promise.all(
      types.map(async (type) => {
        try {
          const r = await this.registry.resolve(type, user.ownerId);
          return { type, effectiveProvider: r.provider?.providerKey ?? null, required: REQUIRED_TYPES.has(type) };
        } catch {
          return { type, effectiveProvider: null, required: REQUIRED_TYPES.has(type) };
        }
      }),
    );
    return {
      production: isProduction(),
      mockPaymentsAllowed: !isProduction(),
      effective,
      providers: rows.map((p) => {
        const adapter = this.registry.adapterFor(p.type, p.providerKey);
        const names = [...(adapter?.requiredEnv() ?? []), ...(adapter?.optionalEnv?.() ?? [])];
        return {
          id: p.id,
          type: p.type,
          providerKey: p.providerKey,
          ownerId: p.ownerId,
          isEnabled: p.isEnabled,
          isDefault: p.isDefault,
          env: envPresence(names),
          ready: !!adapter && missingEnv(adapter.requiredEnv()).length === 0,
        };
      }),
    };
  }

  // ───────────────────────── Guards ─────────────────────────

  private async load(id: string, user: AuthUser): Promise<IntegrationProvider> {
    const p = await this.prisma.integrationProvider.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Integration provider not found');
    if (user.ownerId && p.ownerId !== null && p.ownerId !== user.ownerId) throw new NotFoundException('Integration provider not found');
    return p;
  }

  private async loadManageable(id: string, user: AuthUser) {
    const p = await this.load(id, user);
    if (!this.canManage(user, p)) {
      throw new ForbiddenException({
        code: 'OWNER_ISOLATION',
        message: p.ownerId === null ? 'Platform integrations are read-only for owners.' : 'This integration type cannot be managed by owners.',
      });
    }
    return p;
  }

  private assertUsable(p: IntegrationProvider) {
    const adapter = this.registry.adapterFor(p.type, p.providerKey);
    if (!adapter) throw new UnprocessableEntityException({ code: 'ADAPTER_NOT_AVAILABLE', message: `No adapter "${p.providerKey}" exists for ${p.type}.` });
    if (isForbiddenInProduction(p.type, p.providerKey)) {
      throw new UnprocessableEntityException({ code: 'MOCK_PAYMENT_FORBIDDEN', message: 'Mock payments cannot be enabled in production.' });
    }
    const missing = missingEnv(adapter.requiredEnv());
    if (missing.length) {
      throw new UnprocessableEntityException({
        code: 'INTEGRATION_ENV_MISSING',
        message: `Missing environment variables: ${missing.join(', ')}`,
        details: { missingEnv: missing },
      });
    }
  }

  private lock(tx: Prisma.TransactionClient, type: IntegrationType, ownerId: string | null) {
    return tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`integration:${type}:${ownerId ?? 'platform'}`})) IS NULL AS locked`;
  }

  private audited(user: AuthUser, action: string, before: IntegrationProvider | null, after: IntegrationProvider | null, reason: string) {
    const ref = after ?? before!;
    return this.audit.log({
      actor: user,
      action,
      entityType: 'IntegrationProvider',
      entityId: ref.id,
      ownerId: ref.ownerId,
      before: before ? this.view(before) : undefined,
      after: after ? this.view(after) : undefined,
      reason,
    });
  }

  // ───────────────────────── Commands ─────────────────────────

  async create(dto: CreateProviderDto, user: AuthUser) {
    const ownerId = user.ownerId ?? dto.ownerId ?? null;
    if (user.ownerId && dto.ownerId && dto.ownerId !== user.ownerId) {
      throw new ForbiddenException({ code: 'OWNER_ISOLATION', message: 'You can only access your own data.' });
    }
    if ((ownerId || user.ownerId) && !OWNER_MANAGEABLE_TYPES.has(dto.type)) {
      throw new ForbiddenException({ code: 'OWNER_ISOLATION', message: 'Owner-scoped integrations are limited to SMS, e-mail and WhatsApp.' });
    }
    const adapter = this.registry.adapterFor(dto.type, dto.providerKey);
    if (!adapter) throw new UnprocessableEntityException({ code: 'ADAPTER_NOT_AVAILABLE', message: `No adapter "${dto.providerKey}" exists for ${dto.type}.` });
    if (dto.settings) this.validateSettings(dto.settings);
    if (ownerId && !(await this.prisma.busOwner.findUnique({ where: { id: ownerId }, select: { id: true } }))) throw new NotFoundException('Owner not found');
    const clash = await this.prisma.integrationProvider.findFirst({ where: { type: dto.type, providerKey: dto.providerKey, ownerId } });
    if (clash) throw new ConflictException({ code: 'DUPLICATE_RECORD', message: 'This provider already exists for the scope.' });
    const created = await this.prisma.integrationProvider.create({
      data: { type: dto.type, providerKey: dto.providerKey, name: dto.name ?? adapter.label, ownerId, isEnabled: false, isDefault: false, settings: (dto.settings ?? {}) as Prisma.InputJsonValue },
    });
    await this.audited(user, 'INTEGRATION_CREATED', null, created, dto.reason);
    return this.view(created, user);
  }

  async enable(id: string, reason: string, user: AuthUser) {
    const before = await this.loadManageable(id, user);
    this.assertUsable(before);
    const after = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, before.type, before.ownerId);
      const hasDefault = await tx.integrationProvider.count({ where: { type: before.type, ownerId: before.ownerId, isEnabled: true, isDefault: true, id: { not: id } } });
      return tx.integrationProvider.update({ where: { id }, data: { isEnabled: true, ...(hasDefault ? {} : { isDefault: true }) } });
    });
    await this.audited(user, 'INTEGRATION_ENABLED', before, after, reason);
    return this.view(after, user);
  }

  async disable(id: string, reason: string, user: AuthUser) {
    const before = await this.loadManageable(id, user);
    if (before.isDefault && REQUIRED_TYPES.has(before.type)) {
      throw new ConflictException({ code: 'DEFAULT_PROVIDER_REQUIRED', message: `${before.type} needs a default provider. Make another provider the default first.` });
    }
    const after = await this.prisma.integrationProvider.update({ where: { id }, data: { isEnabled: false, isDefault: false } });
    await this.audited(user, 'INTEGRATION_DISABLED', before, after, reason);
    return this.view(after, user);
  }

  async setDefault(id: string, reason: string, user: AuthUser) {
    const before = await this.loadManageable(id, user);
    if (!before.isEnabled) throw new ConflictException({ code: 'PROVIDER_NOT_ENABLED', message: 'Enable the provider before making it the default.' });
    this.assertUsable(before);
    const after = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, before.type, before.ownerId);
      await tx.integrationProvider.updateMany({ where: { type: before.type, ownerId: before.ownerId, isDefault: true, id: { not: id } }, data: { isDefault: false } });
      return tx.integrationProvider.update({ where: { id }, data: { isDefault: true } });
    });
    await this.audited(user, 'INTEGRATION_DEFAULT_CHANGED', before, after, reason);
    return this.view(after, user);
  }

  validateSettings(settings: unknown): asserts settings is Record<string, unknown> {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'settings must be a JSON object.' });
    }
    const secretKeys = findSecretKeys(settings);
    if (secretKeys.length) {
      throw new UnprocessableEntityException({
        code: 'SECRETS_NOT_ALLOWED',
        message: 'Settings may not contain secrets. Store credentials in environment variables instead.',
        details: { keys: secretKeys },
      });
    }
    if (Buffer.byteLength(JSON.stringify(settings)) > MAX_SETTINGS_BYTES) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: `settings must be smaller than ${MAX_SETTINGS_BYTES} bytes.` });
    }
  }

  async updateSettings(id: string, settings: Record<string, unknown>, reason: string, user: AuthUser) {
    const before = await this.loadManageable(id, user);
    this.validateSettings(settings);
    const after = await this.prisma.integrationProvider.update({ where: { id }, data: { settings: settings as Prisma.InputJsonValue } });
    await this.audited(user, 'INTEGRATION_SETTINGS_UPDATED', before, after, reason);
    return this.view(after, user);
  }

  async remove(id: string, reason: string, user: AuthUser) {
    const before = await this.loadManageable(id, user);
    if (before.ownerId === null) throw new ConflictException({ code: 'PLATFORM_PROVIDER', message: 'Platform providers cannot be deleted; disable them instead.' });
    await this.prisma.integrationProvider.delete({ where: { id } });
    await this.audited(user, 'INTEGRATION_DELETED', before, null, reason);
    return { deleted: true };
  }

  async test(id: string, user: AuthUser) {
    const p = await this.loadManageable(id, user);
    const adapter = this.registry.adapterFor(p.type, p.providerKey);
    if (!adapter) return { id, type: p.type, providerKey: p.providerKey, ok: false, status: 'NOT_CONFIGURED', message: 'No adapter exists for this provider.' };
    const started = Date.now();
    let result;
    try {
      result = await adapter.healthCheck();
    } catch {
      result = { ok: false, status: 'FAILED' as const, message: 'Health check failed.' };
    }
    await this.audit.log({ actor: user, action: 'INTEGRATION_TESTED', entityType: 'IntegrationProvider', entityId: id, ownerId: p.ownerId, after: { ok: result.ok, status: result.status }, reason: 'connection test' });
    return { id, type: p.type, providerKey: p.providerKey, latencyMs: Date.now() - started, ...result };
  }
}
