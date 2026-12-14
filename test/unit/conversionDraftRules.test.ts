import { describe, expect, it } from 'vitest';
import type { ConversionRuleDto, ConversionTestResult } from '../../src/console/api/types';
import {
  NEW_DRAFT_ID,
  changedFields,
  groupRuleErrors,
  invalidRuleErrors,
  isTestCurrent,
  matchingKey,
  moveId,
  needsTest,
  parseSamples,
  patchFor,
  ruleSetReordered,
  ruleSetWithDraft,
  ruleSetWithEnabled,
  ruleSetWithout,
  testedSamplesOf,
  toDraftRule,
} from '../../src/console/routes/conversionRules/draftRules';

const rule = (id: string, over: Partial<ConversionRuleDto> = {}): ConversionRuleDto => ({
  id,
  position: 1,
  name: `rule ${id}`,
  pattern: '^0+(\\d+)$',
  caseInsensitive: false,
  codeTemplate: '$1',
  qtyTemplate: null,
  outputCase: 'none',
  enabled: true,
  createdBySub: 's',
  updatedBySub: 's',
  createdAt: '',
  updatedAt: '',
  ...over,
});

const rules = [rule('a'), rule('b'), rule('c', { enabled: false })];

describe('would-be rule sets', () => {
  it('replaces the edited rule in place', () => {
    const draft = { ...toDraftRule(rules[1]!), pattern: 'x' };
    const set = ruleSetWithDraft(rules, draft);
    expect(set.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(set[1]!.pattern).toBe('x');
    expect(set[2]!.enabled).toBe(false);
  });

  it('appends a new rule last under the draft label', () => {
    const set = ruleSetWithDraft(rules, { name: 'n', pattern: 'p', codeTemplate: 'c', qtyTemplate: null, enabled: true, caseInsensitive: false });
    expect(set.map((r) => r.id)).toEqual(['a', 'b', 'c', NEW_DRAFT_ID]);
  });

  it('drops, toggles and reorders', () => {
    expect(ruleSetWithout(rules, 'b').map((r) => r.id)).toEqual(['a', 'c']);
    expect(ruleSetWithEnabled(rules, 'c', true).map((r) => r.enabled)).toEqual([true, true, true]);
    expect(ruleSetWithEnabled(rules, 'a', false).map((r) => r.enabled)).toEqual([false, true, false]);
    expect(ruleSetReordered(rules, ['c', 'a', 'b']).map((r) => r.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('moveId', () => {
  const ids = ['a', 'b', 'c'];
  it('moves an element and clamps the target', () => {
    expect(moveId(ids, 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveId(ids, 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveId(ids, 1, 99)).toEqual(['a', 'c', 'b']);
  });
  it('returns the same array when nothing moves', () => {
    expect(moveId(ids, 1, 1)).toBe(ids);
    expect(moveId(ids, 0, -1)).toBe(ids);
    expect(moveId(ids, 5, 0)).toBe(ids);
  });
});

describe('tested since the last change', () => {
  const original = rule('a');
  const draft = toDraftRule(original);

  it('needs a test for new rules and for changed matching fields only', () => {
    expect(needsTest(null, draft)).toBe(true);
    expect(needsTest(original, draft)).toBe(false);
    expect(needsTest(original, { ...draft, name: 'renamed', enabled: false })).toBe(false);
    expect(needsTest(original, { ...draft, pattern: 'x' })).toBe(true);
    expect(needsTest(original, { ...draft, caseInsensitive: true })).toBe(true);
    expect(needsTest(original, { ...draft, codeTemplate: '$0' })).toBe(true);
    expect(needsTest(original, { ...draft, qtyTemplate: '$1' })).toBe(true);
    expect(needsTest(original, { ...draft, outputCase: 'upper' })).toBe(true);
    expect(needsTest(original, { ...draft, outputCase: 'none' })).toBe(false);
  });

  it('puts outputCase in the matching key and the patch', () => {
    expect(matchingKey({ ...draft, outputCase: 'upper' })).not.toBe(matchingKey(draft));
    expect(matchingKey({ ...draft, outputCase: undefined })).toBe(matchingKey(draft));
    expect(patchFor(original, { ...draft, outputCase: 'lower' })).toEqual({ outputCase: 'lower' });
    expect(patchFor(original, draft)).toEqual({});
  });

  it('treats an empty quantity template as none', () => {
    expect(matchingKey({ ...draft, qtyTemplate: '' })).toBe(matchingKey({ ...draft, qtyTemplate: null }));
  });

  it('is only current for the key it ran with and when a valid sample was tried', () => {
    const tested = { key: matchingKey(draft), samples: ['001'] };
    expect(isTestCurrent(tested, draft)).toBe(true);
    expect(isTestCurrent(tested, { ...draft, pattern: 'changed' })).toBe(false);
    expect(isTestCurrent({ ...tested, samples: [] }, draft)).toBe(false);
    expect(isTestCurrent(null, draft)).toBe(false);
    // Changing it back makes the earlier test count again.
    expect(isTestCurrent(tested, { ...draft, pattern: 'changed' })).toBe(false);
    expect(isTestCurrent(tested, { ...draft, pattern: original.pattern })).toBe(true);
  });

  it('keeps only the samples the test could try', () => {
    const results = [
      { input: '001', error: null },
      { input: '', error: 'empty' },
    ] as ConversionTestResult[];
    expect(testedSamplesOf(results)).toEqual(['001']);
  });
});

describe('patchFor', () => {
  const original = rule('a', { qtyTemplate: '$1' });
  it('sends only what changed', () => {
    expect(patchFor(original, toDraftRule(original))).toEqual({});
    expect(patchFor(original, { ...toDraftRule(original), name: 'x', enabled: false })).toEqual({ name: 'x', enabled: false });
    expect(patchFor(original, { ...toDraftRule(original), qtyTemplate: '' })).toEqual({ qtyTemplate: null });
  });
});

describe('parseSamples', () => {
  it('trims, drops blanks and duplicates, and caps at 200', () => {
    expect(parseSamples(' a \r\n\nb\na\n')).toEqual(['a', 'b']);
    expect(parseSamples(Array.from({ length: 300 }, (_, i) => `s${i}`).join('\n'))).toHaveLength(200);
  });
});

describe('API errors', () => {
  it('groups rule errors by field', () => {
    expect(
      groupRuleErrors([
        { code: 'pattern_invalid', detail: 'x' },
        { code: 'code_template_unknown_group', detail: '$3' },
        { code: 'qty_template_unknown_group', detail: '$4' },
        { code: 'pattern_too_long' },
      ]),
    ).toEqual({
      pattern: [{ code: 'pattern_invalid', detail: 'x' }, { code: 'pattern_too_long' }],
      codeTemplate: [{ code: 'code_template_unknown_group', detail: '$3' }],
      qtyTemplate: [{ code: 'qty_template_unknown_group', detail: '$4' }],
    });
  });

  it('reads invalid_rule details', () => {
    expect(invalidRuleErrors({ errors: [{ index: 0, errors: [{ code: 'pattern_invalid' }] }, { errors: [{ code: 'pattern_too_long' }] }] })).toHaveLength(2);
    expect(invalidRuleErrors({})).toEqual([]);
    expect(invalidRuleErrors(undefined)).toEqual([]);
  });
});

describe('changedFields', () => {
  it('lists only the differing parts', () => {
    const o = { convertedCode: 'A', multiplier: 1, sku: null, lineType: 'unknown' as const };
    expect(changedFields({ jobId: 'j', jobName: 'J', barcode: 'b', before: o, after: { ...o, multiplier: 6, sku: 'S' } })).toEqual([
      { field: 'multiplier', before: '1', after: '6' },
      { field: 'sku', before: null, after: 'S' },
    ]);
  });
});
