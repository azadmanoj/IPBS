import { EvaluableRule, RuleCondition, SCOPE_SPECIFICITY, normalizeCondition } from './rule-evaluator';
import type { ConditionField, ConditionOperator } from './rule-evaluator';

export type ConflictKind = 'AMBIGUOUS_ORDER' | 'SHADOWED' | 'DUPLICATE';

export interface RuleConflict {
  kind: ConflictKind;
  /** BLOCKING conflicts stop approval; WARNING ones are shown to the approver. */
  severity: 'BLOCKING' | 'WARNING';
  ruleIds: [string, string];
  message: string;
}

export type AnalysableRule = EvaluableRule & { name: string };

function windowsOverlap(a: AnalysableRule, b: AnalysableRule): boolean {
  const aFrom = a.effectiveFrom?.getTime() ?? -Infinity;
  const aTo = a.effectiveTo?.getTime() ?? Infinity;
  const bFrom = b.effectiveFrom?.getTime() ?? -Infinity;
  const bTo = b.effectiveTo?.getTime() ?? Infinity;
  return aFrom <= bTo && bFrom <= aTo;
}

/** Two rules can apply to the same trip unless they target different owners, or the same scope type with different targets. */
function scopesOverlap(a: AnalysableRule, b: AnalysableRule): boolean {
  if (a.ownerId && b.ownerId && a.ownerId !== b.ownerId) return false;
  if (a.scopeType === b.scopeType && a.scopeType !== 'GLOBAL' && a.scopeId !== b.scopeId) return false;
  return true;
}

type Norm = { field: ConditionField; operator: ConditionOperator; value: unknown };

function norm(c: RuleCondition): Norm | null {
  try {
    return { field: c.field, operator: c.operator, value: normalizeCondition(c.field, c.operator, c.value) };
  } catch {
    return null;
  }
}

/** Closed numeric interval a condition allows, or null when it is not numeric / unbounded in a way we can compare. */
function interval(n: Norm): [number, number] | null {
  const v = n.value;
  switch (n.operator) {
    case 'EQ': return typeof v === 'number' ? [v, v] : null;
    case 'GTE': return [v as number, Infinity];
    case 'LTE': return [-Infinity, v as number];
    case 'BETWEEN': return v && typeof v === 'object' && 'min' in (v as object) ? [(v as { min: number }).min, (v as { max: number }).max] : null;
    default: return null;
  }
}

/** The set of discrete values a condition allows (null = "anything except", or not a set). */
function allowedSet(n: Norm): Set<unknown> | null {
  if (n.operator === 'EQ') return new Set([n.value]);
  if (n.operator === 'IN') return new Set(n.value as unknown[]);
  return null;
}

/** True only when no seat/trip can satisfy both conditions (provable disjointness; unknown means "may overlap"). */
function disjoint(a: Norm, b: Norm): boolean {
  if (a.field !== b.field) return false;
  if (a.field === 'DATE_RANGE' && a.operator === 'BETWEEN' && b.operator === 'BETWEEN') {
    const x = a.value as { from: string; to: string };
    const y = b.value as { from: string; to: string };
    return x.to < y.from || y.to < x.from;
  }
  const sa = allowedSet(a);
  const sb = allowedSet(b);
  if (sa && sb) return ![...sa].some((v) => sb.has(v));
  if (sa && b.operator === 'NE') return sa.size === 1 && sa.has(b.value);
  if (sb && a.operator === 'NE') return sb.size === 1 && sb.has(a.value);
  if (sa && b.operator === 'NOT_IN') return [...sa].every((v) => (b.value as unknown[]).includes(v));
  if (sb && a.operator === 'NOT_IN') return [...sb].every((v) => (a.value as unknown[]).includes(v));
  const ia = interval(a);
  const ib = interval(b);
  if (ia && ib) return ia[1] < ib[0] || ib[1] < ia[0];
  return false;
}

function conditionsMayOverlap(a: AnalysableRule, b: AnalysableRule): boolean {
  const na = a.conditions.map(norm);
  const nb = b.conditions.map(norm);
  for (const x of na) for (const y of nb) if (x && y && disjoint(x, y)) return false;
  return true;
}

const PERCENT = new Set(['ADD_PERCENT', 'SUBTRACT_PERCENT', 'MULTIPLY']);
const AMOUNT = new Set(['ADD_AMOUNT', 'SUBTRACT_AMOUNT']);

/** Whether the result depends on which of the two rules runs first. */
function orderSensitive(a: AnalysableRule, b: AnalysableRule): boolean {
  if (a.stackMode === 'EXCLUSIVE' || b.stackMode === 'EXCLUSIVE') return true;
  const types = new Set([...a.actions, ...b.actions].map((x) => x.type));
  if (types.has('SET_PRICE')) return true;
  const hasPercent = [...types].some((t) => PERCENT.has(t));
  const hasAmount = [...types].some((t) => AMOUNT.has(t));
  return hasPercent && hasAmount;
}

const sameJson = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);

/** Pure analysis of one pair; `null` when the rules coexist unambiguously. */
export function compareRules(a: AnalysableRule, b: AnalysableRule): RuleConflict | null {
  if (a.id === b.id) return null;
  if (!scopesOverlap(a, b) || !windowsOverlap(a, b) || !conditionsMayOverlap(a, b)) return null;
  const ids: [string, string] = [a.id, b.id];

  const canon = (r: AnalysableRule) => ({
    s: [r.scopeType, r.scopeId ?? null, r.ownerId ?? null], p: r.priority, m: r.stackMode,
    c: r.conditions.map((c) => `${c.field}|${c.operator}|${JSON.stringify(c.value)}`).sort(),
    a: r.actions.map((x) => `${x.type}|${x.value}|${x.cap ?? ''}`).sort(),
  });
  if (sameJson(canon(a), canon(b)) && sameJson([a.effectiveFrom, a.effectiveTo], [b.effectiveFrom, b.effectiveTo])) {
    return { kind: 'DUPLICATE', severity: 'WARNING', ruleIds: ids, message: `"${a.name}" and "${b.name}" are identical, so the same adjustment would be applied twice.` };
  }

  if (a.priority === b.priority && SCOPE_SPECIFICITY[a.scopeType] === SCOPE_SPECIFICITY[b.scopeType] && orderSensitive(a, b)) {
    return {
      kind: 'AMBIGUOUS_ORDER', severity: 'BLOCKING', ruleIds: ids,
      message: `"${a.name}" and "${b.name}" can apply to the same fare with the same priority (${a.priority}) and scope level, and the result depends on which runs first. Give one of them a different priority.`,
    };
  }

  // An EXCLUSIVE rule without conditions cuts off every later rule it overlaps with.
  for (const [x, y] of [[a, b], [b, a]] as const) {
    const xFirst = x.priority < y.priority || (x.priority === y.priority && SCOPE_SPECIFICITY[x.scopeType] < SCOPE_SPECIFICITY[y.scopeType]);
    if (x.stackMode === 'EXCLUSIVE' && x.conditions.length === 0 && xFirst && y.priority > x.priority) {
      return { kind: 'SHADOWED', severity: 'WARNING', ruleIds: [y.id, x.id], message: `"${y.name}" will never apply where "${x.name}" (exclusive, no conditions, priority ${x.priority}) matches.` };
    }
  }
  return null;
}

/** Compares `candidate` with every other rule, or every pair when `candidate` is omitted. */
export function analyzeConflicts(rules: AnalysableRule[], candidate?: AnalysableRule): RuleConflict[] {
  const out: RuleConflict[] = [];
  if (candidate) {
    for (const r of rules) {
      const c = compareRules(candidate, r);
      if (c) out.push(c);
    }
    return out;
  }
  for (let i = 0; i < rules.length; i++) for (let j = i + 1; j < rules.length; j++) {
    const c = compareRules(rules[i], rules[j]);
    if (c) out.push(c);
  }
  return out;
}
