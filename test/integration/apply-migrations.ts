import { applyD1Migrations, env } from 'cloudflare:test';
import migrationSql from '../../migrations/0001_init.sql?raw';

const queries = migrationSql
  .split(';')
  .map((q: string) => q.trim())
  .filter((q: string) => q.length > 0);

await applyD1Migrations(env.DB, [{ name: '0001_init.sql', queries }]);
