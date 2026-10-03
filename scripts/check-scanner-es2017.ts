import { readFileSync } from 'node:fs';
import { Parser } from 'acorn';

/**
 * CI guard (spec.md "CI (GitHub Actions)"): fails if the built scanner bundle contains syntax
 * newer than ES2017, which the FZ-N1's old Chrome can't run. esbuild's target already downlevels
 * this at build time; this only catches a future build misconfiguration regressing it.
 */
const path = 'public/assets/scanner/app.js';
const code = readFileSync(path, 'utf8');

try {
  Parser.parse(code, { ecmaVersion: 2017, sourceType: 'script' });
} catch (err) {
  console.error(`${path} contains syntax newer than ES2017:`);
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}

console.log(`${path} parses as valid ES2017.`);
