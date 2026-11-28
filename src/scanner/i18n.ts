/**
 * Tiny i18n runtime for the scanner page (no i18next: the bundle budget is tight and the FZ-N1's
 * old Chrome only gets ES2017). Catalogs come from src/shared/i18n; only the `common` and `scanner`
 * namespaces are imported here, so the console catalog never reaches this bundle.
 *
 * - `t(key, params)`: `{name}` interpolation; pass `count` to pick a `key_one` / `key_other` plural.
 * - Locale: first match of navigator.languages (exact, then bare language) among the registered
 *   scanner catalogs, else English. Missing keys in the chosen locale fall back to English.
 */
import { DEFAULT_LOCALE, scannerCatalogs } from '../shared/i18n/locales';
import type { ScannerMessages } from '../shared/i18n/locales';
import type { MessageKey } from '../shared/i18n/keys';
import { browserLanguages, resolveLocale } from '../shared/i18n/resolve';

export type ScannerKey = MessageKey<ScannerMessages>;
export type Params = Record<string, string | number>;

interface Tree {
  [key: string]: string | Tree;
}

const catalogs = scannerCatalogs as unknown as Record<string, Tree>;
let locale = DEFAULT_LOCALE;
type PluralRulesCtor = new (locale: string) => { select(n: number): string };
let pluralRules: { select(n: number): string } | null = null;

function lookup(tree: Tree | undefined, key: string): string | undefined {
  let node: string | Tree | undefined = tree;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = node[part];
  }
  return typeof node === 'string' ? node : undefined;
}

function pluralCategory(count: number): string {
  if (pluralRules) return pluralRules.select(count);
  return count === 1 ? 'one' : 'other';
}

function find(key: string, count: number | undefined): string | undefined {
  for (const code of [locale, DEFAULT_LOCALE]) {
    const tree = catalogs[code];
    if (count !== undefined) {
      const plural = lookup(tree, `${key}_${pluralCategory(count)}`) ?? lookup(tree, `${key}_other`);
      if (plural !== undefined) return plural;
    }
    const plain = lookup(tree, key);
    if (plain !== undefined) return plain;
  }
  return undefined;
}

export function t(key: ScannerKey, params?: Params): string {
  const count = params && typeof params.count === 'number' ? params.count : undefined;
  const template = find(key, count);
  if (template === undefined) return key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

export function getLocale(): string {
  return locale;
}

export function initI18n(preferred: ReadonlyArray<string | null | undefined> = browserLanguages()): void {
  locale = resolveLocale(preferred, Object.keys(catalogs), DEFAULT_LOCALE);
  try {
    // Intl.PluralRules is ES2018 (absent from the ES2017 lib typings and from very old WebViews).
    const Ctor = typeof Intl !== 'undefined' ? (Intl as unknown as { PluralRules?: PluralRulesCtor }).PluralRules : undefined;
    pluralRules = Ctor ? new Ctor(locale) : null;
  } catch {
    pluralRules = null;
  }
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
}

/**
 * Fills the static markup of index.html: `data-i18n="key"` sets textContent and
 * `data-i18n-attr="attr:key;attr2:key2"` sets attributes (placeholder, aria-label, ...).
 */
export function applyStaticTranslations(root: ParentNode = document): void {
  const texts = root.querySelectorAll('[data-i18n]');
  for (let i = 0; i < texts.length; i++) {
    const node = texts[i]!;
    node.textContent = t(node.getAttribute('data-i18n') as ScannerKey);
  }
  const attrs = root.querySelectorAll('[data-i18n-attr]');
  for (let i = 0; i < attrs.length; i++) {
    const node = attrs[i]!;
    for (const pair of (node.getAttribute('data-i18n-attr') ?? '').split(';')) {
      const sep = pair.indexOf(':');
      if (sep > 0) node.setAttribute(pair.slice(0, sep).trim(), t(pair.slice(sep + 1).trim() as ScannerKey));
    }
  }
}
