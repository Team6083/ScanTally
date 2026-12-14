/**
 * Pure helpers behind the conversion rules page: the would-be rule sets sent to /test and /impact,
 * the "tested since the last change" rule for saving, and the mapping of API errors onto fields.
 */
import type { ConversionImpactResponse, ConversionRuleDto, ConversionTestResult, DraftConversionRule, ConversionRulePatchBody } from '../../api/types';
import type { RuleError } from '../../../domain/conversion';

/** The label the draft being edited carries in a rule set when it is not saved yet. */
export const NEW_DRAFT_ID = 'draft-new';

export const normalizeQty = (qty: string | null | undefined): string | null => (qty === undefined || qty === null || qty === '' ? null : qty);

export const toDraftRule = (r: ConversionRuleDto): DraftConversionRule => ({
  id: r.id,
  name: r.name,
  pattern: r.pattern,
  caseInsensitive: r.caseInsensitive,
  codeTemplate: r.codeTemplate,
  qtyTemplate: r.qtyTemplate,
  outputCase: r.outputCase,
  enabled: r.enabled,
});

/** The saved rules with `draft` replacing the rule of the same id, or appended last when it is new (where a created rule lands). */
export function ruleSetWithDraft(rules: ConversionRuleDto[], draft: DraftConversionRule): DraftConversionRule[] {
  const id = draft.id ?? NEW_DRAFT_ID;
  const set = rules.map((r) => (r.id === id ? { ...draft, id } : toDraftRule(r)));
  return rules.some((r) => r.id === id) ? set : [...set, { ...draft, id }];
}

export const ruleSetWithout = (rules: ConversionRuleDto[], id: string): DraftConversionRule[] =>
  rules.filter((r) => r.id !== id).map(toDraftRule);

export const ruleSetWithEnabled = (rules: ConversionRuleDto[], id: string, enabled: boolean): DraftConversionRule[] =>
  rules.map((r) => ({ ...toDraftRule(r), enabled: r.id === id ? enabled : r.enabled }));

/** The saved rules in the order of `ids` (every id must be a saved rule). */
export function ruleSetReordered(rules: ConversionRuleDto[], ids: string[]): DraftConversionRule[] {
  const byId = new Map(rules.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    return r ? [toDraftRule(r)] : [];
  });
}

/** `ids` with the element at `from` moved to index `to` (clamped); the same array when nothing moves. */
export function moveId(ids: string[], from: number, to: number): string[] {
  const target = Math.max(0, Math.min(ids.length - 1, to));
  if (from < 0 || from >= ids.length || from === target) return ids;
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved!);
  return next;
}

type Matching = Pick<DraftConversionRule, 'pattern' | 'caseInsensitive' | 'codeTemplate' | 'qtyTemplate' | 'outputCase'>;

/** Identity of everything that decides what a rule matches and produces; a test is only good for the key it ran with. */
export const matchingKey = (d: Matching): string =>
  JSON.stringify([d.pattern, d.caseInsensitive === true, d.codeTemplate, normalizeQty(d.qtyTemplate), d.outputCase ?? 'none']);

/** Whether saving needs a test first: always for a new rule, otherwise only when a matching field changed. */
export function needsTest(original: ConversionRuleDto | null, draft: DraftConversionRule): boolean {
  return original === null || matchingKey(original) !== matchingKey(draft);
}

/** A test counts for saving only when it ran with the current matching fields and tried at least one valid barcode. */
export function isTestCurrent(tested: { key: string; samples: string[] } | null, draft: DraftConversionRule): boolean {
  return tested !== null && tested.samples.length > 0 && tested.key === matchingKey(draft);
}

/** The fields of `draft` that differ from the saved rule (the API treats a present matching field as "needs tested samples"). */
export function patchFor(original: ConversionRuleDto, draft: DraftConversionRule): ConversionRulePatchBody {
  const patch: ConversionRulePatchBody = {};
  if (draft.name !== original.name) patch.name = draft.name;
  if (draft.pattern !== original.pattern) patch.pattern = draft.pattern;
  if ((draft.caseInsensitive ?? false) !== original.caseInsensitive) patch.caseInsensitive = draft.caseInsensitive ?? false;
  if (draft.codeTemplate !== original.codeTemplate) patch.codeTemplate = draft.codeTemplate;
  if (normalizeQty(draft.qtyTemplate) !== original.qtyTemplate) patch.qtyTemplate = normalizeQty(draft.qtyTemplate);
  if ((draft.outputCase ?? 'none') !== original.outputCase) patch.outputCase = draft.outputCase ?? 'none';
  if ((draft.enabled ?? true) !== original.enabled) patch.enabled = draft.enabled ?? true;
  return patch;
}

/** One non-empty trimmed line per sample, duplicates dropped, at most the API's 200. */
export function parseSamples(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  return [...new Set(lines)].slice(0, 200);
}

/** The samples a test actually tried (invalid barcodes are skipped; the API rejects them as tested samples). */
export const testedSamplesOf = (results: ConversionTestResult[]): string[] => results.filter((r) => r.error === null).map((r) => r.input);

export type RuleField = 'pattern' | 'codeTemplate' | 'qtyTemplate';

export function ruleErrorField(code: RuleError['code']): RuleField {
  if (code === 'code_template_unknown_group') return 'codeTemplate';
  if (code === 'qty_template_unknown_group') return 'qtyTemplate';
  return 'pattern';
}

export function groupRuleErrors(errors: RuleError[]): Partial<Record<RuleField, RuleError[]>> {
  const out: Partial<Record<RuleField, RuleError[]>> = {};
  for (const e of errors) (out[ruleErrorField(e.code)] ??= []).push(e);
  return out;
}

/** Rule errors out of an `invalid_rule` API error's details (flattened across rules); empty for other errors. */
export function invalidRuleErrors(details: Record<string, unknown> | undefined): RuleError[] {
  const list = (details?.errors ?? []) as { errors?: RuleError[] }[];
  return Array.isArray(list) ? list.flatMap((e) => e.errors ?? []) : [];
}

export interface ChangedField {
  field: 'convertedCode' | 'multiplier' | 'sku';
  before: string | null;
  after: string | null;
}

/** The parts of an impact entry that actually differ, for a compact before -> after display. */
export function changedFields(change: ConversionImpactResponse['changes'][number]): ChangedField[] {
  const { before, after } = change;
  const out: ChangedField[] = [];
  if (before.convertedCode !== after.convertedCode) out.push({ field: 'convertedCode', before: before.convertedCode, after: after.convertedCode });
  if (before.multiplier !== after.multiplier) out.push({ field: 'multiplier', before: String(before.multiplier), after: String(after.multiplier) });
  if (before.sku !== after.sku) out.push({ field: 'sku', before: before.sku, after: after.sku });
  return out;
}
