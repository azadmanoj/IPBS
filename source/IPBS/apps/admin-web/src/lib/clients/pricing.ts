import { api, type Page } from '@/lib/api';

export type RuleScope = 'GLOBAL' | 'OWNER' | 'ROUTE' | 'BUS' | 'TRIP';
export type RuleStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type StackMode = 'STACK' | 'EXCLUSIVE';
export type ActionType = 'ADD_PERCENT' | 'SUBTRACT_PERCENT' | 'ADD_AMOUNT' | 'SUBTRACT_AMOUNT' | 'SET_PRICE' | 'MULTIPLY';
export type Operator = 'EQ' | 'NE' | 'IN' | 'NOT_IN' | 'GTE' | 'LTE' | 'BETWEEN';
export type ConditionField =
  | 'DAY_OF_WEEK' | 'IS_WEEKEND' | 'IS_HOLIDAY' | 'DATE_RANGE' | 'ADVANCE_DAYS' | 'OCCUPANCY_PERCENT' | 'SEAT_TYPE' | 'DECK'
  | 'SEAT_CATEGORY' | 'BUS_TYPE' | 'IS_AC' | 'ROUTE_ID' | 'BOARDING_POINT_ID' | 'DROPPING_POINT_ID' | 'DEPARTURE_HOUR' | 'SEAT_COUNT';

export interface RuleCondition { id?: string; field: ConditionField; operator: Operator; value: unknown }
export interface RuleAction { id?: string; type: ActionType; value: number; cap: number | null; label: string | null }

export interface PricingRule {
  id: string;
  name: string;
  description: string | null;
  ownerId: string | null;
  scopeType: RuleScope;
  scopeId: string | null;
  priority: number;
  stackMode: StackMode;
  isActive: boolean;
  status: RuleStatus;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  createdByUserId: string | null;
  version: number;
  rootRuleId: string | null;
  supersedesId: string | null;
  supersededAt: string | null;
  createdAt: string;
  conditions: RuleCondition[];
  actions: RuleAction[];
}

export interface RuleConflict { kind: 'AMBIGUOUS_ORDER' | 'SHADOWED' | 'DUPLICATE'; severity: 'BLOCKING' | 'WARNING'; ruleIds: [string, string]; message: string }

export interface RuleInput {
  name: string;
  description?: string;
  ownerId?: string;
  scopeType: RuleScope;
  scopeId?: string;
  priority: number;
  stackMode: StackMode;
  effectiveFrom?: string;
  effectiveTo?: string;
  conditions: Array<{ field: ConditionField; operator: Operator; value: unknown }>;
  actions: Array<{ type: ActionType; value: number; cap?: number; label?: string }>;
  reason: string;
}

export interface PreviewResult {
  fare: { baseFare: number; discount: number; taxes: number; convenienceFee: number; totalAmount: number; couponCode: string | null; currency: string; taxBreakdown: Array<{ code: string; name: string; percent: number; amount: number }> };
  seats: Array<{ seatId: string; seatNumber: string; basePrice: number; finalPrice: number; adjustments: Array<{ ruleId: string; ruleName: string; actionType: string; amount: number }> }>;
  rulesApplied: Array<{ ruleId: string; ruleName: string; priority: number; matchedSeatIds: string[] }>;
  config: Record<string, unknown>;
  evaluatedAt: string;
}

export interface PreviewInput { tripId: string; seatIds: string[]; at?: string; boardingPointId?: string; droppingPointId?: string; couponCode?: string; includeRuleIds?: string[] }

export interface Coupon {
  id: string; code: string; description: string | null; discountType: 'PERCENT' | 'FLAT'; value: number; maxDiscount: number | null; minAmount: number | null;
  validFrom: string | null; validTo: string | null; usageLimit: number | null; perUserLimit: number | null; usedCount: number; isActive: boolean;
  ownerId: string | null; routeId: string | null; fundedBy: 'PLATFORM' | 'OWNER'; bookings?: number;
}
export interface CouponInput {
  code: string; description?: string; discountType: 'PERCENT' | 'FLAT'; value: number; maxDiscount?: number; minAmount?: number; validFrom?: string; validTo?: string;
  usageLimit?: number; perUserLimit?: number; ownerId?: string; routeId?: string; fundedBy?: 'PLATFORM' | 'OWNER'; reason: string;
}

export interface Holiday { id: string; date: string; name: string; regionCode: string | null; isActive: boolean }

export const pricingApi = {
  rules: (q: { page?: number; status?: string; scopeType?: string; includeSuperseded?: boolean; q?: string; isActive?: boolean }, signal?: AbortSignal): Promise<Page<PricingRule>> =>
    api.page<PricingRule>('/admin/pricing-rules', { ...q, pageSize: 20 }, signal),
  rule: (id: string, signal?: AbortSignal) => api.get<PricingRule>(`/admin/pricing-rules/${id}`, undefined, signal),
  versions: (id: string, signal?: AbortSignal) => api.get<PricingRule[]>(`/admin/pricing-rules/${id}/versions`, undefined, signal),
  conflicts: (id: string, signal?: AbortSignal) => api.get<{ conflicts: RuleConflict[] }>(`/admin/pricing-rules/${id}/conflicts`, undefined, signal),
  allConflicts: (signal?: AbortSignal) => api.get<{ conflicts: RuleConflict[] }>('/admin/pricing-rules/conflicts', undefined, signal),
  create: (body: RuleInput) => api.post<PricingRule>('/admin/pricing-rules', body),
  update: (id: string, body: Partial<RuleInput> & { reason: string }) => api.patch<PricingRule>(`/admin/pricing-rules/${id}`, body),
  approve: (id: string, reason: string) => api.post<PricingRule>(`/admin/pricing-rules/${id}/approve`, { reason }),
  reject: (id: string, reason: string) => api.post<PricingRule>(`/admin/pricing-rules/${id}/reject`, { reason }),
  activate: (id: string, reason: string) => api.post<PricingRule>(`/admin/pricing-rules/${id}/activate`, { reason }),
  deactivate: (id: string, reason: string) => api.post<PricingRule>(`/admin/pricing-rules/${id}/deactivate`, { reason }),
  preview: (body: PreviewInput) => api.post<PreviewResult>('/admin/pricing-rules/preview', body),

  coupons: (q: { page?: number; q?: string }, signal?: AbortSignal): Promise<Page<Coupon>> => api.page<Coupon>('/admin/coupons', { ...q, pageSize: 20 }, signal),
  createCoupon: (body: CouponInput) => api.post<Coupon>('/admin/coupons', body),
  updateCoupon: (id: string, body: Record<string, unknown> & { reason: string }) => api.patch<Coupon>(`/admin/coupons/${id}`, body),

  holidays: (q: { page?: number }, signal?: AbortSignal): Promise<Page<Holiday>> => api.page<Holiday>('/admin/holidays', { ...q, pageSize: 50 }, signal),
  createHoliday: (body: { date: string; name: string; regionCode?: string; reason: string }) => api.post<Holiday>('/admin/holidays', body),
  deleteHoliday: (id: string, reason: string) => api.delete<unknown>(`/admin/holidays/${id}`, { reason }),
};

export const SCOPE_RANK: Record<RuleScope, number> = { TRIP: 0, BUS: 1, ROUTE: 2, OWNER: 3, GLOBAL: 4 };

/** What a condition field accepts, so the builder can show the right input and operators. */
export type FieldKind = 'weekday' | 'bool' | 'dateRange' | 'number' | 'percent' | 'hour' | 'seatType' | 'deck' | 'busType' | 'text' | 'route' | 'boarding' | 'dropping';
export const CONDITION_FIELDS: Array<{ field: ConditionField; label: string; kind: FieldKind; ops: Operator[]; help: string }> = [
  { field: 'DAY_OF_WEEK', label: 'Day of week (journey)', kind: 'weekday', ops: ['IN', 'NOT_IN', 'EQ', 'NE'], help: 'Weekday of departure' },
  { field: 'IS_WEEKEND', label: 'Weekend', kind: 'bool', ops: ['EQ'], help: 'Saturday or Sunday departure' },
  { field: 'IS_HOLIDAY', label: 'Public holiday', kind: 'bool', ops: ['EQ'], help: 'Departure date is in the holiday calendar' },
  { field: 'DATE_RANGE', label: 'Season / date range', kind: 'dateRange', ops: ['BETWEEN'], help: 'Departure date between two dates (inclusive)' },
  { field: 'ADVANCE_DAYS', label: 'Booking lead time (days)', kind: 'number', ops: ['GTE', 'LTE', 'BETWEEN', 'EQ'], help: 'Calendar days between booking and departure' },
  { field: 'OCCUPANCY_PERCENT', label: 'Occupancy (%)', kind: 'percent', ops: ['GTE', 'LTE', 'BETWEEN'], help: 'Share of seats already booked or held' },
  { field: 'SEAT_TYPE', label: 'Berth category', kind: 'seatType', ops: ['IN', 'EQ', 'NOT_IN', 'NE'], help: 'Seater, single or double sleeper' },
  { field: 'DECK', label: 'Upper / lower berth', kind: 'deck', ops: ['EQ', 'NE'], help: 'Deck of the seat' },
  { field: 'SEAT_CATEGORY', label: 'Seat category', kind: 'text', ops: ['IN', 'EQ', 'NOT_IN', 'NE'], help: 'Free-text category set on the seat layout (e.g. WINDOW)' },
  { field: 'BUS_TYPE', label: 'Bus type', kind: 'busType', ops: ['EQ', 'IN', 'NE'], help: 'Seater, sleeper or both' },
  { field: 'IS_AC', label: 'AC bus', kind: 'bool', ops: ['EQ'], help: 'AC (true) or non-AC (false)' },
  { field: 'ROUTE_ID', label: 'Route', kind: 'route', ops: ['EQ', 'IN', 'NE'], help: 'Specific route' },
  { field: 'BOARDING_POINT_ID', label: 'Boarding point', kind: 'boarding', ops: ['EQ', 'IN', 'NE'], help: 'Boarding point id (pick from the route)' },
  { field: 'DROPPING_POINT_ID', label: 'Dropping point', kind: 'dropping', ops: ['EQ', 'IN', 'NE'], help: 'Dropping point id (pick from the route)' },
  { field: 'DEPARTURE_HOUR', label: 'Departure hour (0-23)', kind: 'hour', ops: ['GTE', 'LTE', 'BETWEEN', 'EQ', 'IN'], help: 'Hour of departure in the business timezone' },
  { field: 'SEAT_COUNT', label: 'Seats in the booking', kind: 'number', ops: ['GTE', 'LTE', 'BETWEEN', 'EQ'], help: 'Number of seats being booked together' },
];

export const ACTION_LABELS: Record<ActionType, string> = {
  ADD_PERCENT: 'Increase by %', SUBTRACT_PERCENT: 'Decrease by %', ADD_AMOUNT: 'Add amount', SUBTRACT_AMOUNT: 'Subtract amount', SET_PRICE: 'Set price to', MULTIPLY: 'Multiply by',
};

/** One-line, human description of a condition (used in lists and history). */
export function describeCondition(c: RuleCondition): string {
  const spec = CONDITION_FIELDS.find((f) => f.field === c.field);
  const v = c.value;
  const val = c.operator === 'BETWEEN'
    ? (Array.isArray(v) ? `${v[0]} – ${v[1]}` : typeof v === 'object' && v ? ('from' in (v as object) ? `${(v as { from: string }).from} → ${(v as { to: string }).to}` : `${(v as { min: number }).min} – ${(v as { max: number }).max}`) : String(v))
    : Array.isArray(v) ? v.join(', ') : String(v);
  const op = { EQ: 'is', NE: 'is not', IN: 'is one of', NOT_IN: 'is none of', GTE: '≥', LTE: '≤', BETWEEN: 'between' }[c.operator];
  return `${spec?.label ?? c.field} ${op} ${val}`;
}

export function describeAction(a: RuleAction): string {
  const n = a.value;
  const body = { ADD_PERCENT: `+${n}%`, SUBTRACT_PERCENT: `−${n}%`, ADD_AMOUNT: `+${n}`, SUBTRACT_AMOUNT: `−${n}`, SET_PRICE: `price = ${n}`, MULTIPLY: `× ${n}` }[a.type];
  return a.cap != null ? `${body} (max ${a.cap})` : body;
}
