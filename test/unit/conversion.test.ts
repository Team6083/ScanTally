import { describe, expect, it } from 'vitest';
import { convert, createConverter, findShadowedRules, validateRule, type ConversionRule, type ConvertOptions } from '../../src/domain/conversion';

function rule(partial: Partial<ConversionRule> & Pick<ConversionRule, 'pattern'>): ConversionRule {
  return { id: 'r1', position: 1, caseInsensitive: false, codeTemplate: '$1', qtyTemplate: null, outputCase: 'none', enabled: true, ...partial };
}

const opts: ConvertOptions = { locationPrefix: 'LOC-', eanMode: false };

describe('validateRule', () => {
  const base = { pattern: '^(a)(?<n>b)$', caseInsensitive: false, codeTemplate: '$1$<n>', qtyTemplate: null };

  it.each([
    ['a valid rule', base, []],
    ['a rule without groups', { ...base, pattern: '^abc$', codeTemplate: 'XYZ' }, []],
    ['$$ is a literal dollar, not a reference', { ...base, codeTemplate: '$$5' }, []],
    ['a $ that starts nothing is literal', { ...base, codeTemplate: 'a$' }, []],
    ['pattern of exactly 200 chars', { ...base, pattern: 'a'.repeat(200), codeTemplate: 'x' }, []],
    ['pattern over 200 chars', { ...base, pattern: 'a'.repeat(201) }, [{ code: 'pattern_too_long' }]],
    ['pattern that does not compile', { ...base, pattern: '(' }, [{ code: 'pattern_invalid' }]],
    ['a stray ) is not closed by our probe', { ...base, pattern: 'a)(b' }, [{ code: 'pattern_invalid' }]],
    ['code template referencing a missing index', { ...base, codeTemplate: '$3' }, [{ code: 'code_template_unknown_group', detail: '$3' }]],
    ['$0 is not a group reference', { ...base, codeTemplate: '$0' }, [{ code: 'code_template_unknown_group', detail: '$0' }]],
    ['code template referencing a missing name', { ...base, codeTemplate: '$<x>' }, [{ code: 'code_template_unknown_group', detail: '$<x>' }]],
    ['qty template referencing a missing group', { ...base, qtyTemplate: '$2$7' }, [{ code: 'qty_template_unknown_group', detail: '$7' }]],
    ['qty template naming an existing group', { ...base, qtyTemplate: '$<n>' }, []],
    ['both templates wrong', { ...base, codeTemplate: '$9', qtyTemplate: '$8' }, [
      { code: 'code_template_unknown_group', detail: '$9' },
      { code: 'qty_template_unknown_group', detail: '$8' },
    ]],
  ])('%s', (_name, input, expected) => {
    // The engine's message for an invalid pattern varies by runtime, so only its code is compared.
    const errors = validateRule(input).map((e) => (e.code === 'pattern_invalid' ? { code: e.code } : e));
    expect(errors).toEqual(expected);
  });

  it('counts named groups as numbered groups too', () => {
    expect(validateRule({ pattern: '(?<x>a)(b)', caseInsensitive: false, codeTemplate: '$1$2', qtyTemplate: null })).toEqual([]);
    expect(validateRule({ pattern: '(?<x>a)(b)', caseInsensitive: false, codeTemplate: '$3', qtyTemplate: null })).toHaveLength(1);
  });
});

describe('convert: matching', () => {
  it.each([
    ['no rules passes the input through', [], 'ABC', { convertedCode: 'ABC', ruleId: null, multiplier: 1 }],
    ['no match passes the input through', [rule({ pattern: '^x(\\d+)$' })], 'ABC', { convertedCode: 'ABC', ruleId: null, multiplier: 1 }],
    ['a match rewrites the code', [rule({ pattern: '^x(\\d+)$', codeTemplate: 'N$1' })], 'x42', { convertedCode: 'N42', ruleId: 'r1', multiplier: 1 }],
    ['the pattern decides anchoring: unanchored matches inside', [rule({ pattern: '(\\d+)', codeTemplate: 'N$1' })], 'ab12cd', { convertedCode: 'N12', ruleId: 'r1', multiplier: 1 }],
    ['anchored pattern does not match inside', [rule({ pattern: '^(\\d+)$', codeTemplate: 'N$1' })], 'ab12cd', { convertedCode: 'ab12cd', ruleId: null, multiplier: 1 }],
    ['case-sensitive by default', [rule({ pattern: '^am(\\d+)$', codeTemplate: 'AM$1' })], 'AM1', { convertedCode: 'AM1', ruleId: null, multiplier: 1 }],
    ['case-insensitive when asked', [rule({ pattern: '^am(\\d+)$', codeTemplate: 'AM$1', caseInsensitive: true })], 'aM1', { convertedCode: 'AM1', ruleId: 'r1', multiplier: 1 }],
    ['named group', [rule({ pattern: '^(?<n>\\d+)$', codeTemplate: 'P-$<n>' })], '77', { convertedCode: 'P-77', ruleId: 'r1', multiplier: 1 }],
    ['$$ is a literal dollar', [rule({ pattern: '^(\\d+)$', codeTemplate: '$$$1' })], '5', { convertedCode: '$5', ruleId: 'r1', multiplier: 1 }],
    ['replace specials are not special', [rule({ pattern: '^(a)$', codeTemplate: "$&$`$'$1" })], 'a', { convertedCode: "$&$`$'a", ruleId: 'r1', multiplier: 1 }],
    ['a group that did not participate expands to empty', [rule({ pattern: '^a(b)?$', codeTemplate: 'x$1y' })], 'a', { convertedCode: 'xy', ruleId: 'r1', multiplier: 1 }],
    ['$10 is group 10 only when it exists, else $1 then 0', [rule({ pattern: '^(a)$', codeTemplate: '$10' })], 'a', { convertedCode: 'a0', ruleId: 'r1', multiplier: 1 }],
    ['a reference to a missing group expands to empty', [rule({ pattern: '^a$', codeTemplate: 'x$2' })], 'a', { convertedCode: 'x', ruleId: 'r1', multiplier: 1 }],
  ] as const)('%s', (_name, rules, input, expected) => {
    expect(convert(input, [...rules], opts)).toMatchObject(expected);
  });

  it('first match wins by position, whatever the array order', () => {
    const rules = [
      rule({ id: 'late', position: 2, pattern: '^(\\w+)$', codeTemplate: 'LATE-$1' }),
      rule({ id: 'early', position: 1, pattern: '^(\\w+)$', codeTemplate: 'EARLY-$1' }),
    ];
    expect(convert('x', rules, opts)).toMatchObject({ ruleId: 'early', convertedCode: 'EARLY-x' });
  });

  it('does not fall through to a later rule once one matched, even if its output is useless', () => {
    const rules = [
      rule({ id: 'a', position: 1, pattern: '^(x)$', codeTemplate: '' }),
      rule({ id: 'b', position: 2, pattern: '^x$', codeTemplate: 'B' }),
    ];
    expect(convert('x', rules, opts)).toMatchObject({ ruleId: 'a', empty: true });
  });

  it('skips disabled rules', () => {
    const rules = [
      rule({ id: 'off', position: 1, enabled: false, pattern: '^x$', codeTemplate: 'OFF' }),
      rule({ id: 'on', position: 2, pattern: '^x$', codeTemplate: 'ON' }),
    ];
    expect(convert('x', rules, opts)).toMatchObject({ ruleId: 'on', convertedCode: 'ON' });
  });

  it('skips a stored rule that no longer compiles', () => {
    const rules = [rule({ id: 'bad', position: 1, pattern: '(' }), rule({ id: 'ok', position: 2, pattern: '^x$', codeTemplate: 'OK' })];
    expect(convert('x', rules, opts)).toMatchObject({ ruleId: 'ok' });
  });

  it('is stable across repeated conversions (no regex state leaks)', () => {
    const convertOne = createConverter([rule({ pattern: '^(\\d+)$', codeTemplate: 'N$1' })], opts);
    expect(convertOne('1').convertedCode).toBe('N1');
    expect(convertOne('1').convertedCode).toBe('N1');
    expect(convertOne('2').convertedCode).toBe('N2');
  });

  it('empty input with no rule is flagged empty only when the input itself is empty', () => {
    expect(convert('', [], opts).empty).toBe(true);
    expect(convert('a', [], opts).empty).toBe(false);
  });
});

describe('convert: location prefix', () => {
  const catchAll = [rule({ pattern: '^(.*)$', codeTemplate: 'X$1' })];
  it('skips conversion for barcodes with the prefix', () => {
    expect(convert('LOC-A1', catchAll, opts)).toEqual({ convertedCode: 'LOC-A1', ruleId: null, multiplier: 1, warnings: [], empty: false });
  });
  it('converts them when the prefix is empty', () => {
    expect(convert('LOC-A1', catchAll, { ...opts, locationPrefix: '' }).convertedCode).toBe('XLOC-A1');
  });
  it('the prefix is case-sensitive and only a prefix', () => {
    expect(convert('loc-A1', catchAll, opts).ruleId).toBe('r1');
    expect(convert('aLOC-A1', catchAll, opts).ruleId).toBe('r1');
  });
});

describe('convert: multiplier', () => {
  const withQty = (qtyTemplate: string | null) => [rule({ pattern: '^(\\d+)(?:x(.*))?$', codeTemplate: 'C$1', qtyTemplate })];

  it.each([
    ['no qty template', null, '5x7', 1, []],
    ['a plain integer', '$2', '5x7', 7, []],
    ['the lower bound', '$2', '5x1', 1, []],
    ['the upper bound', '$2', '5x9999', 9999, []],
    ['leading zeros are still an integer', '$2', '5x0007', 7, []],
    ['optional group not matched: 1 without a warning', '$2', '5', 1, []],
    ['group matched but empty: 1 without a warning', '$2', '5x', 1, []],
    ['zero', '$2', '5x0', 1, ['invalid_multiplier']],
    ['over the limit', '$2', '5x10000', 1, ['invalid_multiplier']],
    ['non-digits', '$2', '5xabc', 1, ['invalid_multiplier']],
    ['a leading minus', '$2', '5x-3', 1, ['invalid_multiplier']],
    ['a leading plus', '$2', '5x+3', 1, ['invalid_multiplier']],
    ['a decimal', '$2', '5x2.5', 1, ['invalid_multiplier']],
    ['surrounding space', '$2', '5x 3', 1, ['invalid_multiplier']],
    ['a literal template', '3', '5', 3, []],
    ['a literal template that is invalid', '0', '5', 1, ['invalid_multiplier']],
  ] as const)('%s', (_name, qty, input, multiplier, warnings) => {
    const result = convert(input, withQty(qty), opts);
    expect(result.multiplier).toBe(multiplier);
    expect(result.warnings).toEqual(warnings);
    expect(result.convertedCode).toBe(`C5`);
  });
});

describe('convert: empty converted code', () => {
  it('flags a rule whose output is empty', () => {
    const rules = [rule({ pattern: '^x(\\d+)?$', codeTemplate: '$1' })];
    expect(convert('x', rules, opts)).toMatchObject({ convertedCode: '', empty: true, ruleId: 'r1' });
    expect(convert('x5', rules, opts)).toMatchObject({ convertedCode: '5', empty: false });
  });
});

describe('convert: UPC/EAN mode', () => {
  const twelve = [rule({ pattern: '^ean(\\d+)$', codeTemplate: '$1' })];
  it('widens a 12-digit output to EAN-13 so it matches mappings keyed by barcode_ean', () => {
    expect(convert('ean012345678905', twelve, { ...opts, eanMode: true }).convertedCode).toBe('0012345678905');
  });
  it('leaves it alone in norm mode', () => {
    expect(convert('ean012345678905', twelve, opts).convertedCode).toBe('012345678905');
  });
  it('leaves non-12-digit outputs alone', () => {
    expect(convert('ean123', twelve, { ...opts, eanMode: true }).convertedCode).toBe('123');
  });
  it('widens a pass-through 12-digit input too (idempotent on an input already widened)', () => {
    expect(convert('0012345678905', [], { ...opts, eanMode: true }).convertedCode).toBe('0012345678905');
  });
});

describe('convert: output case', () => {
  const ci = { pattern: '^([a-z]+)-(\\d+)$', caseInsensitive: true, codeTemplate: '$1$2' } as const;
  const run = (outputCase: ConversionRule['outputCase'], input: string, o: ConvertOptions = opts) => convert(input, [rule({ ...ci, outputCase })], o);

  it.each(['ab-12', 'AB-12', 'Ab-12'])('upper: %s -> AB12', (input) => {
    expect(run('upper', input).convertedCode).toBe('AB12');
  });

  it.each(['ab-12', 'AB-12', 'Ab-12'])('lower: %s -> ab12', (input) => {
    expect(run('lower', input).convertedCode).toBe('ab12');
  });

  it('none keeps the scanned case', () => {
    expect(run('none', 'Ab-12').convertedCode).toBe('Ab12');
  });

  it('leaves a barcode no rule matches untouched', () => {
    expect(run('upper', 'xyz')).toMatchObject({ convertedCode: 'xyz', ruleId: null });
  });

  it('applies before EAN widening', () => {
    const r = convert('x-123456789012', [rule({ pattern: '^x-(\\d+)$', outputCase: 'upper' })], { ...opts, eanMode: true });
    expect(r.convertedCode).toBe('0123456789012');
  });

  it('does not change the multiplier', () => {
    const r = convert('A-3', [rule({ pattern: '^(a)-(\\d)$', caseInsensitive: true, codeTemplate: '$1', qtyTemplate: '$2', outputCase: 'lower' })], opts);
    expect(r).toMatchObject({ convertedCode: 'a', multiplier: 3, warnings: [] });
  });
});

describe('convert: AndyMark labels', () => {
  const andymark = rule({
    pattern: '^am-?(\\d{4}[a-z]?(?:_[a-z0-9]+)?)(?:#qty(\\d+)#?)?$',
    caseInsensitive: true,
    codeTemplate: 'am-$1',
    qtyTemplate: '$2',
    outputCase: 'lower',
  });

  it.each([
    ['AM-3071', 'am-3071', 1],
    ['AM-3060B', 'am-3060b', 1],
    ['AM-3082_WIRE', 'am-3082_wire', 1],
    ['AM-4258A', 'am-4258a', 1],
    ['AM-3748#QTY1#', 'am-3748', 1],
    ['AM-3833_4', 'am-3833_4', 1],
    ['AM-2343#QTY1#', 'am-2343', 1],
    ['AM-2343A#QTY1#', 'am-2343a', 1],
    ['AM-2343A#QTY1', 'am-2343a', 1],
    ['AM-2343A#QTY5#', 'am-2343a', 5],
  ])('%s -> %s x%d', (input, convertedCode, multiplier) => {
    expect(convert(input, [andymark], opts)).toMatchObject({ convertedCode, multiplier, warnings: [], ruleId: 'r1' });
  });
});

describe('spec acceptance example', () => {
  const am = [rule({ id: 'am', pattern: '^am-?(\\d+)(?:#QTY(\\d+))?$', caseInsensitive: true, codeTemplate: 'AM$1', qtyTemplate: '$2' })];

  it.each(['am-1234', 'AM1234', 'AM-1234'])('%s -> AM1234 x1 without a warning', (input) => {
    expect(convert(input, am, opts)).toEqual({ convertedCode: 'AM1234', ruleId: 'am', multiplier: 1, warnings: [], empty: false });
  });

  it('AM-1234#QTY5 -> AM1234 x5, and a scan quantity of 3 counts 15', () => {
    const result = convert('AM-1234#QTY5', am, opts);
    expect(result).toMatchObject({ convertedCode: 'AM1234', multiplier: 5, warnings: [] });
    expect(3 * result.multiplier).toBe(15);
  });

  it('#QTY0 is x1 with the invalid_multiplier warning', () => {
    expect(convert('AM-1234#QTY0', am, opts)).toMatchObject({ convertedCode: 'AM1234', multiplier: 1, warnings: ['invalid_multiplier'] });
  });
});

describe('findShadowedRules', () => {
  const rules = [
    rule({ id: 'a', position: 1, pattern: '^am' }),
    rule({ id: 'b', position: 2, pattern: '^am-' }),
    rule({ id: 'c', position: 3, pattern: '^zz' }),
    rule({ id: 'off', position: 0.5, enabled: false, pattern: '^am' }),
    rule({ id: 'd', position: 4, pattern: 'm' }),
  ];

  it('reports enabled rules that match a sample but lose to an earlier one', () => {
    expect(findShadowedRules(['am-1'], rules, opts)).toEqual([
      { sample: 'am-1', ruleId: 'b', shadowedBy: 'a' },
      { sample: 'am-1', ruleId: 'd', shadowedBy: 'a' },
    ]);
  });

  it('reports nothing for samples that only one rule matches or none', () => {
    expect(findShadowedRules(['zz9', 'nothing'], rules, opts)).toEqual([]);
  });

  it('works per sample', () => {
    expect(findShadowedRules(['am1', 'zz-m'], rules, opts)).toEqual([
      { sample: 'am1', ruleId: 'd', shadowedBy: 'a' },
      { sample: 'zz-m', ruleId: 'd', shadowedBy: 'c' },
    ]);
  });

  it('ignores location codes, which never convert', () => {
    expect(findShadowedRules(['LOC-am'], [rule({ id: 'x', pattern: 'am' }), rule({ id: 'y', position: 2, pattern: 'am' })], opts)).toEqual([]);
  });
});
