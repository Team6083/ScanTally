import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as en from '../../src/shared/i18n/en';
import { DEFAULT_LOCALE, consoleCatalogs, scannerCatalogs } from '../../src/shared/i18n/locales';
import { resolveLocale } from '../../src/shared/i18n/resolve';

interface Tree {
  [key: string]: string | Tree;
}

const catalog: Tree = { common: en.common, scanner: en.scanner, console: en.consoleNs };

function node(tree: Tree, path: string): string | Tree | undefined {
  let cur: string | Tree | undefined = tree;
  for (const part of path.split('.')) {
    if (typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

/** A key is present when it is a string leaf, or has plural variants (`key_other`). */
function hasKey(tree: Tree, key: string): boolean {
  return typeof node(tree, key) === 'string' || typeof node(tree, `${key}_other`) === 'string';
}

function leafKeys(tree: Tree, prefix = ''): string[] {
  return Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [`${prefix}${k}`] : leafKeys(v, `${prefix}${k}.`)));
}

function sourceFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full, exts));
    else if (exts.some((e) => name.endsWith(e))) out.push(full);
  }
  return out;
}

const KEY_LITERAL = /['"`]((?:common|scanner|console)\.[A-Za-z0-9_.]*[A-Za-z0-9_])['"`]/g;
const KEY_TEMPLATE_PREFIX = /`((?:common|scanner|console)\.[A-Za-z0-9_.]*\.)\$\{/g;
const DATA_I18N = /data-i18n="([^"]+)"/g;
const DATA_I18N_ATTR = /data-i18n-attr="([^"]+)"/g;

function usedKeys(file: string): { literals: string[]; templatePrefixes: string[] } {
  const text = readFileSync(file, 'utf8');
  const literals = [...text.matchAll(KEY_LITERAL)].map((m) => m[1]!);
  const templatePrefixes = [...text.matchAll(KEY_TEMPLATE_PREFIX)].map((m) => m[1]!.slice(0, -1));
  for (const m of text.matchAll(DATA_I18N)) literals.push(m[1]!);
  for (const m of text.matchAll(DATA_I18N_ATTR)) {
    for (const pair of m[1]!.split(';')) literals.push(pair.slice(pair.indexOf(':') + 1).trim());
  }
  return { literals, templatePrefixes };
}

describe('English catalog', () => {
  it('is non-empty and contains only strings', () => {
    const keys = leafKeys(catalog);
    expect(keys.length).toBeGreaterThan(100);
    for (const key of keys) expect(typeof node(catalog, key)).toBe('string');
  });

  it('has a matching _one/_other pair for every plural key', () => {
    const keys = leafKeys(catalog);
    for (const key of keys.filter((k) => k.endsWith('_one'))) {
      expect(keys, `${key} has no _other`).toContain(`${key.slice(0, -4)}_other`);
    }
  });
});

describe.each([
  ['console', 'src/console', ['.ts', '.tsx']],
  ['scanner', 'src/scanner', ['.ts', '.html']],
] as const)('message keys used by %s source', (name, dir, exts) => {
  // The i18n runtime modules only mention keys in documentation comments.
  const files = sourceFiles(dir, [...exts]).filter((f) => !/[\\/]i18n(ext)?\.(d\.)?ts$/.test(f));

  it('finds source files to scan', () => {
    expect(files.length).toBeGreaterThan(3);
    // Guards against the key regexes silently matching nothing.
    const total = files.reduce((n, f) => n + usedKeys(f).literals.length, 0);
    expect(total).toBeGreaterThan(name === 'console' ? 100 : 20);
  });

  it('only references keys that exist in the en catalog', () => {
    const missing: string[] = [];
    for (const file of files) {
      const { literals, templatePrefixes } = usedKeys(file);
      for (const key of literals) if (!hasKey(catalog, key)) missing.push(`${relative('.', file)}: ${key}`);
      for (const prefix of templatePrefixes) {
        if (typeof node(catalog, prefix) !== 'object') missing.push(`${relative('.', file)}: ${prefix}.\${...}`);
      }
    }
    expect(missing).toEqual([]);
  });

  if (name === 'scanner') {
    it('uses only the scanner and common namespaces (keeps the console catalog out of the bundle)', () => {
      const outside: string[] = [];
      for (const file of files) {
        const { literals, templatePrefixes } = usedKeys(file);
        for (const key of [...literals, ...templatePrefixes]) {
          if (!key.startsWith('scanner.') && !key.startsWith('common.')) outside.push(`${relative('.', file)}: ${key}`);
        }
      }
      expect(outside).toEqual([]);
    });
  }
});

describe('registered locales', () => {
  it('registers English in both maps', () => {
    expect(Object.keys(consoleCatalogs)).toContain(DEFAULT_LOCALE);
    expect(Object.keys(scannerCatalogs)).toContain(DEFAULT_LOCALE);
  });

  it('every locale defines every English key (plural variants may differ per language)', () => {
    const base = (k: string) => k.replace(/_(zero|one|two|few|many|other)$/, '');
    const enKeys = new Set(leafKeys(catalog).map(base));
    for (const [code, c] of Object.entries(consoleCatalogs)) {
      const have = new Set(leafKeys(c as Tree).map(base));
      const wanted = [...enKeys].filter((k) => k.startsWith('common.') || k.startsWith('console.'));
      expect(
        wanted.filter((k) => !have.has(k)),
        `console/${code} is missing keys`,
      ).toEqual([]);
    }
    for (const [code, c] of Object.entries(scannerCatalogs)) {
      const have = new Set(leafKeys(c as Tree).map(base));
      const wanted = [...enKeys].filter((k) => k.startsWith('common.') || k.startsWith('scanner.'));
      expect(
        wanted.filter((k) => !have.has(k)),
        `scanner/${code} is missing keys`,
      ).toEqual([]);
    }
  });
});

describe('resolveLocale', () => {
  const available = ['en', 'zh-TW'];
  it('matches exactly, case-insensitively', () => {
    expect(resolveLocale(['zh-tw'], available, 'en')).toBe('zh-TW');
  });
  it('falls back to the bare language', () => {
    expect(resolveLocale(['en-US'], available, 'en')).toBe('en');
  });
  it('honours preference order and skips unsupported locales', () => {
    expect(resolveLocale(['fr-FR', 'zh-TW', 'en'], available, 'en')).toBe('zh-TW');
  });
  it('falls back when nothing matches or input is empty', () => {
    expect(resolveLocale(['fr', null, undefined], available, 'en')).toBe('en');
    expect(resolveLocale([], available, 'en')).toBe('en');
  });
});
