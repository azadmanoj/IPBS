import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ApprovalStatus, ConfigScope, Prisma } from '@prisma/client';
import { AuthUser } from '../../common/decorators';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.module';
import { CATALOG, ConfigKey, ConfigScopeName, ConfigValue, isConfigKey } from '../catalog/config-catalog';
import { ConfigContext, ConfigurationMissingError, SCOPE_PRECEDENCE, scopeIdFor } from './config.types';

type Row = Prisma.PlatformConfigurationGetPayload<object>;

export interface ProposeConfigInput {
  key: string;
  scopeType: ConfigScopeName;
  scopeId?: string | null;
  value?: unknown;
  /** Explicitly defer to the next lower-precedence level instead of overriding. */
  inherit?: boolean;
  /** GLOBAL only: false locks the value so lower scopes cannot override it. */
  allowOverride?: boolean;
  isActive?: boolean;
  effectiveFrom?: Date;
  effectiveTo?: Date | null;
  reason: string;
}

const CACHE_MS = 5000;

/** Hierarchical, versioned, approval-aware configuration engine. */
@Injectable()
export class ConfigEngine {
  private cache = new Map<string, { at: number; rows: Row[] }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ─────────────────────────── Resolution ───────────────────────────

  private async rowsFor(key: string): Promise<Row[]> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.rows;
    const rows = await this.prisma.platformConfiguration.findMany({ where: { key, isActive: true, currentVersion: { gt: 0 } } });
    this.cache.set(key, { at: Date.now(), rows });
    return rows;
  }

  /** Drops every cached row (used after bulk data changes such as test resets or restores). */
  invalidateAll() {
    this.cache.clear();
  }

  private invalidate(key: string) {
    this.cache.delete(key);
  }

  /** Resolve with an explanation of which scope supplied the value. */
  async explain<K extends ConfigKey>(key: K, ctx: ConfigContext = {}, at = new Date()) {
    const def = CATALOG[key];
    const rows = (await this.rowsFor(key)).filter((r) => r.effectiveFrom <= at && (!r.effectiveTo || r.effectiveTo > at));

    const pick = (scope: ConfigScopeName): Row | undefined => {
      const id = scopeIdFor(scope, ctx);
      if (scope !== 'GLOBAL' && !id) return undefined;
      return rows
        .filter((r) => r.scopeType === scope && (scope === 'GLOBAL' || r.scopeId === id))
        .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0];
    };

    const global = pick('GLOBAL');
    // A locked global value (allowOverride=false) cannot be overridden at lower scopes.
    const locked = global && global.allowOverride === false;

    for (const scope of SCOPE_PRECEDENCE) {
      if (locked && scope !== 'GLOBAL') continue;
      if (!def.scopes.includes(scope)) continue;
      const row = scope === 'GLOBAL' ? global : pick(scope);
      if (!row || row.inherit) continue; // inherit = explicit "use the next level"
      return { value: row.value as ConfigValue<K>, scope, scopeId: row.scopeId, configurationId: row.id, version: row.currentVersion };
    }
    throw new ConfigurationMissingError(key, ctx);
  }

  async get<K extends ConfigKey>(key: K, ctx: ConfigContext = {}, at = new Date()): Promise<ConfigValue<K>> {
    return (await this.explain(key, ctx, at)).value;
  }

  /** Resolve several keys at once (used to build price/booking snapshots). */
  async getMany<K extends ConfigKey>(keys: readonly K[], ctx: ConfigContext = {}, at = new Date()): Promise<{ [P in K]: ConfigValue<P> }> {
    const entries = await Promise.all(keys.map(async (k) => [k, await this.get(k, ctx, at)] as const));
    return Object.fromEntries(entries) as { [P in K]: ConfigValue<P> };
  }

  // ─────────────────────────── Catalog & listing ───────────────────────────

  definitions() {
    return Object.entries(CATALOG).map(([key, d]) => ({
      key,
      category: d.category,
      description: d.description,
      scopes: d.scopes,
      sensitive: !!d.sensitive,
      ownerEditable: !!d.ownerEditable,
      unit: d.unit ?? null,
      seedDefault: d.seedDefault,
    }));
  }

  async list(filter: { category?: string; key?: string; scopeType?: ConfigScope; scopeId?: string; ownerId?: string | null }) {
    const keys = filter.category ? Object.entries(CATALOG).filter(([, d]) => d.category === filter.category).map(([k]) => k) : undefined;
    const rows = await this.prisma.platformConfiguration.findMany({
      where: {
        ...(keys ? { key: { in: keys } } : {}),
        ...(filter.key ? { key: filter.key } : {}),
        ...(filter.scopeType ? { scopeType: filter.scopeType } : {}),
        ...(filter.scopeId ? { scopeId: filter.scopeId } : {}),
      },
      orderBy: [{ key: 'asc' }, { scopeType: 'asc' }, { effectiveFrom: 'desc' }],
    });
    const pending = await this.prisma.configurationVersion.groupBy({
      by: ['configurationId'],
      where: { status: 'PENDING', configurationId: { in: rows.map((r) => r.id) } },
      _count: { _all: true },
    });
    const pendingSet = new Set(pending.map((p) => p.configurationId));
    return rows.map((r) => ({ ...r, hasPending: pendingSet.has(r.id), sensitive: isConfigKey(r.key) ? !!CATALOG[r.key].sensitive : false }));
  }

  async history(configurationId: string) {
    const cfg = await this.prisma.platformConfiguration.findUnique({ where: { id: configurationId } });
    if (!cfg) throw new NotFoundException('Configuration not found');
    const versions = await this.prisma.configurationVersion.findMany({ where: { configurationId }, orderBy: { version: 'desc' } });
    const ids = [...new Set(versions.flatMap((v) => [v.changedByUserId, v.approvedByUserId]).filter((x): x is string => !!x))];
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    return {
      configuration: cfg,
      versions: versions.map((v) => ({
        ...v,
        changedBy: v.changedByUserId ? (nameOf.get(v.changedByUserId) ?? null) : null,
        approvedBy: v.approvedByUserId ? (nameOf.get(v.approvedByUserId) ?? null) : null,
      })),
    };
  }

  async pendingApprovals() {
    return this.prisma.configurationVersion.findMany({
      where: { status: 'PENDING' },
      include: { configuration: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  // ─────────────────────────── Changes ───────────────────────────

  private async validateScope(def: (typeof CATALOG)[ConfigKey], input: ProposeConfigInput, actor: AuthUser | null) {
    if (!def.scopes.includes(input.scopeType)) {
      throw new BadRequestException({ code: 'SCOPE_NOT_ALLOWED', message: `"${input.key}" cannot be set at ${input.scopeType} level. Allowed: ${def.scopes.join(', ')}.` });
    }
    if (input.scopeType === 'GLOBAL') {
      if (actor?.ownerId) throw new ForbiddenException('Only the platform can change global configuration.');
      if (input.scopeId) throw new BadRequestException('GLOBAL configuration cannot have a scopeId.');
      return null as string | null;
    }
    if (!input.scopeId) throw new BadRequestException(`scopeId is required for ${input.scopeType} configuration.`);
    // The scope target must exist and (for owner-bound actors) belong to the actor's owner.
    let ownerOfTarget: string | null = null;
    if (input.scopeType === 'OWNER') {
      const o = await this.prisma.busOwner.findUnique({ where: { id: input.scopeId } });
      if (!o) throw new BadRequestException('Unknown owner.');
      ownerOfTarget = o.id;
    } else if (input.scopeType === 'BUS') {
      const b = await this.prisma.bus.findUnique({ where: { id: input.scopeId } });
      if (!b) throw new BadRequestException('Unknown bus.');
      ownerOfTarget = b.ownerId;
    } else if (input.scopeType === 'TRIP') {
      const t = await this.prisma.trip.findUnique({ where: { id: input.scopeId } });
      if (!t) throw new BadRequestException('Unknown trip.');
      ownerOfTarget = t.ownerId;
    } else if (input.scopeType === 'ROUTE') {
      if (!(await this.prisma.route.findUnique({ where: { id: input.scopeId } }))) throw new BadRequestException('Unknown route.');
    }
    if (actor?.ownerId) {
      if (input.scopeType === 'ROUTE' || ownerOfTarget !== actor.ownerId) throw new ForbiddenException('You can only configure your own owner, buses and trips.');
      if (!def.ownerEditable) throw new ForbiddenException(`"${input.key}" can only be changed by the platform.`);
    }
    return input.scopeId;
  }

  /**
   * Create or change a configuration value. Sensitive keys produce a PENDING version that only takes effect
   * once approved by a second authorised user; other keys apply immediately. Always versioned and audited.
   */
  async propose(input: ProposeConfigInput, actor: AuthUser | null, configurationId?: string) {
    if (!isConfigKey(input.key)) throw new BadRequestException({ code: 'UNKNOWN_CONFIG_KEY', message: `Unknown configuration key "${input.key}".` });
    const def = CATALOG[input.key];
    if (!input.reason?.trim()) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'A reason is required for every configuration change.' });

    const scopeId = await this.validateScope(def, input, actor);
    const inherit = !!input.inherit;
    if (inherit && input.scopeType === 'GLOBAL') throw new BadRequestException('GLOBAL configuration cannot inherit.');

    let value: unknown = null;
    if (!inherit) {
      const parsed = def.schema.safeParse(input.value);
      if (!parsed.success) {
        throw new BadRequestException({ code: 'INVALID_CONFIG_VALUE', message: `Invalid value for "${input.key}".`, details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
      }
      value = parsed.data;
    }

    const effectiveFrom = input.effectiveFrom ?? new Date();
    if (input.effectiveTo && input.effectiveTo <= effectiveFrom) throw new BadRequestException('effectiveTo must be after effectiveFrom.');

    // Platform lock: cannot create overrides for a key whose GLOBAL value is locked.
    if (input.scopeType !== 'GLOBAL') {
      const global = (await this.rowsFor(input.key)).find((r) => r.scopeType === 'GLOBAL' && r.allowOverride === false);
      if (global) throw new ConflictException({ code: 'OVERRIDE_LOCKED', message: `"${input.key}" is locked at the global level and cannot be overridden.` });
    }

    const needsApproval = !!def.sensitive;

    const result = await this.prisma.$transaction(async (tx) => {
      let cfg: Row | null = null;
      if (configurationId) {
        cfg = await tx.platformConfiguration.findUnique({ where: { id: configurationId } });
        if (!cfg || cfg.key !== input.key || cfg.scopeType !== input.scopeType || cfg.scopeId !== scopeId) throw new NotFoundException('Configuration not found for this key and scope.');
      } else {
        const existing = await tx.platformConfiguration.findFirst({ where: { key: input.key, scopeType: input.scopeType, scopeId, effectiveFrom } });
        if (existing) throw new ConflictException('A configuration with the same key, scope and effective date already exists. Edit it instead.');
        cfg = await tx.platformConfiguration.create({
          data: { key: input.key, category: def.category, scopeType: input.scopeType, scopeId, effectiveFrom, value: Prisma.JsonNull, isActive: false, currentVersion: 0 },
        });
      }
      const last = await tx.configurationVersion.aggregate({ where: { configurationId: cfg.id }, _max: { version: true } });
      const version = (last._max.version ?? 0) + 1;
      const status: ApprovalStatus = needsApproval ? 'PENDING' : 'APPROVED';
      const ver = await tx.configurationVersion.create({
        data: {
          configurationId: cfg.id,
          version,
          value: inherit ? Prisma.JsonNull : (value as Prisma.InputJsonValue),
          inherit,
          allowOverride: input.allowOverride ?? null,
          isActive: input.isActive ?? true,
          effectiveFrom,
          effectiveTo: input.effectiveTo ?? null,
          status,
          reason: input.reason.trim(),
          changedByUserId: actor?.id ?? null,
          decidedAt: needsApproval ? null : new Date(),
          approvedByUserId: needsApproval ? null : (actor?.id ?? null),
        },
      });
      if (!needsApproval) await this.applyVersion(tx, cfg.id, ver);
      await this.audit.log({
        actor, action: needsApproval ? 'CONFIG_CHANGE_PROPOSED' : 'CONFIG_CHANGED', entityType: 'PlatformConfiguration', entityId: cfg.id,
        ownerId: input.scopeType === 'OWNER' ? scopeId : null, before: configurationId ? { value: cfg.value, currentVersion: cfg.currentVersion } : null,
        after: { key: input.key, scopeType: input.scopeType, scopeId, value, inherit, version, status, allowOverride: input.allowOverride }, reason: input.reason,
      }, tx);
      return { configurationId: cfg.id, version, status };
    });
    this.invalidate(input.key);
    return { ...result, requiresApproval: needsApproval };
  }

  private async applyVersion(tx: Prisma.TransactionClient, configurationId: string, ver: Prisma.ConfigurationVersionGetPayload<object>) {
    await tx.platformConfiguration.update({
      where: { id: configurationId },
      data: {
        value: ver.inherit ? Prisma.JsonNull : (ver.value as Prisma.InputJsonValue),
        inherit: ver.inherit,
        isActive: ver.isActive,
        effectiveFrom: ver.effectiveFrom,
        effectiveTo: ver.effectiveTo,
        currentVersion: ver.version,
        ...(ver.allowOverride !== null ? { allowOverride: ver.allowOverride } : {}),
      },
    });
  }

  /**
   * Whether the proposer of a sensitive change may also approve it. Fails closed: when the setting is missing the
   * answer is "no" (an independent approver is required) rather than a silently assumed business value.
   */
  async isSelfApprovalAllowed(): Promise<boolean> {
    try {
      return await this.get('security.allow_self_approval');
    } catch (e) {
      if (e instanceof ConfigurationMissingError) return false;
      throw e;
    }
  }

  /** Maker-checker rule shared by every approval workflow (configuration, pricing rules, expenses, settlements). */
  async assertIndependentApprover(proposerUserId: string | null | undefined, approverUserId: string, subject: string): Promise<void> {
    if (!proposerUserId || proposerUserId !== approverUserId) return;
    if (await this.isSelfApprovalAllowed()) return;
    throw new ForbiddenException({
      code: 'SELF_APPROVAL_FORBIDDEN',
      message: `A different authorised user must approve this ${subject}; you cannot approve a ${subject} you proposed.`,
    });
  }

  async decide(versionId: string, approve: boolean, actor: AuthUser, note?: string) {
    const ver = await this.prisma.configurationVersion.findUnique({ where: { id: versionId }, include: { configuration: true } });
    if (!ver) throw new NotFoundException('Version not found');
    if (ver.status !== 'PENDING') throw new ConflictException({ code: 'ALREADY_DECIDED', message: 'This change was already decided.' });
    if (approve) await this.assertIndependentApprover(ver.changedByUserId, actor.id, 'change');
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.configurationVersion.updateMany({
        where: { id: versionId, status: 'PENDING' },
        data: { status: approve ? 'APPROVED' : 'REJECTED', approvedByUserId: actor.id, decidedAt: new Date(), decisionNote: note ?? null },
      });
      if (res.count !== 1) throw new ConflictException('This change was already decided.');
      if (approve) await this.applyVersion(tx, ver.configurationId, { ...ver, status: 'APPROVED' });
      await this.audit.log({
        actor, action: approve ? 'CONFIG_CHANGE_APPROVED' : 'CONFIG_CHANGE_REJECTED', entityType: 'PlatformConfiguration', entityId: ver.configurationId,
        ownerId: ver.configuration.scopeType === 'OWNER' ? ver.configuration.scopeId : null,
        after: { key: ver.configuration.key, version: ver.version, value: ver.value }, reason: note ?? null,
      }, tx);
    });
    this.invalidate(ver.configuration.key);
    return { id: versionId, status: approve ? 'APPROVED' : 'REJECTED' };
  }

  async setActive(configurationId: string, isActive: boolean, reason: string, actor: AuthUser) {
    const cfg = await this.prisma.platformConfiguration.findUnique({ where: { id: configurationId } });
    if (!cfg) throw new NotFoundException('Configuration not found');
    if (!isConfigKey(cfg.key)) throw new BadRequestException('Unknown key');
    return this.propose({
      key: cfg.key, scopeType: cfg.scopeType as ConfigScopeName, scopeId: cfg.scopeId, value: cfg.value, inherit: cfg.inherit,
      isActive, effectiveFrom: cfg.effectiveFrom, effectiveTo: cfg.effectiveTo, reason,
    }, actor, cfg.id);
  }
}
