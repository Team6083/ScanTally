import type { CompiledQuery } from 'kysely';

/**
 * kysely-d1 does not support Kysely's `.transaction()` (it throws "Transactions are not supported
 * yet"). For operations that must be atomic (e.g. close+freeze, correction+refreeze, every
 * change_log write), build each statement with Kysely's query builder but call `.compile()`
 * instead of `.execute()`, then run them all through D1's native `batch()`, which *is* atomic.
 */
export async function runBatch(d1: D1Database, queries: ReadonlyArray<CompiledQuery<unknown>>): Promise<D1Result[]> {
  if (queries.length === 0) return [];
  const statements = queries.map((q) => d1.prepare(q.sql).bind(...q.parameters));
  return d1.batch(statements);
}
