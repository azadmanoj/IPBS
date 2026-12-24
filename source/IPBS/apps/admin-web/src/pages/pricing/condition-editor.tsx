import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { CONDITION_FIELDS, type ConditionField, type FieldKind, type Operator, type RuleCondition } from '@/lib/clients/pricing';
import { titleCase } from '@/lib/format';
import type { RouteItem } from '@/types/api';

/** Draft of one condition while it is being edited; converted to the API shape by `toCondition`. */
export interface CondDraft {
  field: ConditionField;
  operator: Operator;
  a: string;
  b: string;
  list: string[];
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SEAT_TYPES = ['SEATER', 'SLEEPER_SINGLE', 'SLEEPER_DOUBLE'];
const BUS_TYPES = ['SEATER', 'SLEEPER', 'SEATER_SLEEPER'];

const specOf = (f: ConditionField) => CONDITION_FIELDS.find((x) => x.field === f)!;
const numericKinds: FieldKind[] = ['number', 'percent', 'hour'];

export const blankCondition = (): CondDraft => ({ field: 'DAY_OF_WEEK', operator: 'IN', a: '', b: '', list: [] });

export function fromCondition(c: RuleCondition): CondDraft {
  const v = c.value as unknown;
  if (c.operator === 'BETWEEN') {
    if (v && typeof v === 'object' && 'from' in (v as object)) return { field: c.field, operator: c.operator, a: (v as { from: string }).from, b: (v as { to: string }).to, list: [] };
    const r = v as { min: number; max: number };
    return { field: c.field, operator: c.operator, a: String(r.min), b: String(r.max), list: [] };
  }
  if (Array.isArray(v)) return { field: c.field, operator: c.operator, a: '', b: '', list: v.map(String) };
  return { field: c.field, operator: c.operator, a: String(v), b: '', list: [] };
}

/** Validates a draft and builds the API condition; returns an error message instead when it is incomplete. */
export function toCondition(d: CondDraft): { ok: true; value: { field: ConditionField; operator: Operator; value: unknown } } | { ok: false; error: string } {
  const spec = specOf(d.field);
  const num = (s: string) => (s.trim() === '' || Number.isNaN(Number(s)) ? null : Number(s));
  const label = spec.label;
  if (d.operator === 'BETWEEN') {
    if (spec.kind === 'dateRange') {
      if (!d.a || !d.b) return { ok: false, error: `${label}: choose both dates.` };
      if (d.a > d.b) return { ok: false, error: `${label}: the first date must not be after the second.` };
      return { ok: true, value: { field: d.field, operator: 'BETWEEN', value: { from: d.a, to: d.b } } };
    }
    const lo = num(d.a);
    const hi = num(d.b);
    if (lo === null || hi === null) return { ok: false, error: `${label}: enter both numbers.` };
    if (lo > hi) return { ok: false, error: `${label}: the minimum must not exceed the maximum.` };
    return { ok: true, value: { field: d.field, operator: 'BETWEEN', value: { min: lo, max: hi } } };
  }
  if (d.operator === 'IN' || d.operator === 'NOT_IN') {
    if (!d.list.length) return { ok: false, error: `${label}: choose at least one value.` };
    return { ok: true, value: { field: d.field, operator: d.operator, value: numericKinds.includes(spec.kind) || spec.kind === 'weekday' ? d.list.map(Number) : d.list } };
  }
  if (spec.kind === 'bool') return { ok: true, value: { field: d.field, operator: d.operator, value: d.a === 'true' } };
  if (numericKinds.includes(spec.kind) || spec.kind === 'weekday') {
    const n = num(d.a);
    if (n === null) return { ok: false, error: `${label}: enter a number.` };
    return { ok: true, value: { field: d.field, operator: d.operator, value: n } };
  }
  if (!d.a.trim()) return { ok: false, error: `${label}: choose a value.` };
  return { ok: true, value: { field: d.field, operator: d.operator, value: d.a.trim() } };
}

const OP_LABEL: Record<Operator, string> = { EQ: 'is', NE: 'is not', IN: 'is any of', NOT_IN: 'is none of', GTE: 'is at least', LTE: 'is at most', BETWEEN: 'is between' };

function ValueInput({ d, set, routes }: { d: CondDraft; set: (p: Partial<CondDraft>) => void; routes: RouteItem[] }) {
  const spec = specOf(d.field);
  const multi = d.operator === 'IN' || d.operator === 'NOT_IN';
  const toggle = (v: string) => set({ list: d.list.includes(v) ? d.list.filter((x) => x !== v) : [...d.list, v] });
  const chips = (options: Array<[string, string]>) => (
    <div className="flex flex-wrap gap-1.5">
      {options.map(([v, l]) => (
        <button key={v} type="button" aria-pressed={d.list.includes(v)} onClick={() => toggle(v)} className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${d.list.includes(v) ? 'border-brand bg-brand text-white' : 'border-line bg-white text-slate-600'}`}>{l}</button>
      ))}
    </div>
  );
  const select = (options: Array<[string, string]>) => (
    <Select aria-label="Value" value={d.a} onChange={(e) => set({ a: e.target.value })}><option value="">Choose…</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
  );

  if (d.operator === 'BETWEEN') {
    const date = spec.kind === 'dateRange';
    return (
      <div className="flex items-center gap-2">
        <Input aria-label={date ? 'From date' : 'Minimum'} type={date ? 'date' : 'number'} value={d.a} onChange={(e) => set({ a: e.target.value })} />
        <span className="text-xs text-muted">and</span>
        <Input aria-label={date ? 'To date' : 'Maximum'} type={date ? 'date' : 'number'} value={d.b} onChange={(e) => set({ b: e.target.value })} />
      </div>
    );
  }
  switch (spec.kind) {
    case 'bool': return <Select aria-label="Value" value={d.a} onChange={(e) => set({ a: e.target.value })}><option value="">Choose…</option><option value="true">Yes</option><option value="false">No</option></Select>;
    case 'weekday': return multi ? chips(WEEKDAYS.map((w, i) => [String(i), w])) : select(WEEKDAYS.map((w, i) => [String(i), w]));
    case 'seatType': return multi ? chips(SEAT_TYPES.map((t) => [t, titleCase(t)])) : select(SEAT_TYPES.map((t) => [t, titleCase(t)]));
    case 'busType': return multi ? chips(BUS_TYPES.map((t) => [t, titleCase(t)])) : select(BUS_TYPES.map((t) => [t, titleCase(t)]));
    case 'deck': return select([['LOWER', 'Lower berth'], ['UPPER', 'Upper berth']]);
    case 'route': {
      const opts = routes.map((r): [string, string] => [r.id, `${r.source.name} → ${r.destination.name}`]);
      return multi ? chips(opts) : select(opts);
    }
    case 'boarding':
    case 'dropping': {
      const key = spec.kind === 'boarding' ? 'boardingPoints' : 'droppingPoints';
      const opts = routes.flatMap((r) => r[key].map((p): [string, string] => [p.id, `${p.name} (${r.source.name} → ${r.destination.name})`]));
      return multi ? chips(opts) : select(opts);
    }
    case 'hour':
      return multi ? chips(Array.from({ length: 24 }, (_, h): [string, string] => [String(h), `${String(h).padStart(2, '0')}:00`])) : <Input aria-label="Hour" type="number" min={0} max={23} value={d.a} onChange={(e) => set({ a: e.target.value })} />;
    case 'number':
    case 'percent': return <Input aria-label="Value" type="number" min={0} max={spec.kind === 'percent' ? 100 : undefined} value={d.a} onChange={(e) => set({ a: e.target.value })} />;
    default:
      return multi
        ? <Input aria-label="Values (comma separated)" placeholder="WINDOW, PREMIUM" value={d.list.join(', ')} onChange={(e) => set({ list: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} />
        : <Input aria-label="Value" value={d.a} onChange={(e) => set({ a: e.target.value })} />;
  }
}

export function ConditionEditor({ value, onChange, routes }: { value: CondDraft[]; onChange: (v: CondDraft[]) => void; routes: RouteItem[] }) {
  const update = (i: number, patch: Partial<CondDraft>) => onChange(value.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));
  return (
    <div className="space-y-3">
      {value.length === 0 && <p className="text-sm text-muted">No conditions: the rule applies to every seat of every trip in its scope.</p>}
      {value.map((c, i) => {
        const spec = specOf(c.field);
        return (
          <div key={i} className="rounded-xl border border-line p-3">
            <div className="grid gap-2 sm:grid-cols-[1.3fr_1fr_2fr_auto] sm:items-start">
              <Select aria-label="Condition field" value={c.field} onChange={(e) => {
                const next = specOf(e.target.value as ConditionField);
                update(i, { field: next.field, operator: next.ops[0], a: '', b: '', list: [] });
              }}>
                {CONDITION_FIELDS.map((f) => <option key={f.field} value={f.field}>{f.label}</option>)}
              </Select>
              <Select aria-label="Operator" value={c.operator} onChange={(e) => update(i, { operator: e.target.value as Operator, a: '', b: '', list: [] })}>
                {spec.ops.map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}
              </Select>
              <ValueInput d={c} set={(p) => update(i, p)} routes={routes} />
              <Button type="button" size="icon" variant="ghost" aria-label="Remove condition" onClick={() => onChange(value.filter((_, idx) => idx !== i))}><Trash2 className="h-4 w-4 text-danger" /></Button>
            </div>
            <p className="mt-1.5 text-xs text-muted">{spec.help}</p>
          </div>
        );
      })}
      <Button type="button" size="sm" variant="outline" onClick={() => onChange([...value, blankCondition()])}><Plus className="h-4 w-4" /> Add condition</Button>
      {value.length > 1 && <p className="text-xs text-muted">All conditions must be true for the rule to apply.</p>}
    </div>
  );
}
