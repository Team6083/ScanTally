import { applyD1Migrations, env } from 'cloudflare:test';

const files = import.meta.glob('../../migrations/*.sql', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;

const migrations = Object.entries(files)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([path, sql]) => ({
    name: path.split('/').pop() as string,
    queries: sql
      .split(';')
      .map((q) => q.trim())
      // Statements are split on ';', so migrations must not use one inside a comment or string.
      .filter((q) => q.replace(/^--.*$/gm, '').trim().length > 0),
  }));

await applyD1Migrations(env.DB, migrations);
