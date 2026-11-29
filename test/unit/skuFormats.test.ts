import { describe, expect, it } from 'vitest';
import { buildSku, findSkuFormat, prefixOptions, sanitizeFieldValue, SKU_FORMATS } from '../../src/shared/skuFormats';

function fmt(id: string) {
  const f = findSkuFormat(id);
  if (!f) throw new Error(`no format ${id}`);
  return f;
}

describe('SKU formats', () => {
  it.each([
    ['wcp', ['1838'], 'WCP-1838'],
    ['andymark', ['0255', '', ''], 'am-0255'],
    ['andymark', ['0255', '', '16T'], 'am-0255_16T'],
    ['andymark', ['3775', 'a', ''], 'am-3775a'],
    ['andymark', ['3775', 'a', '16t'], 'am-3775a_16t'],
    ['andymark', ['0420', '', 'blue'], 'am-0420_blue'],
    ['rev', ['11', '2159', ''], 'REV-11-2159'],
    ['rev', ['11', '2159', 'PK8'], 'REV-11-2159-PK8'],
    ['thriftybot', ['0001', ''], 'TTB-0001'],
    ['gobilda', ['1310', '0016', '4008'], '1310-0016-4008'],
    ['ctre', ['14', '806777'], '14-806777'],
    ['other', ['  ABC 123  '], 'ABC 123'],
  ])('%s %j builds %s', (id, values, expected) => {
    expect(buildSku(fmt(id), values)).toEqual({ ok: true, sku: expected });
  });

  it('every example is a SKU its own format can produce', () => {
    for (const f of SKU_FORMATS) {
      if (!f.example) continue;
      // Re-derive the field values by walking the example along the segments.
      const values: string[] = [];
      let rest = f.example;
      const segs = f.segments;
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i]!;
        if (seg.kind === 'literal') {
          expect(rest.startsWith(seg.text)).toBe(true);
          rest = rest.slice(seg.text.length);
          continue;
        }
        if (seg.prefix) {
          if (!rest.startsWith(seg.prefix)) {
            values.push('');
            continue;
          }
          rest = rest.slice(seg.prefix.length);
        }
        const next = segs[i + 1];
        if (next && next.kind === 'field' && !next.prefix) {
          // Two boxes back to back: this one takes as many characters as it accepts.
          let n = 0;
          while (n < rest.length && n < seg.maxLength && sanitizeFieldValue(seg, rest[n]!) === rest[n]) n++;
          values.push(rest.slice(0, n));
          rest = rest.slice(n);
          continue;
        }
        const stop = next ? (next.kind === 'literal' ? next.text : (next.prefix ?? '')) : '';
        const end = stop ? rest.indexOf(stop) : -1;
        values.push(end >= 0 ? rest.slice(0, end) : rest);
        rest = end >= 0 ? rest.slice(end) : '';
      }
      expect(buildSku(f, values)).toEqual({ ok: true, sku: f.example });
    }
  });

  it('points at the first field that is missing or the wrong length', () => {
    expect(buildSku(fmt('gobilda'), ['1310', '16', '4008'])).toEqual({ ok: false, invalidField: 1 });
    expect(buildSku(fmt('rev'), ['', '2159', ''])).toEqual({ ok: false, invalidField: 0 });
    expect(buildSku(fmt('ctre'), ['14', '80677'])).toEqual({ ok: false, invalidField: 1 });
    expect(buildSku(fmt('other'), ['   '])).toEqual({ ok: false, invalidField: 0 });
  });

  it('rejects characters a field does not accept', () => {
    expect(buildSku(fmt('wcp'), ['18a8'])).toEqual({ ok: false, invalidField: 0 });
    expect(buildSku(fmt('andymark'), ['0255', '', '15-T'])).toEqual({ ok: false, invalidField: 2 });
    expect(buildSku(fmt('andymark'), ['0255', '1', ''])).toEqual({ ok: false, invalidField: 1 });
    expect(buildSku(fmt('andymark'), ['255', '', ''])).toEqual({ ok: false, invalidField: 0 });
  });

  it('sanitizes keystrokes to the field charset and length', () => {
    const [digits] = fmt('ctre').segments;
    if (digits?.kind !== 'field') throw new Error('expected field');
    expect(sanitizeFieldValue(digits, '1a4b9')).toBe('14');
    const other = fmt('other').segments[0];
    if (other?.kind !== 'field') throw new Error('expected field');
    expect(sanitizeFieldValue(other, 'A\u0000B\tC')).toBe('ABC');
  });

  it('lowercases the AndyMark revision letter as it is typed', () => {
    const letter = fmt('andymark').segments[2];
    if (letter?.kind !== 'field') throw new Error('expected field');
    expect(sanitizeFieldValue(letter, 'A1')).toBe('a');
  });

  it('lets the AndyMark variant use a - instead of the default _', () => {
    const am = fmt('andymark');
    expect(buildSku(am, ['3947', '', '063'], [undefined, undefined, '-'])).toEqual({ ok: true, sku: 'am-3947-063' });
    expect(buildSku(am, ['3947', '', '063'], [undefined, undefined, '_'])).toEqual({ ok: true, sku: 'am-3947_063' });
    // A prefix the field doesn't offer falls back to the default; no variant means no separator at all.
    expect(buildSku(am, ['3947', '', '063'], [undefined, undefined, '/'])).toEqual({ ok: true, sku: 'am-3947_063' });
    expect(buildSku(am, ['3947', '', ''], [undefined, undefined, '-'])).toEqual({ ok: true, sku: 'am-3947' });
    const variant = am.segments[3];
    if (variant?.kind !== 'field') throw new Error('expected field');
    expect(prefixOptions(variant)).toEqual(['_', '-']);
  });

  it.each([
    // A spread of the team's AndyMark inventory SKUs (sku-file-maker/sku.csv).
    ['am-0255_16T', ['0255', '', '16T'], '_'],
    ['am-3964h', ['3964', 'h', ''], '_'],
    ['am-2256x', ['2256', 'x', ''], '_'],
    ['am-4181a_25', ['4181', 'a', '25'], '_'],
    ['am-0588_short', ['0588', '', 'short'], '_'],
    ['am-4008_064', ['4008', '', '064'], '_'],
    ['am-3101-2', ['3101', '', '2'], '-'],
  ])('AndyMark %s can be entered', (sku, values, sep) => {
    expect(buildSku(fmt('andymark'), values, [undefined, undefined, sep])).toEqual({ ok: true, sku });
  });
});
