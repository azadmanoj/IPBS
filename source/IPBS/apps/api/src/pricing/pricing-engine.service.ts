import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AsyncLocalStorage } from 'node:async_hooks';
import { BusinessClock } from '../common/business-clock';
import { PrismaService } from '../prisma/prisma.service';
import { PricingContext, PricingEngineResult } from './pricing.types';
import { EvaluableRule, evaluateRules, usesHolidays } from './rule-evaluator';

const CACHE_MS = 5000;

export const ruleInclude = { conditions: true, actions: true } satisfies Prisma.PricingRuleInclude;
type RuleRow = Prisma.PricingRuleGetPayload<{ include: typeof ruleInclude }>;

export function toEvaluable(r: RuleRow): EvaluableRule {
  return {
    id: r.id, name: r.name, ownerId: r.ownerId, scopeType: r.scopeType, scopeId: r.scopeId, priority: r.priority, stackMode: r.stackMode,
    effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, createdAt: r.createdAt,
    conditions: r.conditions.map((c) => ({ field: c.field, operator: c.operator, value: c.value })),
    actions: r.actions.map((a) => ({ type: a.type, value: a.value.toNumber(), cap: a.cap ? a.cap.toNumber() : null, label: a.label })),
  };
}

/**
 * Evaluates configurable pricing rules for the seats of a trip (backend only, deterministic).
 * Only active + approved rules are used; the list is cached for a few seconds and dropped on every rule/holiday write.
 */
@Injectable()
export class PricingEngine {
  /** Lets the preview endpoint include draft rules (inactive/pending) for one evaluation without changing the contract. */
  private readonly simulation = new AsyncLocalStorage<{ ruleIds: string[] }>();
  private rulesCache: { at: number; rules: EvaluableRule[] } | null = null;
  private holidayCache: { at: number; dates: Set<string> } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  invalidate(): void {
    this.rulesCache = null;
    this.holidayCache = null;
  }

  /** Runs `fn` so that any `evaluate` inside it also considers the given rules regardless of status/active flag. */
  simulateWith<T>(ruleIds: string[], fn: () => Promise<T>): Promise<T> {
    return this.simulation.run({ ruleIds }, fn);
  }

  private async activeRules(): Promise<EvaluableRule[]> {
    if (this.rulesCache && Date.now() - this.rulesCache.at < CACHE_MS) return this.rulesCache.rules;
    const rows = await this.prisma.pricingRule.findMany({ where: { isActive: true, status: 'APPROVED' }, include: ruleInclude });
    const rules = rows.map(toEvaluable);
    this.rulesCache = { at: Date.now(), rules };
    return rules;
  }

  private async holidayDates(): Promise<Set<string>> {
    if (this.holidayCache && Date.now() - this.holidayCache.at < CACHE_MS) return this.holidayCache.dates;
    const rows = await this.prisma.holiday.findMany({ where: { isActive: true }, select: { date: true } });
    const dates = new Set(rows.map((h) => h.date.toISOString().slice(0, 10)));
    this.holidayCache = { at: Date.now(), dates };
    return dates;
  }

  async evaluate(ctx: PricingContext): Promise<PricingEngineResult> {
    let rules = await this.activeRules();
    const simulated = this.simulation.getStore()?.ruleIds;
    if (simulated?.length) {
      const known = new Set(rules.map((r) => r.id));
      const extra = await this.prisma.pricingRule.findMany({ where: { id: { in: simulated.filter((id) => !known.has(id)) } }, include: ruleInclude });
      // A simulated new version replaces the version it supersedes (otherwise both would be applied).
      const replaced = new Set(extra.map((r) => r.supersedesId).filter((x): x is string => !!x));
      rules = [...rules.filter((r) => !replaced.has(r.id)), ...extra.map(toEvaluable)];
    }
    const isHoliday = usesHolidays(rules) ? (await this.holidayDates()).has(BusinessClock.ymd(ctx.trip.departureTime, ctx.timezone)) : false;
    return evaluateRules(rules, ctx, isHoliday);
  }
}
