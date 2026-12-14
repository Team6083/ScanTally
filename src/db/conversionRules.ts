import type { CompiledQuery } from 'kysely';
import type { Db } from './client';
import type { ConversionRulesTable } from './schema';
import type { ConversionRule } from '../domain/conversion';

export function ruleFromRow(row: ConversionRulesTable): ConversionRule {
  return {
    id: row.id,
    position: row.position,
    pattern: row.pattern,
    caseInsensitive: row.case_insensitive === 1,
    codeTemplate: row.code_template,
    qtyTemplate: row.qty_template,
    enabled: row.enabled === 1,
  };
}

/** The rules every job applies: global (job_id null) and enabled. Order is applied by the domain. */
export async function listEnabledGlobalRules(db: Db): Promise<ConversionRule[]> {
  const rows = await db
    .selectFrom('conversion_rules')
    .selectAll()
    .where('job_id', 'is', null)
    .where('enabled', '=', 1)
    .orderBy('position', 'asc')
    .execute();
  return rows.map(ruleFromRow);
}

export interface NewConversionRule {
  id: string;
  position: number;
  name: string;
  pattern: string;
  caseInsensitive?: boolean;
  codeTemplate: string;
  qtyTemplate?: string | null;
  enabled?: boolean;
  actor: string;
  now: string;
}

/** Plain insert with no change-log row; the management API (not in this module yet) wraps it in a batch. */
export function insertConversionRuleQuery(db: Db, r: NewConversionRule): CompiledQuery {
  return db
    .insertInto('conversion_rules')
    .values({
      id: r.id,
      job_id: null,
      position: r.position,
      name: r.name,
      pattern: r.pattern,
      case_insensitive: r.caseInsensitive ? 1 : 0,
      code_template: r.codeTemplate,
      qty_template: r.qtyTemplate ?? null,
      enabled: r.enabled === false ? 0 : 1,
      created_by_sub: r.actor,
      updated_by_sub: r.actor,
      created_at: r.now,
      updated_at: r.now,
    })
    .compile();
}

/**
 * Any rule change can alter the live summary of every job that is not closed, so their updated_at
 * moves with it. Closed jobs read frozen rows and are left alone. Meant to ride in the same batch
 * as the rule change.
 */
export function touchOpenJobsBatchQueries(db: Db, now: string): CompiledQuery[] {
  return [db.updateTable('jobs').set({ updated_at: now }).where('status', '!=', 'closed').compile()];
}
