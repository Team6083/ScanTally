/**
 * Vendor SKU formats for typing a SKU by hand on the scanner when a barcode is unknown. Modelled on
 * part-finder's store rules (https://github.com/Team6083/part-finder, rules.py), so a SKU entered
 * here is one part-finder can look up.
 *
 * A format is a row of segments: fixed text the user doesn't type (`WCP-`) and fields they fill in.
 * Bundled into the ES2017 scanner page, so keep this to plain data and ES2017 built-ins.
 */

export type SkuCharset = 'digits' | 'letters' | 'alnum' | 'any';

export interface SkuLiteral {
  kind: 'literal';
  text: string;
}

export interface SkuField {
  kind: 'field';
  charset: SkuCharset;
  minLength: number;
  maxLength: number;
  placeholder: string;
  /** An optional field may be left empty; its `prefix` is then left out too. */
  optional?: boolean;
  /** Text put before the field's value only when the value is not empty (e.g. `_` before an AndyMark variant). */
  prefix?: string;
  /**
   * Other texts the user may pick instead of `prefix` (which stays the default), e.g. AndyMark's
   * `am-3947-063` next to the usual `am-0255_16T`.
   */
  prefixChoices?: string[];
  /** Typed letters are lowercased (AndyMark's revision letter: `am-3775a`). */
  lowercase?: boolean;
  /** Keep the case as typed: the phone keyboard isn't told to capitalize (`_green`, `_short`). */
  keepCase?: boolean;
}

export type SkuSegment = SkuLiteral | SkuField;

export interface SkuFormat {
  id: string;
  /** Store name; shown as is (brand names are not translated). */
  label: string;
  segments: SkuSegment[];
  /** A full SKU in this format, shown as a hint. */
  example: string;
}

/** The SKU field accepts at most this many characters, same as the console's mapping form. */
export const MAX_SKU_LENGTH = 100;

const lit = (text: string): SkuLiteral => ({ kind: 'literal', text });
const digits = (minLength: number, maxLength: number, placeholder: string): SkuField => ({
  kind: 'field',
  charset: 'digits',
  minLength,
  maxLength,
  placeholder,
});
const suffix = (prefix: string, placeholder: string, extra?: Partial<SkuField>): SkuField => ({
  kind: 'field',
  charset: 'alnum',
  minLength: 1,
  maxLength: 20,
  placeholder,
  optional: true,
  prefix,
  ...extra,
});

export const SKU_FORMATS: SkuFormat[] = [
  { id: 'wcp', label: 'WCP', segments: [lit('WCP-'), digits(1, 6, '1838')], example: 'WCP-1838' },
  {
    // am-NNNN, then an optional revision letter (am-3775a, am-2256x), then an optional variant after
    // `_` (am-0255_16T, am-0420_blue, am-4008_064) or, rarely, `-` (am-3947-063).
    id: 'andymark',
    label: 'AndyMark',
    segments: [
      lit('am-'),
      digits(4, 4, '0255'),
      { kind: 'field', charset: 'letters', minLength: 1, maxLength: 1, placeholder: 'a', optional: true, lowercase: true },
      suffix('_', '16T', { prefixChoices: ['-'], keepCase: true }),
    ],
    example: 'am-3775a_16T',
  },
  { id: 'rev', label: 'REV Robotics', segments: [lit('REV-'), digits(2, 2, '11'), lit('-'), digits(4, 4, '2159'), suffix('-', 'PK8')], example: 'REV-11-2159' },
  { id: 'thriftybot', label: 'ThriftyBot', segments: [lit('TTB-'), digits(1, 6, '0001'), suffix('-', 'A')], example: 'TTB-0001' },
  { id: 'gobilda', label: 'goBILDA', segments: [digits(4, 4, '1310'), lit('-'), digits(4, 4, '0016'), lit('-'), digits(4, 4, '4008')], example: '1310-0016-4008' },
  { id: 'ctre', label: 'CTR Electronics', segments: [digits(2, 2, '14'), lit('-'), digits(6, 6, '806777')], example: '14-806777' },
  {
    id: 'other',
    label: 'Other',
    segments: [{ kind: 'field', charset: 'any', minLength: 1, maxLength: MAX_SKU_LENGTH, placeholder: 'SKU' }],
    example: '',
  },
];

export function findSkuFormat(id: string | null | undefined): SkuFormat | undefined {
  for (const f of SKU_FORMATS) if (f.id === id) return f;
  return undefined;
}

const CHARSET_STRIP: Record<SkuCharset, RegExp> = {
  digits: /[^0-9]/g,
  letters: /[^A-Za-z]/g,
  alnum: /[^A-Za-z0-9]/g,
  // Control characters only; trimming happens when the SKU is built.
  // eslint-disable-next-line no-control-regex
  any: /[\u0000-\u001f\u007f]/g,
};

/** Drops characters a field doesn't accept and caps its length, for use on every keystroke. */
export function sanitizeFieldValue(field: SkuField, value: string): string {
  const clean = value.replace(CHARSET_STRIP[field.charset], '').slice(0, field.maxLength);
  return field.lowercase ? clean.toLowerCase() : clean;
}

/** The texts a field's prefix can be, default first; empty for a field without a prefix. */
export function prefixOptions(field: SkuField): string[] {
  if (field.prefix === undefined) return [];
  return [field.prefix].concat(field.prefixChoices ?? []);
}

export function fields(format: SkuFormat): SkuField[] {
  const out: SkuField[] = [];
  for (const s of format.segments) if (s.kind === 'field') out.push(s);
  return out;
}

export type BuildSkuResult = { ok: true; sku: string } | { ok: false; invalidField: number };

/**
 * Joins the typed field values (one per field, in order) into the SKU. Fails on the first field whose
 * value is missing or the wrong length, so the UI can point at it. `prefixes` (one per field, may be
 * sparse) picks a field's prefix among its `prefixOptions`; anything else falls back to the default.
 */
export function buildSku(format: SkuFormat, values: string[], prefixes: (string | undefined)[] = []): BuildSkuResult {
  let sku = '';
  let index = 0;
  for (const segment of format.segments) {
    if (segment.kind === 'literal') {
      sku += segment.text;
      continue;
    }
    const raw = values[index] ?? '';
    const value = segment.charset === 'any' ? raw.trim() : raw;
    const fieldIndex = index;
    index++;
    if (value === '' && segment.optional) continue;
    if (value !== sanitizeFieldValue(segment, value) || value.length < segment.minLength || value.length > segment.maxLength) {
      return { ok: false, invalidField: fieldIndex };
    }
    const picked = prefixes[fieldIndex];
    const prefix = picked !== undefined && prefixOptions(segment).indexOf(picked) >= 0 ? picked : (segment.prefix ?? '');
    sku += prefix + value;
  }
  if (sku.length === 0 || sku.length > MAX_SKU_LENGTH) return { ok: false, invalidField: 0 };
  return { ok: true, sku };
}
