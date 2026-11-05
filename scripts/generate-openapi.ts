import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stringify } from 'yaml';
import { externalRoutes } from '../src/worker/routes/external';

const OUTPUT = 'api/openapi.yaml';

const document = externalRoutes.getOpenAPI31Document({
  openapi: '3.1.0',
  info: {
    title: 'ScanTally external API',
    version: '1.0.0',
    description: 'Read-only API for external systems to sync ScanTally job results. See the README for the sync loop.',
  },
  servers: [{ url: '/api/v1' }],
});
const generated = stringify(document);

// `--check` is the CI mode: fail when the committed file no longer matches the routes' schemas.
if (process.argv.includes('--check')) {
  const committed = existsSync(OUTPUT) ? readFileSync(OUTPUT, 'utf8') : null;
  if (committed !== generated) {
    console.error(`${OUTPUT} is out of date. Run \`npm run openapi:generate\` and commit the result.`);
    process.exit(1);
  }
  console.log(`${OUTPUT} is up to date`);
} else {
  mkdirSync('api', { recursive: true });
  writeFileSync(OUTPUT, generated, 'utf8');
  console.log(`Wrote ${OUTPUT}`);
}
