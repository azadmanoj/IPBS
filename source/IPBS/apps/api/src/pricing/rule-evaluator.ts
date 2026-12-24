import { BusinessClock } from '../common/business-clock';
import { fromPaise, toPaise } from '../common/utils';
import { AppliedAdjustment, PricedSeat, PricingContext, PricingEngineResult, PricingSeatInput } from './pricing.types';

export type ConditionField =
  | 'DAY_OF_WEEK' | 'IS_WEEKEND' | 'IS_HOLIDAY' | 'DATE_RANGE' | 'ADVANCE_DAYS' | 'OCCUPANCY_PERCENT' | 'SEAT_TYPE' | 'DECK'
  | 'SEAT_CATEGORY' | 'BUS_TYPE' | 'IS_AC' | 'ROUTE_ID' | 'BOARDING_POINT_ID' | 'DROPPING_POINT_ID' | 'DEPARTURE_HOUR' | 'SEAT_COUNT';
export type ConditionOperator = 'EQ' | 'NE' | 'IN' | 'NOT_IN' | 'GTE' | 'LTE' | 'BETWEEN';
export type ActionType = 'ADD_PERCENT' | 'SUBTRACT_PERCENT' | 'ADD_AMOUNT' | 'SUBTRACT_AMOUNT' | 'SET_PRICE' | 'MULTIPLY';
export type RuleScope = 'GLOBAL' | 'OWNER' | 'ROUTE' | 'BUS' | 'TRIP';

export interface RuleCondition {
  field: ConditionField;
  operator: ConditionOperator;
  value: unknown;
}

export interface RuleAction {
  type: ActionType;
  value: number;
  /** Absolute cap (currency units) on the change this action may make to one seat's price. */
  cap?: number | null;
  label?: string | null;
}

export interface EvaluableRule {
  id: string;
  name: string;
  ownerId: string | null;
  scopeType: RuleScope;
  scopeId: string | null;
  priority: number;
  stackMode: 'STACK' | 'EXCLUSIVE';
  effectiveFrom?: Date | null;
  effectiveTo?: Date | null;
  createdAt?: Date;
  conditions: RuleCondition[];
  actions: RuleAction[];
}

/** Facts that do not depend on the seat. */
export interface TripFacts {
  weekday: number;
  departureDate: string;
  departureHour: number;
  isHoliday: boolean;
  advanceDays: number;
  occupancyPercent: number;
  seatCount: number;
  busType: string;
  isAc: boolean;
  routeId: string;
  boardingPointId: string | null;
  droppingPointId: string | null;
}

// ───────────────────────── Condition vocabulary & validation ─────────────────────────

type Kind = 'enum' | 'bool' | 'weekday' | 'number' | 'hour' | 'id' | 'text' | 'dateRange';

const SEAT_TYPES = ['SEATER', 'SLEEPER_SINGLE', 'SLEEPER_DOUBLE'];
const DECKS = ['LOWER', 'UPPER'];
const BUS_TYPES = ['SEATER', 'SLEEPER', 'SEATER_SLEEPER'];

const SET_OPS: ConditionOperator[] = ['EQ', 'NE', 'IN', 'NOT_IN'];
const NUM_OPS: ConditionOperator[] = ['EQ', 'NE', 'GTE', 'LTE', 'BETWEEN'];

interface FieldSpec {
  kind: Kind;
  ops: ConditionOperator[];
  values?: string[];
}

export const CONDITION_SPECS: Record<ConditionField, FieldSpec> = {
  DAY_OF_WEEK: { kind: 'weekday', ops: SET_OPS },
  IS_WEEKEND: { kind: 'bool', ops: ['EQ', 'NE'] },
  IS_HOLIDAY: { kind: 'bool', ops: ['EQ', 'NE'] },
  DATE_RANGE: { kind: 'dateRange', ops: ['BETWEEN'] },
  ADVANCE_DAYS: { kind: 'number', ops: NUM_OPS },
  OCCUPANCY_PERCENT: { kind: 'number', ops: NUM_OPS },
  SEAT_TYPE: { kind: 'enum', ops: SET_OPS, values: SEAT_TYPES },
  DECK: { kind: 'enum', ops: SET_OPS, values: DECKS },
  SEAT_CATEGORY: { kind: 'text', ops: SET_OPS },
  BUS_TYPE: { kind: 'enum', ops: SET_OPS, values: BUS_TYPES },
  IS_AC: { kind: 'bool', ops: ['EQ', 'NE'] },
  ROUTE_ID: { kind: 'id', ops: SET_OPS },
  BOARDING_POINT_ID: { kind: 'id', ops: SET_OPS },
  DROPPING_POINT_ID: { kind: 'id', ops: SET_OPS },
  DEPARTURE_HOUR: { kind: 'hour', ops: [...NUM_OPS, 'IN', 'NOT_IN'] },
  SEAT_COUNT: { kind: 'number', ops: NUM_OPS },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

export function isValidYmd(s: unknown): s is string {
  if (typeof s !== 'string' || !YMD.test(s)) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Validates one condition and returns its normalized `value`; throws `Error` with a human message when invalid. */
export function normalizeCondition(field: ConditionField, operator: ConditionOperator, value: unknown): unknown {
  const spec = CONDITION_SPECS[field];
  if (!spec) throw new Error(`Unknown condition field "${field}".`);
  if (!spec.ops.includes(operator)) throw new Error(`${field} does not support operator ${operator} (use ${spec.ops.join(', ')}).`);

  const scalar = (v: unknown): string | number | boolean => {
    switch (spec.kind) {
      case 'bool':
        if (typeof v !== 'boolean') throw new Error(`${field} value must be true or false.`);
        return v;
      case 'weekday':
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 6) throw new Error(`${field} value must be an integer 0 (Sunday) to 6 (Saturday).`);
        return v;
      case 'hour':
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 23) throw new Error(`${field} value must be an integer hour 0-23.`);
        return v;
      case 'number':
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`${field} value must be a non-negative number.`);
        if (field === 'OCCUPANCY_PERCENT' && v > 100) throw new Error('OCCUPANCY_PERCENT value must be between 0 and 100.');
        return v;
      case 'enum':
        if (typeof v !== 'string' || !spec.values!.includes(v)) throw new Error(`${field} value must be one of ${spec.values!.join(', ')}.`);
        return v;
      case 'id':
        if (typeof v !== 'string' || !UUID.test(v)) throw new Error(`${field} value must be a UUID.`);
        return v;
      case 'text':
        if (typeof v !== 'string' || !v.trim() || v.length > 60) throw new Error(`${field} value must be a non-empty string (max 60 chars).`);
        return v.trim();
      default:
        throw new Error(`${field} has an unsupported value type.`);
    }
  };

  if (operator === 'BETWEEN') {
    if (spec.kind === 'dateRange') {
      const from = Array.isArray(value) ? value[0] : isObj(value) ? value.from : undefined;
      const to = Array.isArray(value) ? value[1] : isObj(value) ? value.to : undefined;
      if (!isValidYmd(from) || !isValidYmd(to)) throw new Error('DATE_RANGE value must be {"from":"YYYY-MM-DD","to":"YYYY-MM-DD"}.');
      if (from > to) throw new Error('DATE_RANGE "from" must not be after "to".');
      return { from, to };
    }
    const min = Array.isArray(value) ? value[0] : isObj(value) ? value.min : undefined;
    const max = Array.isArray(value) ? value[1] : isObj(value) ? value.max : undefined;
    if (min === undefined || max === undefined) throw new Error(`${field} BETWEEN value must be {"min":n,"max":n}.`);
    const lo = scalar(min) as number;
    const hi = scalar(max) as number;
    if (lo > hi) throw new Error(`${field} BETWEEN "min" must not be greater than "max".`);
    return { min: lo, max: hi };
  }
  if (operator === 'IN' || operator === 'NOT_IN') {
    if (!Array.isArray(value) || !value.length || value.length > 50) throw new Error(`${field} ${operator} value must be a non-empty array (max 50).`);
    return [...new Set(value.map(scalar))];
  }
  return scalar(value);
}

export function normalizeAction(type: ActionType, value: number, cap?: number | null): { value: number; cap: number | null } {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`${type} value must be a non-negative number.`);
  if (type === 'SUBTRACT_PERCENT' && value > 100) throw new Error('SUBTRACT_PERCENT value cannot exceed 100.');
  if ((type === 'ADD_PERCENT' || type === 'MULTIPLY') && value > 1000) throw new Error(`${type} value is too large.`);
  if (value > 10_000_000) throw new Error(`${type} value is too large.`);
  if (cap !== null && cap !== undefined && (typeof cap !== 'number' || !Number.isFinite(cap) || cap < 0)) throw new Error('cap must be a non-negative number.');
  return { value, cap: cap ?? null };
}

// ───────────────────────── Matching ─────────────────────────

const DAY_MS = 86_400_000;
const dayNumber = (ymd: string) => Math.round(Date.parse(`${ymd}T00:00:00.000Z`) / DAY_MS);

export function buildTripFacts(ctx: PricingContext, isHoliday: boolean): TripFacts {
  const departureDate = BusinessClock.ymd(ctx.trip.departureTime, ctx.timezone);
  return {
    weekday: new Date(`${departureDate}T00:00:00.000Z`).getUTCDay(),
    departureDate,
    departureHour: BusinessClock.hour(ctx.trip.departureTime, ctx.timezone),
    isHoliday,
    // Whole calendar days (business timezone) between booking and departure; deterministic regardless of time of day.
    advanceDays: dayNumber(departureDate) - dayNumber(BusinessClock.ymd(ctx.at, ctx.timezone)),
    occupancyPercent: ctx.occupancyPercent,
    seatCount: ctx.seats.length,
    busType: ctx.trip.busType,
    isAc: ctx.trip.isAc,
    routeId: ctx.trip.routeId,
    boardingPointId: ctx.boardingPointId ?? null,
    droppingPointId: ctx.droppingPointId ?? null,
  };
}

function actualFor(field: ConditionField, facts: TripFacts, seat: PricingSeatInput): string | number | boolean | null {
  switch (field) {
    case 'DAY_OF_WEEK': return facts.weekday;
    case 'IS_WEEKEND': return facts.weekday === 0 || facts.weekday === 6;
    case 'IS_HOLIDAY': return facts.isHoliday;
    case 'DATE_RANGE': return facts.departureDate;
    case 'ADVANCE_DAYS': return facts.advanceDays;
    case 'OCCUPANCY_PERCENT': return facts.occupancyPercent;
    case 'SEAT_TYPE': return seat.seatType;
    case 'DECK': return seat.deck;
    case 'SEAT_CATEGORY': return seat.category;
    case 'BUS_TYPE': return facts.busType;
    case 'IS_AC': return facts.isAc;
    case 'ROUTE_ID': return facts.routeId;
    case 'BOARDING_POINT_ID': return facts.boardingPointId;
    case 'DROPPING_POINT_ID': return facts.droppingPointId;
    case 'DEPARTURE_HOUR': return facts.departureHour;
    case 'SEAT_COUNT': return facts.seatCount;
  }
}

/** True when `facts`/`seat` satisfy the condition. Malformed stored values never match (fail closed). */
export function matchesCondition(cond: RuleCondition, facts: TripFacts, seat: PricingSeatInput): boolean {
  let value: unknown;
  try {
    value = normalizeCondition(cond.field, cond.operator, cond.value);
  } catch {
    return false;
  }
  const actual = actualFor(cond.field, facts, seat);
  switch (cond.operator) {
    case 'EQ': return actual !== null && actual === value;
    case 'NE': return actual !== value;
    case 'IN': return actual !== null && (value as unknown[]).includes(actual);
    case 'NOT_IN': return actual === null || !(value as unknown[]).includes(actual);
    case 'GTE': return typeof actual === 'number' && actual >= (value as number);
    case 'LTE': return typeof actual === 'number' && actual <= (value as number);
    case 'BETWEEN': {
      if (cond.field === 'DATE_RANGE') {
        const { from, to } = value as { from: string; to: string };
        return (actual as string) >= from && (actual as string) <= to;
      }
      const { min, max } = value as { min: number; max: number };
      return typeof actual === 'number' && actual >= min && actual <= max;
    }
  }
}

export function ruleInScope(rule: Pick<EvaluableRule, 'ownerId' | 'scopeType' | 'scopeId'>, trip: PricingContext['trip']): boolean {
  if (rule.ownerId && rule.ownerId !== trip.ownerId) return false;
  switch (rule.scopeType) {
    case 'GLOBAL': return true;
    case 'OWNER': return rule.scopeId === trip.ownerId;
    case 'ROUTE': return rule.scopeId === trip.routeId;
    case 'BUS': return rule.scopeId === trip.busId;
    case 'TRIP': return rule.scopeId === trip.id;
  }
}

export function ruleIsEffective(rule: Pick<EvaluableRule, 'effectiveFrom' | 'effectiveTo'>, at: Date): boolean {
  return (!rule.effectiveFrom || rule.effectiveFrom <= at) && (!rule.effectiveTo || rule.effectiveTo >= at);
}

export function usesHolidays(rules: EvaluableRule[]): boolean {
  return rules.some((r) => r.conditions.some((c) => c.field === 'IS_HOLIDAY'));
}

// ───────────────────────── Actions ─────────────────────────

const roundHalfAway = (n: number) => Math.sign(n) * Math.round(Math.abs(Number(n.toFixed(6))));

/** Applies one action to a price (integer minor units). Returns the new price (never below 0) and the signed change. */
export function applyAction(pricePaise: number, action: RuleAction): { price: number; delta: number } {
  const v = Number(action.value);
  let delta: number;
  switch (action.type) {
    case 'ADD_PERCENT': delta = roundHalfAway((pricePaise * v) / 100); break;
    case 'SUBTRACT_PERCENT': delta = -roundHalfAway((pricePaise * v) / 100); break;
    case 'ADD_AMOUNT': delta = toPaise(v); break;
    case 'SUBTRACT_AMOUNT': delta = -toPaise(v); break;
    case 'MULTIPLY': delta = roundHalfAway(pricePaise * v) - pricePaise; break;
    case 'SET_PRICE': delta = toPaise(v) - pricePaise; break;
  }
  if (action.cap !== null && action.cap !== undefined) {
    const cap = toPaise(action.cap);
    delta = Math.max(-cap, Math.min(cap, delta));
  }
  const price = Math.max(0, pricePaise + delta);
  return { price, delta: price - pricePaise };
}

// ───────────────────────── Evaluation ─────────────────────────

/**
 * Precedence (the single definition used by evaluation, simulation and conflict analysis):
 *  1. lower `priority` number first;
 *  2. at equal priority the more specific scope first (TRIP, BUS, ROUTE, OWNER, GLOBAL);
 *  3. then the older rule, then id (only a last-resort tie-break: equal priority AND equal scope with order-sensitive actions is
 *     reported as a conflict and blocks approval).
 * An EXCLUSIVE rule stops every rule with a higher priority number for that seat.
 */
export const SCOPE_SPECIFICITY: Record<RuleScope, number> = { TRIP: 0, BUS: 1, ROUTE: 2, OWNER: 3, GLOBAL: 4 };

export function sortRules<T extends Pick<EvaluableRule, 'priority' | 'id' | 'createdAt'> & { scopeType?: RuleScope }>(rules: T[]): T[] {
  const rank = (r: T) => (r.scopeType ? SCOPE_SPECIFICITY[r.scopeType] : 0);
  return [...rules].sort(
    (a, b) => a.priority - b.priority || rank(a) - rank(b) || (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0) || a.id.localeCompare(b.id),
  );
}

/**
 * Pure rule evaluation. `rules` must already be filtered to active + approved rules; scope and validity window are
 * checked here. Per seat, rules apply in ascending priority; an EXCLUSIVE rule that matches stops every rule with a
 * higher priority number for that seat. Percentages act on the running price (after earlier rules).
 */
export function evaluateRules(rules: EvaluableRule[], ctx: PricingContext, isHoliday: boolean): PricingEngineResult {
  const candidates = sortRules(rules.filter((r) => r.actions.length && ruleInScope(r, ctx.trip) && ruleIsEffective(r, ctx.at)));
  const facts = buildTripFacts(ctx, isHoliday);
  const matched = new Map<string, { rule: EvaluableRule; seatIds: string[] }>();

  const seats: PricedSeat[] = ctx.seats.map((seat) => {
    let price = toPaise(seat.basePrice);
    const adjustments: AppliedAdjustment[] = [];
    let stopAfterPriority: number | null = null;
    for (const rule of candidates) {
      if (stopAfterPriority !== null && rule.priority > stopAfterPriority) break;
      if (!rule.conditions.every((c) => matchesCondition(c, facts, seat))) continue;
      const entry = matched.get(rule.id) ?? { rule, seatIds: [] };
      entry.seatIds.push(seat.seatId);
      matched.set(rule.id, entry);
      for (const action of rule.actions) {
        const res = applyAction(price, action);
        price = res.price;
        if (res.delta !== 0) adjustments.push({ ruleId: rule.id, ruleName: rule.name, actionType: action.type, amount: fromPaise(res.delta) });
      }
      if (rule.stackMode === 'EXCLUSIVE') stopAfterPriority = rule.priority;
    }
    return { seatId: seat.seatId, seatNumber: seat.seatNumber, basePrice: seat.basePrice, finalPrice: fromPaise(price), adjustments };
  });

  const rulesApplied = sortRules([...matched.values()].map((m) => ({ ...m.rule, matchedSeatIds: m.seatIds }))).map((r) => ({
    ruleId: r.id, ruleName: r.name, priority: r.priority, matchedSeatIds: r.matchedSeatIds,
  }));
  return { seats, rulesApplied };
}
