import type { CompiledQuery } from 'kysely';
import type { Db } from './client';
import type { ConversionRulesTable } from './schema';
import type { ConversionRule, OutputCase } from '../domain/conversion';

export function ruleFromRow(row: ConversionRulesTable): ConversionRule {
  return {
    id: row.id,
    position: row.position,
    pattern: row.pattern,
    caseInsensitive: row.case_insensitive === 1,
    codeTemplate: row.code_template,
    qtyTemplate: row.qty_template,
    outputCase: row.output_case,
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
  outputCase?: OutputCase;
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
      output_case: r.outputCase ?? 'none',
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

export async function listGlobalRuleRows(db: Db): Promise<ConversionRulesTable[]> {
  return db.selectFrom('conversion_rules').selectAll().where('job_id', 'is', null).orderBy('position', 'asc').orderBy('id', 'asc').execute();
}

export async function getGlobalRuleRow(db: Db, id: string): Promise<ConversionRulesTable | undefined> {
  return db.selectFrom('conversion_rules').selectAll().where('id', '=', id).where('job_id', 'is', null).executeTakeFirst();
}

export interface RuleChanges {
  name?: string;
  pattern?: string;
  caseInsensitive?: boolean;
  codeTemplate?: string;
  qtyTemplate?: string | null;
  outputCase?: OutputCase;
  enabled?: boolean;
}

export function updateConversionRuleQuery(db: Db, id: string, c: RuleChanges, actor: string, now: string): CompiledQuery {
  const set: Partial<ConversionRulesTable> = { updated_by_sub: actor, updated_at: now };
  if (c.name !== undefined) set.name = c.name;
  if (c.pattern !== undefined) set.pattern = c.pattern;
  if (c.caseInsensitive !== undefined) set.case_insensitive = c.caseInsensitive ? 1 : 0;
  if (c.codeTemplate !== undefined) set.code_template = c.codeTemplate;
  if (c.qtyTemplate !== undefined) set.qty_template = c.qtyTemplate;
  if (c.outputCase !== undefined) set.output_case = c.outputCase;
  if (c.enabled !== undefined) set.enabled = c.enabled ? 1 : 0;
  return db.updateTable('conversion_rules').set(set).where('id', '=', id).where('job_id', 'is', null).compile();
}

export function setRulePositionQuery(db: Db, id: string, position: number, actor: string, now: string): CompiledQuery {
  return db
    .updateTable('conversion_rules')
    .set({ position, updated_by_sub: actor, updated_at: now })
    .where('id', '=', id)
    .where('job_id', 'is', null)
    .compile();
}

export function deleteConversionRuleQuery(db: Db, id: string): CompiledQuery {
  return db.deleteFrom('conversion_rules').where('id', '=', id).where('job_id', 'is', null).compile();
}

export function deleteAllGlobalRulesQuery(db: Db): CompiledQuery {
  return db.deleteFrom('conversion_rules').where('job_id', 'is', null).compile();
}

export async function nextRulePosition(db: Db): Promise<number> {
  const row = await db.selectFrom('conversion_rules').select((eb) => eb.fn.max('position').as('max')).where('job_id', 'is', null).executeTakeFirst();
  return (row?.max ?? 0) + 1;
}
