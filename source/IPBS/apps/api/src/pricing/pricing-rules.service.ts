import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ApprovalStatus, ConfigScope, Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { PricingEngine, ruleInclude, toEvaluable } from './pricing-engine.service';
import { analyzeConflicts, type RuleConflict } from './rule-conflicts';
import { CreatePricingRuleDto, ListPricingRulesQuery, RuleActionDto, RuleConditionDto, UpdatePricingRuleDto } from './pricing.dto';
import { normalizeAction, normalizeCondition } from './rule-evaluator';
import type { ActionType, ConditionField, ConditionOperator } from './rule-evaluator';

type RuleRow = Prisma.PricingRuleGetPayload<{ include: typeof ruleInclude }>;

const OWNER_ALLOWED_SCOPES: ConfigScope[] = ['OWNER', 'BUS', 'TRIP'];

export function presentRule(r: RuleRow) {
  return {
    ...r,
    conditions: r.conditions.map((c) => ({ id: c.id, field: c.field, operator: c.operator, value: c.value })),
    actions: r.actions.map((a) => ({ id: a.id, type: a.type, value: a.value.toNumber(), cap: a.cap ? a.cap.toNumber() : null, label: a.label })),
  };
}

function auditShape(r: ReturnType<typeof presentRule>) {
  const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = r;
  return { ...rest, conditions: r.conditions.map(({ field, operator, value }) => ({ field, operator, value })), actions: r.actions.map(({ id: _a, ...a }) => a) };
}

@Injectable()
export class PricingRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigEngine,
    private readonly audit: AuditService,
    private readonly engine: PricingEngine,
  ) {}

  // ───────────────────────── Authorisation ─────────────────────────

  /**
   * Platform users need `pricing.manage`. Owner users need `pricing.owner.manage` AND the platform must have switched
   * `pricing.owners_can_manage_rules` on for their owner. `pricing.view` never grants write access.
   */
  private async assertCanWrite(user: AuthUser): Promise<void> {
    const deny = (message: string, code = 'FORBIDDEN') => new ForbiddenException({ code, message });
    if (user.ownerId) {
      if (!user.permissions.includes('pricing.owner.manage')) throw deny('You do not have permission to manage pricing rules.');
      const allowed = await this.config.get('pricing.owners_can_manage_rules', { ownerId: user.ownerId }).catch(() => false);
      if (!allowed) throw deny('Pricing rule management is not enabled for your account.', 'OWNER_RULE_MANAGEMENT_DISABLED');
      return;
    }
    if (user.scope === 'OWNER') throw deny('Your account is not linked to an owner.');
    if (!user.permissions.includes('pricing.manage')) throw deny('You do not have permission to manage pricing rules.');
  }

  private async load(id: string): Promise<RuleRow> {
    const rule = await this.prisma.pricingRule.findUnique({ where: { id }, include: ruleInclude });
    if (!rule) throw new NotFoundException('Pricing rule not found.');
    return rule;
  }

  // ───────────────────────── Validation ─────────────────────────

  private invalid(message: string, details?: unknown): never {
    throw new BadRequestException({ code: 'INVALID_PRICING_RULE', message, details });
  }

  private normalizeConditions(conditions: RuleConditionDto[]) {
    const errors: string[] = [];
    const out = conditions.map((c, i) => {
      try {
        return { field: c.field, operator: c.operator, value: normalizeCondition(c.field as ConditionField, c.operator as ConditionOperator, c.value) as Prisma.InputJsonValue };
      } catch (e) {
        errors.push(`conditions[${i}]: ${(e as Error).message}`);
        return null;
      }
    });
    if (errors.length) this.invalid('One or more conditions are invalid.', errors);
    return out as Array<{ field: ConditionField; operator: ConditionOperator; value: Prisma.InputJsonValue }>;
  }

  private normalizeActions(actions: RuleActionDto[]) {
    const errors: string[] = [];
    const out = actions.map((a, i) => {
      try {
        const n = normalizeAction(a.type as ActionType, a.value, a.cap);
        return { type: a.type, value: n.value, cap: n.cap, label: a.label ?? null };
      } catch (e) {
        errors.push(`actions[${i}]: ${(e as Error).message}`);
        return null;
      }
    });
    if (errors.length) this.invalid('One or more actions are invalid.', errors);
    return out as Array<{ type: ActionType; value: number; cap: number | null; label: string | null }>;
  }

  /** Validates scope target and ownership; returns the owner the rule is bound to (null = platform rule). */
  private async resolveScope(user: AuthUser, scopeType: ConfigScope, scopeId: string | null, requestedOwnerId: string | null): Promise<string | null> {
    const isOwnerUser = !!user.ownerId;
    if (isOwnerUser) {
      if (!OWNER_ALLOWED_SCOPES.includes(scopeType)) {
        throw new ForbiddenException({ code: 'SCOPE_NOT_ALLOWED', message: 'Owners can only create rules scoped to their own owner, buses or trips.' });
      }
      if (requestedOwnerId && requestedOwnerId !== user.ownerId) throw new ForbiddenException({ code: 'OWNER_ISOLATION', message: 'You can only manage your own rules.' });
    }
    if (scopeType === 'GLOBAL') {
      if (scopeId) this.invalid('GLOBAL rules cannot have a scopeId.');
    } else if (!scopeId) {
      this.invalid(`scopeId is required for ${scopeType} rules.`);
    }

    let target: string | null | undefined;
    if (scopeType === 'OWNER') {
      if (!(await this.prisma.busOwner.findUnique({ where: { id: scopeId! }, select: { id: true } }))) this.invalid('Unknown owner.');
      target = scopeId;
    } else if (scopeType === 'BUS') {
      target = (await this.prisma.bus.findUnique({ where: { id: scopeId! }, select: { ownerId: true } }))?.ownerId;
      if (!target) this.invalid('Unknown bus.');
    } else if (scopeType === 'TRIP') {
      target = (await this.prisma.trip.findUnique({ where: { id: scopeId! }, select: { ownerId: true } }))?.ownerId;
      if (!target) this.invalid('Unknown trip.');
    } else if (scopeType === 'ROUTE') {
      if (!(await this.prisma.route.findUnique({ where: { id: scopeId! }, select: { id: true } }))) this.invalid('Unknown route.');
    }

    if (isOwnerUser) {
      if (target !== user.ownerId) throw new ForbiddenException({ code: 'OWNER_ISOLATION', message: 'You can only target your own owner, buses and trips.' });
      return user.ownerId;
    }
    if (requestedOwnerId && !(await this.prisma.busOwner.findUnique({ where: { id: requestedOwnerId }, select: { id: true } }))) this.invalid('Unknown owner.');
    if (requestedOwnerId && target && target !== requestedOwnerId) this.invalid('The scope target does not belong to the given owner.');
    return requestedOwnerId ?? null;
  }

  private checkWindow(from?: Date | null, to?: Date | null) {
    if (from && to && to <= from) this.invalid('effectiveTo must be after effectiveFrom.');
  }

  // ───────────────────────── Queries ─────────────────────────

  async list(user: AuthUser, q: ListPricingRulesQuery) {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const owner = ownerFilter(user, q.ownerId);
    const where: Prisma.PricingRuleWhereInput = {
      ...(owner ? { ownerId: owner } : q.platformOnly ? { ownerId: null } : {}),
      ...(q.scopeType ? { scopeType: q.scopeType } : {}),
      ...(q.scopeId ? { scopeId: q.scopeId } : {}),
      ...(q.isActive !== undefined ? { isActive: q.isActive } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {}),
      ...(q.includeSuperseded ? {} : { supersededAt: null }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.pricingRule.findMany({ where, include: ruleInclude, orderBy: [{ priority: 'asc' }, { createdAt: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.pricingRule.count({ where }),
    ]);
    return paginate(rows.map(presentRule), total, page, pageSize);
  }

  async get(user: AuthUser, id: string) {
    const rule = await this.load(id);
    assertOwnerAccess(user, rule.ownerId);
    return presentRule(rule);
  }

  // ───────────────────────── Commands ─────────────────────────

  async create(user: AuthUser, dto: CreatePricingRuleDto) {
    await this.assertCanWrite(user);
    const scopeType = (dto.scopeType ?? 'GLOBAL') as ConfigScope;
    const ownerId = await this.resolveScope(user, scopeType, dto.scopeId ?? null, dto.ownerId ?? null);
    this.checkWindow(dto.effectiveFrom, dto.effectiveTo);
    const conditions = this.normalizeConditions(dto.conditions ?? []);
    const actions = this.normalizeActions(dto.actions);
    // Owner rules always need approval. Platform rules do too unless the proposer may approve their own changes.
    const independent = !(await this.config.isSelfApprovalAllowed());
    if (!user.ownerId && independent && dto.status === 'APPROVED') {
      throw new ForbiddenException({ code: 'SELF_APPROVAL_FORBIDDEN', message: 'Pricing rules need an independent approver; they cannot be created as already approved.' });
    }
    const status: ApprovalStatus = user.ownerId || independent ? 'PENDING' : (dto.status ?? 'APPROVED');

    const created = await this.prisma.$transaction(async (tx) => {
      const rule = await tx.pricingRule.create({
        data: {
          name: dto.name.trim(), description: dto.description ?? null, ownerId, scopeType, scopeId: dto.scopeId ?? null,
          priority: dto.priority ?? 100, stackMode: dto.stackMode ?? 'STACK', isActive: dto.isActive ?? true, status,
          effectiveFrom: dto.effectiveFrom ?? null, effectiveTo: dto.effectiveTo ?? null,
          createdByUserId: user.id, approvedByUserId: status === 'APPROVED' ? user.id : null,
          conditions: { create: conditions }, actions: { create: actions },
        },
        include: ruleInclude,
      });
      await this.audit.log({ actor: user, action: 'PRICING_RULE_CREATED', entityType: 'PricingRule', entityId: rule.id, ownerId: rule.ownerId, after: auditShape(presentRule(rule)), reason: dto.reason }, tx);
      return rule;
    });
    this.engine.invalidate();
    return presentRule(created);
  }

  async update(user: AuthUser, id: string, dto: UpdatePricingRuleDto) {
    await this.assertCanWrite(user);
    const before = await this.load(id);
    assertOwnerAccess(user, before.ownerId);

    const scopeType = (dto.scopeType ?? before.scopeType) as ConfigScope;
    const scopeId = dto.scopeType ? (dto.scopeId ?? null) : (dto.scopeId ?? before.scopeId);
    const scopeChanged = scopeType !== before.scopeType || scopeId !== before.scopeId;
    const ownerId = scopeChanged ? await this.resolveScope(user, scopeType, scopeId, before.ownerId) : before.ownerId;
    this.checkWindow(dto.effectiveFrom ?? before.effectiveFrom, dto.effectiveTo ?? before.effectiveTo);
    const conditions = dto.conditions ? this.normalizeConditions(dto.conditions) : null;
    const actions = dto.actions ? this.normalizeActions(dto.actions) : null;
    // Any change by an owner user sends the rule back for approval; so does a change to what the rule does when
    // independent approval is required (renaming or re-describing a rule does not).
    const changesPricing = !!(conditions || actions || scopeChanged || dto.priority !== undefined || dto.stackMode !== undefined || dto.effectiveFrom !== undefined || dto.effectiveTo !== undefined);
    const resubmit = !!user.ownerId || (changesPricing && !(await this.config.isSelfApprovalAllowed()));

    if (before.supersededAt) throw new ConflictException({ code: 'RULE_SUPERSEDED', message: 'This version was replaced by a newer one. Edit the current version instead.' });
    if (resubmit && before.status === 'APPROVED') {
      // The approved terms stay live until the platform approves the change, and are never overwritten.
      if (await this.prisma.pricingRule.findFirst({ where: { supersedesId: id, status: 'PENDING' }, select: { id: true } })) {
        throw new ConflictException({ code: 'NEWER_VERSION_PENDING', message: 'A newer version of this rule is already waiting for approval.' });
      }
      const next = await this.prisma.$transaction(async (tx) => {
        const rule = await tx.pricingRule.create({
          data: {
            name: dto.name?.trim() ?? before.name, description: dto.description ?? before.description, ownerId, scopeType, scopeId,
            priority: dto.priority ?? before.priority, stackMode: dto.stackMode ?? before.stackMode, isActive: before.isActive, status: 'PENDING',
            effectiveFrom: dto.effectiveFrom !== undefined ? dto.effectiveFrom : before.effectiveFrom, effectiveTo: dto.effectiveTo !== undefined ? dto.effectiveTo : before.effectiveTo,
            createdByUserId: user.id, version: before.version + 1, rootRuleId: before.rootRuleId ?? before.id, supersedesId: before.id,
            conditions: { create: conditions ?? before.conditions.map((c) => ({ field: c.field, operator: c.operator, value: c.value as Prisma.InputJsonValue })) },
            actions: { create: actions ?? before.actions.map((a) => ({ type: a.type, value: a.value.toNumber(), cap: a.cap ? a.cap.toNumber() : null, label: a.label })) },
          },
          include: ruleInclude,
        });
        await this.audit.log({
          actor: user, action: 'PRICING_RULE_VERSIONED', entityType: 'PricingRule', entityId: rule.id, ownerId: rule.ownerId,
          before: auditShape(presentRule(before)), after: { ...auditShape(presentRule(rule)), supersedes: id }, reason: dto.reason,
        }, tx);
        return rule;
      });
      this.engine.invalidate();
      return presentRule(next);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (conditions) await tx.pricingRuleCondition.deleteMany({ where: { ruleId: id } });
      if (actions) await tx.pricingRuleAction.deleteMany({ where: { ruleId: id } });
      const rule = await tx.pricingRule.update({
        where: { id },
        data: {
          name: dto.name?.trim(), description: dto.description, ownerId, scopeType, scopeId, priority: dto.priority, stackMode: dto.stackMode,
          effectiveFrom: dto.effectiveFrom, effectiveTo: dto.effectiveTo,
          // The last person to change a rule is its proposer for maker-checker purposes (the original creation stays in the audit log).
          ...(resubmit ? { status: 'PENDING' as const, approvedByUserId: null, createdByUserId: user.id } : {}),
          ...(conditions ? { conditions: { create: conditions } } : {}),
          ...(actions ? { actions: { create: actions } } : {}),
        },
        include: ruleInclude,
      });
      await this.audit.log({
        actor: user, action: 'PRICING_RULE_UPDATED', entityType: 'PricingRule', entityId: id, ownerId: rule.ownerId,
        before: auditShape(presentRule(before)), after: auditShape(presentRule(rule)), reason: dto.reason,
      }, tx);
      return rule;
    });
    this.engine.invalidate();
    return presentRule(updated);
  }

  private async setActive(user: AuthUser, id: string, isActive: boolean, reason: string, action: string) {
    await this.assertCanWrite(user);
    const before = await this.load(id);
    assertOwnerAccess(user, before.ownerId);
    await this.prisma.$transaction(async (tx) => {
      await tx.pricingRule.update({ where: { id }, data: { isActive } });
      await this.audit.log({ actor: user, action, entityType: 'PricingRule', entityId: id, ownerId: before.ownerId, before: { isActive: before.isActive }, after: { isActive }, reason }, tx);
    });
    this.engine.invalidate();
    return presentRule(await this.load(id));
  }

  activate(user: AuthUser, id: string, reason: string) {
    return this.setActive(user, id, true, reason, 'PRICING_RULE_ACTIVATED');
  }

  deactivate(user: AuthUser, id: string, reason: string) {
    return this.setActive(user, id, false, reason, 'PRICING_RULE_DEACTIVATED');
  }

  /** Soft delete: the rule is kept for audit and historical snapshots but never evaluated again. */
  async remove(user: AuthUser, id: string, reason: string) {
    await this.assertCanWrite(user);
    const before = await this.load(id);
    assertOwnerAccess(user, before.ownerId);
    await this.prisma.$transaction(async (tx) => {
      await tx.pricingRule.update({ where: { id }, data: { isActive: false } });
      await this.audit.log({ actor: user, action: 'PRICING_RULE_DELETED', entityType: 'PricingRule', entityId: id, ownerId: before.ownerId, before: auditShape(presentRule(before)), after: { isActive: false }, reason }, tx);
    });
    this.engine.invalidate();
    return { id, deleted: true, isActive: false };
  }

  async decide(user: AuthUser, id: string, approve: boolean, reason: string) {
    if (user.ownerId) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only platform users can approve pricing rules.' });
    const rule = await this.load(id);
    if (rule.status !== 'PENDING') throw new ConflictException({ code: 'ALREADY_DECIDED', message: `This rule is already ${rule.status.toLowerCase()}.` });
    if (approve) {
      await this.config.assertIndependentApprover(rule.createdByUserId, user.id, 'pricing rule');
      const blocking = (await this.conflictsFor(rule)).filter((c) => c.severity === 'BLOCKING');
      if (blocking.length) {
        throw new ConflictException({ code: 'PRICING_RULE_CONFLICT', message: blocking[0].message, details: { conflicts: blocking } });
      }
    }
    const status: ApprovalStatus = approve ? 'APPROVED' : 'REJECTED';
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.pricingRule.updateMany({ where: { id, status: 'PENDING' }, data: { status, approvedByUserId: user.id } });
      if (res.count !== 1) throw new ConflictException({ code: 'ALREADY_DECIDED', message: 'This rule was already decided.' });
      if (approve && rule.supersedesId) {
        // The new version takes over at its own start (immediately when none): the old one stops just before, and is kept for history.
        const now = new Date();
        const start = rule.effectiveFrom && rule.effectiveFrom > now ? rule.effectiveFrom : now;
        const prev = await tx.pricingRule.findUnique({ where: { id: rule.supersedesId }, select: { effectiveTo: true } });
        const stop = new Date(start.getTime() - 1);
        await tx.pricingRule.update({ where: { id: rule.supersedesId }, data: { supersededAt: now, effectiveTo: prev?.effectiveTo && prev.effectiveTo < stop ? prev.effectiveTo : stop } });
      }
      await this.audit.log({
        actor: user, action: approve ? 'PRICING_RULE_APPROVED' : 'PRICING_RULE_REJECTED', entityType: 'PricingRule', entityId: id, ownerId: rule.ownerId,
        before: { status: rule.status }, after: { status }, reason,
      }, tx);
    });
    this.engine.invalidate();
    return presentRule(await this.load(id));
  }

  // ───────────────────────── Versions & conflicts ─────────────────────────

  /** Every version of the lineage this rule belongs to, oldest first. */
  async versions(user: AuthUser, id: string) {
    const rule = await this.load(id);
    assertOwnerAccess(user, rule.ownerId);
    const root = rule.rootRuleId ?? rule.id;
    const rows = await this.prisma.pricingRule.findMany({ where: { OR: [{ id: root }, { rootRuleId: root }] }, include: ruleInclude, orderBy: { version: 'asc' } });
    return rows.map(presentRule);
  }

  /** Rules that are live (or will be) next to `rule`, excluding the version it replaces. */
  private async conflictsFor(rule: RuleRow): Promise<RuleConflict[]> {
    const others = await this.prisma.pricingRule.findMany({
      where: { id: { not: rule.id }, isActive: true, status: 'APPROVED', supersededAt: null, ...(rule.supersedesId ? { id: { notIn: [rule.id, rule.supersedesId] } } : {}) },
      include: ruleInclude,
    });
    return analyzeConflicts(others.map(toEvaluable), toEvaluable(rule));
  }

  /** Conflicts of one rule against the live rule set, or every conflict inside the live set (platform users only for the latter). */
  async conflicts(user: AuthUser, id?: string) {
    if (id) {
      const rule = await this.load(id);
      assertOwnerAccess(user, rule.ownerId);
      return { conflicts: await this.conflictsFor(rule) };
    }
    const owner = ownerFilter(user, undefined);
    const rows = await this.prisma.pricingRule.findMany({
      where: { isActive: true, status: 'APPROVED', supersededAt: null, ...(owner ? { OR: [{ ownerId: owner }, { ownerId: null }] } : {}) },
      include: ruleInclude,
    });
    return { conflicts: analyzeConflicts(rows.map(toEvaluable)) };
  }
}
