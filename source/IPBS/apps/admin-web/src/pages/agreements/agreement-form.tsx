import { zodResolver } from '@hookform/resolvers/zod';
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { Controller, useFieldArray, useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Alert, Card } from '@/components/ui/misc';
import { useAsync } from '@/hooks/use-async';
import { api } from '@/lib/api';
import type { AgreementMeta, AgreementTermsInput, AgreementVersion, ComponentType } from '@/lib/clients/agreements';
import { titleCase } from '@/lib/format';

interface TaxRule { code: string; name: string; percent: number }

const num = z.union([z.literal(''), z.string().trim().regex(/^\d+(\.\d+)?$/, 'Enter a number')]);

const componentSchema = z.object({
  label: z.string().trim().min(2, 'Give the component a name').max(120),
  type: z.string().min(1),
  basis: z.string().min(1, 'Choose the calculation basis'),
  frequency: z.string().min(1, 'Choose when it is charged'),
  rate: num,
  amount: num,
  minAmount: num,
  maxAmount: num,
  taxCodes: z.array(z.string()),
  refundTreatment: z.string().min(1, 'Choose the refund treatment'),
  description: z.string().max(500),
});

const termsSchema = z.object({
  effectiveFrom: z.string().min(1, 'Choose the start date'),
  effectiveTo: z.string(),
  reason: z.string().trim().min(3, 'Explain why this agreement or version is needed').max(500),
  notes: z.string().max(2000),
  settlementFrequency: z.string().min(1, 'Choose how often the owner is settled'),
  holdDays: z.string().regex(/^\d+$/, 'Whole days'),
  minimumPayout: z.string().regex(/^\d+(\.\d{1,2})?$/, 'Enter an amount'),
  paymentTermsDays: z.string().regex(/^\d+$/, 'Whole days'),
  deductExpenses: z.boolean(),
  components: z.array(componentSchema).min(1, 'Add at least one component'),
});
export type TermsFormValues = z.infer<typeof termsSchema>;

/** Starting point: either a blank component or the terms of an existing version (used for "new version" and "edit draft"). */
export function termsFromVersion(v: AgreementVersion | null): TermsFormValues {
  const ymd = (d: string | null) => (d ? d.slice(0, 10) : '');
  return {
    effectiveFrom: v ? ymd(v.effectiveFrom) : '', effectiveTo: v ? ymd(v.effectiveTo) : '', reason: '', notes: v?.notes ?? '',
    settlementFrequency: v?.settlementTerms.frequency ?? '', holdDays: String(v?.settlementTerms.holdDays ?? ''), minimumPayout: String(v?.settlementTerms.minimumPayout ?? ''),
    paymentTermsDays: String(v?.settlementTerms.paymentTermsDays ?? ''), deductExpenses: !!v?.settlementTerms.deductExpenses,
    components: (v?.components ?? []).map((c) => ({
      label: c.label, type: c.type, basis: c.basis, frequency: c.frequency, rate: c.rate === null ? '' : String(c.rate), amount: c.amount === null ? '' : String(c.amount),
      minAmount: c.minAmount === null ? '' : String(c.minAmount), maxAmount: c.maxAmount === null ? '' : String(c.maxAmount), taxCodes: c.taxCodes, refundTreatment: c.refundTreatment, description: c.description ?? '',
    })),
  };
}

const n = (s: string) => (s === '' ? undefined : Number(s));

/** Converts the form to the API body. Business values are always typed in by the user – nothing is defaulted here. */
export function toTermsInput(v: TermsFormValues): AgreementTermsInput {
  return {
    effectiveFrom: v.effectiveFrom,
    effectiveTo: v.effectiveTo || undefined,
    reason: v.reason.trim(),
    notes: v.notes.trim() || undefined,
    settlementTerms: { frequency: v.settlementFrequency, holdDays: Number(v.holdDays), minimumPayout: Number(v.minimumPayout), paymentTermsDays: Number(v.paymentTermsDays), deductExpenses: v.deductExpenses },
    components: v.components.map((c) => ({
      label: c.label.trim(), type: c.type as ComponentType, basis: c.basis, frequency: c.frequency, refundTreatment: c.refundTreatment, taxCodes: c.taxCodes,
      rate: n(c.rate), amount: n(c.amount), minAmount: n(c.minAmount), maxAmount: n(c.maxAmount), description: c.description.trim() || undefined,
    })),
  };
}

/** Rules the form can check up-front (the backend re-validates everything). Returns a message per problem. */
export function componentProblems(c: TermsFormValues['components'][number], meta: AgreementMeta): string[] {
  const rule = meta.componentTypes.find((t) => t.type === c.type);
  if (!rule) return ['Unknown component type.'];
  const out: string[] = [];
  const hasRate = c.rate !== '';
  const hasAmount = c.amount !== '';
  if (rule.uses === 'rate' && (!hasRate || hasAmount)) out.push('Enter a percentage rate (and no fixed amount).');
  if (rule.uses === 'amount' && (!hasAmount || hasRate)) out.push('Enter a fixed amount (and no rate).');
  if (rule.uses === 'either' && hasRate === hasAmount) out.push('Enter either a rate or a fixed amount, not both.');
  if (hasRate && Number(c.rate) > 100) out.push('A rate cannot exceed 100%.');
  if (c.minAmount !== '' && c.maxAmount !== '' && Number(c.minAmount) > Number(c.maxAmount)) out.push('Minimum cannot exceed maximum.');
  if (c.type === 'CUSTOM' && !c.description.trim()) out.push('Describe the custom term.');
  return out;
}

export function AgreementTermsForm({
  meta, defaultValues, submitLabel, busy, onSubmit, onCancel, showReasonHint, lockedDates,
}: {
  meta: AgreementMeta;
  defaultValues: TermsFormValues;
  submitLabel: string;
  busy: boolean;
  onSubmit: (v: TermsFormValues) => void;
  onCancel?: () => void;
  showReasonHint?: string;
  lockedDates?: boolean;
}) {
  const tax = useAsync(async (s) => {
    try {
      return (await api.get<{ value: TaxRule[] }>('/admin/config/effective', { key: 'tax.rules' }, s)).value ?? [];
    } catch {
      return [] as TaxRule[];
    }
  }, []);
  const { register, control, handleSubmit, setError, setValue, formState: { errors } } = useForm<TermsFormValues>({ resolver: zodResolver(termsSchema), defaultValues });
  const { fields, append, remove } = useFieldArray({ control, name: 'components' });
  const watched = useWatch({ control, name: 'components' });

  // When the type changes, drop a basis / frequency that is not valid for it. A choice is filled in only when the type allows exactly one.
  const typeKey = (watched ?? []).map((c) => c.type).join('|');
  useEffect(() => {
    (watched ?? []).forEach((c, i) => {
      const rule = meta.componentTypes.find((t) => t.type === c.type);
      if (!rule) return;
      if (!rule.allowedBases.includes(c.basis)) setValue(`components.${i}.basis`, rule.allowedBases.length === 1 ? rule.allowedBases[0] : '');
      if (!rule.allowedFrequencies.includes(c.frequency)) setValue(`components.${i}.frequency`, rule.allowedFrequencies.length === 1 ? rule.allowedFrequencies[0] : '');
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeKey, meta]);

  const submit = handleSubmit((v) => {
    let ok = true;
    v.components.forEach((c, i) => {
      const problems = componentProblems(c, meta);
      if (problems.length) { ok = false; setError(`components.${i}.label`, { message: problems[0] }); }
    });
    if (ok) onSubmit(v);
  });

  const blank = useMemo(() => ({ label: '', type: meta.componentTypes[0]?.type ?? '', basis: '', frequency: '', rate: '', amount: '', minAmount: '', maxAmount: '', taxCodes: [] as string[], refundTreatment: '', description: '' }), [meta]);

  return (
    <form onSubmit={submit} noValidate className="space-y-6">
      <Card className="p-5">
        <h3 className="mb-4 text-lg font-bold">Effective dates &amp; settlement</h3>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Effective from" htmlFor="effectiveFrom" error={errors.effectiveFrom?.message} hint="Start of this day in the business timezone"><Input id="effectiveFrom" type="date" disabled={lockedDates} invalid={!!errors.effectiveFrom} {...register('effectiveFrom')} /></Field>
          <Field label="Effective to (optional)" htmlFor="effectiveTo" hint="Leave empty for open-ended"><Input id="effectiveTo" type="date" disabled={lockedDates} {...register('effectiveTo')} /></Field>
          <Field label="Settlement frequency" htmlFor="settlementFrequency" error={errors.settlementFrequency?.message}><Select id="settlementFrequency" invalid={!!errors.settlementFrequency} {...register('settlementFrequency')}><option value="">Select frequency</option>{meta.settlementFrequencies.map((f) => <option key={f} value={f}>{titleCase(f)}</option>)}</Select></Field>
          <Field label="Hold days" htmlFor="holdDays" error={errors.holdDays?.message} hint="Days earnings are held before settlement"><Input id="holdDays" inputMode="numeric" invalid={!!errors.holdDays} {...register('holdDays')} /></Field>
          <Field label="Minimum payout" htmlFor="minimumPayout" error={errors.minimumPayout?.message}><Input id="minimumPayout" inputMode="decimal" invalid={!!errors.minimumPayout} {...register('minimumPayout')} /></Field>
          <Field label="Payment terms (days)" htmlFor="paymentTermsDays" error={errors.paymentTermsDays?.message} hint="Days after settlement by which the owner is paid"><Input id="paymentTermsDays" inputMode="numeric" invalid={!!errors.paymentTermsDays} {...register('paymentTermsDays')} /></Field>
        </div>
        <label className="mt-4 flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="h-4 w-4 accent-[#123B63]" {...register('deductExpenses')} /> Deduct approved owner expenses in settlements</label>
      </Card>

      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold">Commercial components</h3>
          <Button type="button" size="sm" variant="outline" onClick={() => append(blank)}><Plus className="h-4 w-4" /> Add component</Button>
        </div>
        {errors.components?.message && <p role="alert" className="text-sm font-medium text-danger">{errors.components.message}</p>}
        <Alert tone="info">The calculation basis and refund treatment are never assumed: choose them for every component. Combine several components for hybrid agreements.</Alert>

        {fields.map((f, i) => {
          const c = watched?.[i];
          const rule = meta.componentTypes.find((t) => t.type === c?.type);
          const e = errors.components?.[i];
          const basisInfo = meta.calculationBases.find((b) => b.basis === c?.basis);
          const refundInfo = meta.refundTreatments.find((r) => r.treatment === c?.refundTreatment);
          return (
            <Card key={f.id} className="p-5">
              <div className="mb-3 flex items-start justify-between gap-3">
                <p className="text-sm font-bold text-brand">Component {i + 1}{rule ? ` – ${rule.description}` : ''}</p>
                {fields.length > 1 && <Button type="button" size="icon" variant="ghost" aria-label={`Remove component ${i + 1}`} onClick={() => remove(i)}><Trash2 className="h-4 w-4 text-danger" /></Button>}
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <Field label="Name" htmlFor={`c${i}-label`} error={e?.label?.message}><Input id={`c${i}-label`} invalid={!!e?.label} {...register(`components.${i}.label`)} /></Field>
                <Field label="Type" htmlFor={`c${i}-type`}>
                  <Select id={`c${i}-type`} {...register(`components.${i}.type`)}>{meta.componentTypes.map((t) => <option key={t.type} value={t.type}>{titleCase(t.type)}</option>)}</Select>
                </Field>
                <Field label="Calculation basis" htmlFor={`c${i}-basis`} error={e?.basis?.message}>
                  <Select id={`c${i}-basis`} invalid={!!e?.basis} {...register(`components.${i}.basis`)}><option value="">Select basis</option>{rule?.allowedBases.map((b) => <option key={b} value={b}>{titleCase(b)}</option>)}</Select>
                </Field>
                <Field label="Charged" htmlFor={`c${i}-freq`} error={e?.frequency?.message}>
                  <Select id={`c${i}-freq`} invalid={!!e?.frequency} {...register(`components.${i}.frequency`)}><option value="">Select</option>{rule?.allowedFrequencies.map((x) => <option key={x} value={x}>{titleCase(x)}</option>)}</Select>
                </Field>
                {(rule?.uses === 'rate' || rule?.uses === 'either') && <Field label="Rate (%)" htmlFor={`c${i}-rate`} error={e?.rate?.message} hint="Up to 4 decimals. 0 is a valid, explicit rate."><Input id={`c${i}-rate`} inputMode="decimal" invalid={!!e?.rate} {...register(`components.${i}.rate`)} /></Field>}
                {(rule?.uses === 'amount' || rule?.uses === 'either') && <Field label="Fixed amount" htmlFor={`c${i}-amount`} error={e?.amount?.message}><Input id={`c${i}-amount`} inputMode="decimal" invalid={!!e?.amount} {...register(`components.${i}.amount`)} /></Field>}
                <Field label="Minimum charge" htmlFor={`c${i}-min`} error={e?.minAmount?.message} hint="Per booking, optional"><Input id={`c${i}-min`} inputMode="decimal" {...register(`components.${i}.minAmount`)} /></Field>
                <Field label="Maximum charge" htmlFor={`c${i}-max`} error={e?.maxAmount?.message} hint="Per booking, optional"><Input id={`c${i}-max`} inputMode="decimal" {...register(`components.${i}.maxAmount`)} /></Field>
                <Field label="Refund treatment" htmlFor={`c${i}-refund`} error={e?.refundTreatment?.message}>
                  <Select id={`c${i}-refund`} invalid={!!e?.refundTreatment} {...register(`components.${i}.refundTreatment`)}><option value="">Select treatment</option>{meta.refundTreatments.map((r) => <option key={r.treatment} value={r.treatment}>{titleCase(r.treatment)}</option>)}</Select>
                </Field>
              </div>
              {(basisInfo || refundInfo) && (
                <div className="mt-3 space-y-1 rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
                  {basisInfo && <p><b>{titleCase(basisInfo.basis)}:</b> {basisInfo.description}</p>}
                  {refundInfo && <p><b>{titleCase(refundInfo.treatment)}:</b> {refundInfo.description}</p>}
                </div>
              )}
              <div className="mt-4">
                <p className="mb-1.5 text-sm font-medium">Taxes charged on this component</p>
                {tax.data && tax.data.length > 0 ? (
                  <Controller control={control} name={`components.${i}.taxCodes`} render={({ field }) => (
                    <div className="flex flex-wrap gap-3">
                      {tax.data!.map((t) => (
                        <label key={t.code} className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[#123B63]" checked={field.value.includes(t.code)} onChange={(ev) => field.onChange(ev.target.checked ? [...field.value, t.code] : field.value.filter((x) => x !== t.code))} /> {t.name} ({t.percent}%)</label>
                      ))}
                    </div>
                  )} />
                ) : <p className="text-xs text-muted">No tax rules are configured, so no tax can be applied to this component.</p>}
              </div>
              <Field className="mt-4" label={c?.type === 'CUSTOM' ? 'Description (required for custom terms)' : 'Description (optional)'} htmlFor={`c${i}-desc`}><Input id={`c${i}-desc`} maxLength={500} {...register(`components.${i}.description`)} /></Field>
            </Card>
          );
        })}
      </div>

      <Card className="p-5">
        <div className="grid gap-4">
          <Field label="Reason" htmlFor="reason" error={errors.reason?.message} hint={showReasonHint}><Input id="reason" maxLength={500} invalid={!!errors.reason} {...register('reason')} /></Field>
          <Field label="Notes (optional)" htmlFor="notes"><Textarea id="notes" className="min-h-20" {...register('notes')} /></Field>
        </div>
      </Card>

      <div className="flex justify-end gap-3">
        {onCancel && <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>}
        <Button type="submit" loading={busy}>{submitLabel}</Button>
      </div>
    </form>
  );
}
