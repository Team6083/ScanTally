import { mkdirSync, writeFileSync } from 'node:fs';
import { stringify } from 'yaml';
import { externalRoutes } from '../src/worker/routes/external';

const document = externalRoutes.getOpenAPI31Document({
  openapi: '3.1.0',
  info: {
    title: 'ScanTally external API',
    version: '1.0.0',
    description: 'Read-only API for external systems to sync ScanTally job results. See docs/api.md for the sync loop.',
  },
  servers: [{ url: '/api/v1' }],
});

mkdirSync('openapi', { recursive: true });
writeFileSync('openapi/openapi.yaml', stringify(document), 'utf8');
console.log('Wrote openapi/openapi.yaml');
