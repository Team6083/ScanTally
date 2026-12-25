import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';

export default defineConfig({
  test: {
    globalSetup: ['./test/integration/global-setup.ts'],
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['test/unit/**/*.test.ts'],
        },
      },
      {
        plugins: [
          cloudflareTest((ctx) => ({
            main: './src/worker/index.ts',
            wrangler: { configPath: './wrangler.example.toml' },
            miniflare: {
              // Deterministic, repo-committed test-only secrets (never used outside this suite),
              // plus the local mock OIDC provider's issuer URL from global-setup.ts.
              bindings: {
                OIDC_CLIENT_SECRET: 'test-oidc-client-secret',
                SESSION_SIGNING_KEY: btoa('test-session-signing-key-0123456'),
                OAUTH_STATE_KEY: btoa('test-oauth-state-key-0123456789a'),
                TOKEN_ENC_KEY: '390wER5grBeHzIWF+t06Fjy21aVn6RO45NHJ/Jtcyf4=',
                OIDC_ISSUER: ctx.inject('mockOidcIssuer'),
                // The mock part-finder lives on the same local server as the mock IdP.
                PART_FINDER_URL: `${ctx.inject('mockOidcIssuer')}/part-finder`,
                PART_FINDER_API_KEY: 'test-part-finder-key',
                // The mock partbook too; its service account is checked by the mock IdP.
                PARTBOOK_BASE_URL: `${ctx.inject('mockOidcIssuer')}/partbook`,
                OIDC_SERVICE_CLIENT_ID: 'test-service-client',
                OIDC_SERVICE_CLIENT_SECRET: btoa('test-service-secret'),
                APP_VERSION: '9.9.9-test',
                APP_COMMIT: 'abc1234test',
                CORS_ALLOWED_ORIGINS: 'https://allowed.example',
              },
            },
          })),
        ],
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          setupFiles: ['./test/integration/apply-migrations.ts'],
        },
      },
    ],
  },
});
