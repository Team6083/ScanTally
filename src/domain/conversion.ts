/**
 * Conversion rules: regex rewrites of a scanned barcode into a "converted code", with an optional
 * quantity multiplier. Pure, no I/O.
 *
 * Rules are tried in position order and the first enabled match wins. Resolution then runs on the
 * converted code. Templates support `$n`, `$<name>` and `$$` only: this is our own expansion, not
 * String.prototype.replace, so a rule can never use `$&`, `` $` `` or `$'`.
 */

import { toEan13 } from './normalization';

export const MAX_PATTERN_LENGTH = 200;
export const MIN_MULTIPLIER = 1;
export const MAX_MULTIPLIER = 9999;

export type OutputCase = 'none' | 'upper' | 'lower';

export interface ConversionRule {
  id: string;
  position: number;
  pattern: string;
  caseInsensitive: boolean;
  codeTemplate: string;
  qtyTemplate: string | null;
  /** Forces the expanded code template to upper or lower case; 'none' keeps the scanned case. */
  outputCase: OutputCase;
  enabled: boolean;
}

export type ConversionWarning = 'invalid_multiplier';

export interface ConversionResult {
  convertedCode: string;
  /** The rule that matched; null when none did (the input passes through). */
  ruleId: string | null;
  multiplier: number;
  warnings: ConversionWarning[];
  /** The converted code is the empty string: the barcode is unknown with reason conversion_empty. */
  empty: boolean;
}

export interface ConvertOptions {
  /** Barcodes starting with this (when non-empty) are location codes and skip conversion. */
  locationPrefix: string;
  /** The job treats UPC-A and EAN-13 as one: the converted code is widened to EAN-13 like the input was. */
  eanMode: boolean;
}

// --- Templates ---------------------------------------------------------------------------------

type TemplatePart =
  | { kind: 'text'; text: string }
  | { kind: 'index'; index: number; source: string }
  | { kind: 'name'; name: string; source: string };

/**
 * `$1`..`$99`, `$<name>`, `$$`; any other `$` is literal text. A two-digit reference is only read as
 * such when that group exists, otherwise it is `$d` followed by a digit (as in JavaScript).
 */
function parseTemplate(template: string, groupCount: number): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let text = '';
  const flush = () => {
    if (text) parts.push({ kind: 'text', text });
    text = '';
  };

  let i = 0;
  while (i < template.length) {
    const c = template[i] as string;
    const next = template[i + 1];
    if (c !== '$' || next === undefined) {
      text += c;
      i += 1;
    } else if (next === '$') {
      text += '$';
      i += 2;
    } else if (next >= '0' && next <= '9') {
      const two = template.slice(i + 1, i + 3);
      const useTwo = /^\d\d$/.test(two) && Number(two) >= 1 && Number(two) <= groupCount;
      const digits = useTwo ? two : next;
      flush();
      parts.push({ kind: 'index', index: Number(digits), source: `$${digits}` });
      i += 1 + digits.length;
    } else if (next === '<') {
      const close = template.indexOf('>', i + 2);
      if (close === -1) {
        text += c;
        i += 1;
      } else {
        const name = template.slice(i + 2, close);
        flush();
        parts.push({ kind: 'name', name, source: `$<${name}>` });
        i = close + 1;
      }
    } else {
      text += c;
      i += 1;
    }
  }
  flush();
  return parts;
}

interface GroupInfo {
  count: number;
  names: Set<string>;
}

function expand(parts: TemplatePart[], match: RegExpExecArray): string {
  let out = '';
  for (const p of parts) {
    if (p.kind === 'text') out += p.text;
    else if (p.kind === 'index') out += match[p.index] ?? '';
    else out += match.groups?.[p.name] ?? '';
  }
  return out;
}

// --- Validation --------------------------------------------------------------------------------

export type RuleErrorCode =
  | 'pattern_too_long'
  | 'pattern_invalid'
  | 'code_template_unknown_group'
  | 'qty_template_unknown_group';

export interface RuleError {
  code: RuleErrorCode;
  /** pattern_invalid: the engine's message. *_unknown_group: the offending reference, e.g. `$3`. */
  detail?: string;
}

export type RuleInput = Pick<ConversionRule, 'pattern' | 'caseInsensitive' | 'codeTemplate' | 'qtyTemplate'>;

function compilePattern(pattern: string, caseInsensitive: boolean): { regex: RegExp; groups: GroupInfo } | { error: string } {
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, caseInsensitive ? 'i' : '');
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
  // Matching the empty alternative reveals every group, including ones that never participate.
  // Only done after the pattern compiled on its own, so a stray ")" cannot be closed by the wrapper.
  const probe = new RegExp(`(?:${pattern})|`, caseInsensitive ? 'i' : '').exec('') as RegExpExecArray;
  return { regex, groups: { count: probe.length - 1, names: new Set(Object.keys(probe.groups ?? {})) } };
}

function unknownRefs(template: string, groups: GroupInfo): string[] {
  return parseTemplate(template, groups.count).flatMap((p) => {
    if (p.kind === 'index') return p.index >= 1 && p.index <= groups.count ? [] : [p.source];
    if (p.kind === 'name') return groups.names.has(p.name) ? [] : [p.source];
    return [];
  });
}

/** Structured errors for a rule about to be saved; empty when it is valid. */
export function validateRule(rule: RuleInput): RuleError[] {
  if (rule.pattern.length > MAX_PATTERN_LENGTH) return [{ code: 'pattern_too_long' }];
  const compiled = compilePattern(rule.pattern, rule.caseInsensitive);
  if ('error' in compiled) return [{ code: 'pattern_invalid', detail: compiled.error }];

  const errors: RuleError[] = [];
  for (const ref of unknownRefs(rule.codeTemplate, compiled.groups)) {
    errors.push({ code: 'code_template_unknown_group', detail: ref });
  }
  for (const ref of rule.qtyTemplate ? unknownRefs(rule.qtyTemplate, compiled.groups) : []) {
    errors.push({ code: 'qty_template_unknown_group', detail: ref });
  }
  return errors;
}

// --- Conversion --------------------------------------------------------------------------------

interface CompiledRule {
  rule: ConversionRule;
  regex: RegExp;
  codeParts: TemplatePart[];
  qtyParts: TemplatePart[] | null;
}

function compileRules(rules: ConversionRule[]): CompiledRule[] {
  return rules
    .filter((r) => r.enabled)
    .sort((a, b) => a.position - b.position)
    .flatMap((rule): CompiledRule[] => {
      const compiled = compilePattern(rule.pattern, rule.caseInsensitive);
      // A stored rule that no longer compiles is skipped rather than failing every summary.
      if ('error' in compiled) return [];
      return [
        {
          rule,
          regex: compiled.regex,
          codeParts: parseTemplate(rule.codeTemplate, compiled.groups.count),
          qtyParts: rule.qtyTemplate === null ? null : parseTemplate(rule.qtyTemplate, compiled.groups.count),
        },
      ];
    });
}

/** Plain toUpperCase/toLowerCase, not the locale variants: the result must not depend on the runtime's locale. */
function applyOutputCase(code: string, outputCase: OutputCase): string {
  if (outputCase === 'upper') return code.toUpperCase();
  if (outputCase === 'lower') return code.toLowerCase();
  return code;
}

/** Integer 1-9999 written in plain ASCII digits; anything else (sign, decimals, spaces) is invalid. */
function parseMultiplier(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return n >= MIN_MULTIPLIER && n <= MAX_MULTIPLIER ? n : null;
}

function firstMatch(compiled: CompiledRule[], input: string): { c: CompiledRule; match: RegExpExecArray } | null {
  for (const c of compiled) {
    // Patterns have no g/y flag, so exec carries no lastIndex state between inputs.
    const match = c.regex.exec(input);
    if (match) return { c, match };
  }
  return null;
}

/** Compiles the rules once and returns a function to convert many inputs. */
export function createConverter(rules: ConversionRule[], opts: ConvertOptions): (input: string) => ConversionResult {
  const compiled = compileRules(rules);
  return (input) => {
    const hit = opts.locationPrefix.length > 0 && input.startsWith(opts.locationPrefix) ? null : firstMatch(compiled, input);
    if (!hit) return { convertedCode: input, ruleId: null, multiplier: 1, warnings: [], empty: input === '' };

    const cased = applyOutputCase(expand(hit.c.codeParts, hit.match), hit.c.rule.outputCase);
    const convertedCode = opts.eanMode ? toEan13(cased) : cased;

    let multiplier = 1;
    const warnings: ConversionWarning[] = [];
    if (hit.c.qtyParts) {
      const qty = expand(hit.c.qtyParts, hit.match);
      // An optional group that did not match leaves nothing to multiply by: not a mistake.
      if (qty !== '') {
        const parsed = parseMultiplier(qty);
        if (parsed === null) warnings.push('invalid_multiplier');
        else multiplier = parsed;
      }
    }
    return { convertedCode, ruleId: hit.c.rule.id, multiplier, warnings, empty: convertedCode === '' };
  };
}

export function convert(input: string, rules: ConversionRule[], opts: ConvertOptions): ConversionResult {
  return createConverter(rules, opts)(input);
}

export interface ShadowedRule {
  sample: string;
  /** An enabled rule that matches the sample but never gets to apply. */
  ruleId: string;
  /** The earlier rule that won the sample instead. */
  shadowedBy: string;
}

/** For each sample, the enabled rules that match it but lose to an earlier matching rule. */
export function findShadowedRules(samples: string[], rules: ConversionRule[], opts: Pick<ConvertOptions, 'locationPrefix'>): ShadowedRule[] {
  const compiled = compileRules(rules);
  const out: ShadowedRule[] = [];
  for (const sample of samples) {
    if (opts.locationPrefix.length > 0 && sample.startsWith(opts.locationPrefix)) continue;
    const matching = compiled.filter((c) => c.regex.exec(sample));
    const [winner, ...rest] = matching;
    if (!winner) continue;
    for (const c of rest) out.push({ sample, ruleId: c.rule.id, shadowedBy: winner.rule.id });
  }
  return out;
}
