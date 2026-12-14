import { Hono, type Context } from 'hono';
import { ulid } from 'ulid';
import type { AppBindings } from '../../app-context';
import { AppError, badRequest, forbidden, notFound, readJson } from '../../errors';
import { requireRole, requireRoleFresh } from '../../roleGuard';
import { runBatch } from '../../../db/batch';
import { changeLogInsert } from '../../../db/changeLog';
import {
  deleteAllGlobalRulesQuery,
  deleteConversionRuleQuery,
  getGlobalRuleRow,
  insertConversionRuleQuery,
  listGlobalRuleRows,
  nextRulePosition,
  ruleFromRow,
  setRulePositionQuery,
  touchOpenJobsBatchQueries,
  updateConversionRuleQuery,
  type RuleChanges,
} from '../../../db/conversionRules';
import { computeImpact, convertedBarcodeHints, resolveGlobally } from '../../../db/conversionPreview';
import { getLocationPrefix } from '../../../db/settings';
import { requireJobAccess } from '../../jobAccess';
import { createConverter, findShadowedRules, validateRule, type ConversionRule, type ConversionWarning, type RuleError } from '../../../domain/conversion';
import { normalizeBarcode } from '../../../domain/normalization';
import type { BarcodeResolution } from '../../../domain/resolution';
import type { ConversionRulesTable } from '../../../db/schema';
import type { Db } from '../../../db/client';
import {
  conversionRuleConvertBody,
  conversionRuleCreateBody,
  conversionRuleImpactBody,
  conversionRuleImportBody,
  conversionRulePatchBody,
  conversionRuleReorderBody,
  conversionRuleTestBody,
  type draftConversionRule,
} from '../../../shared/schemas/console';
import type { z } from 'zod';

const isDryRun = (c: Context<AppBindings>) => c.req.query('dryRun') !== 'false';

function ruleDto(r: ConversionRulesTable) {
  return {
    id: r.id,
    position: r.position,
    name: r.name,
    pattern: r.pattern,
    caseInsensitive: r.case_insensitive === 1,
    codeTemplate: r.code_template,
    qtyTemplate: r.qty_template,
    outputCase: r.output_case,
    enabled: r.enabled === 1,
    createdBySub: r.created_by_sub,
    updatedBySub: r.updated_by_sub,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function invalidRule(errors: Array<{ index?: number; id?: string; errors: RuleError[] }>): AppError {
  return new AppError(400, 'invalid_rule', 'Some rules are not valid', { errors });
}

/**
 * Saving a rule's matching behavior needs proof that the draft was tried on at least one barcode.
 * The server cannot know what the client tested; this only makes skipping the test step explicit.
 */
function requireTestedSamples(samples: string[] | undefined): void {
  if (!samples || samples.length === 0) throw badRequest('untested', 'Test the rule with at least one sample barcode before saving');
  if (samples.some((s) => !normalizeBarcode(s).ok)) throw badRequest('invalid_barcode', 'A tested sample is not a valid barcode');
}

type Draft = z.output<typeof draftConversionRule>;

/** Drafts as conversion rules (position = order given, id = the client's label or `draft-<index>`), or the per-rule errors. */
function draftsToRules(drafts: Draft[]): ConversionRule[] {
  const errors: Array<{ index: number; id: string; errors: RuleError[] }> = [];
  const rules = drafts.map((d, index): ConversionRule => {
    const rule: ConversionRule = {
      id: d.id ?? `draft-${index}`,
      position: index + 1,
      pattern: d.pattern,
      caseInsensitive: d.caseInsensitive,
      codeTemplate: d.codeTemplate,
      qtyTemplate: d.qtyTemplate === '' ? null : d.qtyTemplate,
      outputCase: d.outputCase,
      enabled: d.enabled,
    };
    const e = validateRule(rule);
    if (e.length > 0) errors.push({ index, id: rule.id, errors: e });
    return rule;
  });
  if (errors.length > 0) throw invalidRule(errors);
  return rules;
}

interface Outcome {
  convertedCode: string;
  ruleId: string | null;
  multiplier: number;
  warnings: ConversionWarning[];
  sku: string | null;
  unknownReason: string | null;
  source: string | null;
}

function outcome(r: { convertedCode: string; ruleId: string | null; multiplier: number; warnings: ConversionWarning[]; empty: boolean }, res: BarcodeResolution | undefined): Outcome {
  const resolution: BarcodeResolution = r.empty || !res ? { kind: 'unknown', reason: r.empty ? 'conversion_empty' : 'unmapped' } : res;
  return {
    convertedCode: r.convertedCode,
    ruleId: r.ruleId,
    multiplier: r.multiplier,
    warnings: r.warnings,
    sku: resolution.kind === 'resolved' ? resolution.sku : null,
    unknownReason: resolution.kind === 'unknown' ? resolution.reason : null,
    source: resolution.kind === 'resolved' ? resolution.source : null,
  };
}

const sameOutcome = (a: Outcome, b: Outcome) =>
  a.convertedCode === b.convertedCode && a.ruleId === b.ruleId && a.multiplier === b.multiplier && a.sku === b.sku;

function actorOf(c: Context<AppBindings>): string {
  const session = c.get('session');
  if (!session) throw forbidden();
  return session.sub;
}

/** change_log row per affected rule plus the open-jobs touch, appended to a write's statements. */
function logged(db: Db, entries: Array<{ id: string; change: 'created' | 'updated' | 'deleted' }>, actor: string, now: string) {
  return [
    ...entries.map((e) => changeLogInsert(db, { entityType: 'conversion_rule', entityId: e.id, change: e.change, actor, at: now })),
    ...touchOpenJobsBatchQueries(db, now),
  ];
}

const MATCHING_FIELDS = ['pattern', 'caseInsensitive', 'codeTemplate', 'qtyTemplate', 'outputCase'] as const;

export const conversionRulesRoutes = new Hono<AppBindings>()
  .get('/', requireRole('member'), async (c) => {
    const rows = await listGlobalRuleRows(c.get('db'));
    return c.json({ rules: rows.map(ruleDto) });
  })
  .get('/export.json', requireRole('member'), async (c) => {
    const rows = await listGlobalRuleRows(c.get('db'));
    c.header('Content-Disposition', 'attachment; filename="conversion-rules.json"');
    return c.json({
      version: 1 as const,
      rules: rows.map((r) => ({
        name: r.name,
        pattern: r.pattern,
        caseInsensitive: r.case_insensitive === 1,
        codeTemplate: r.code_template,
        qtyTemplate: r.qty_template,
        outputCase: r.output_case,
        enabled: r.enabled === 1,
      })),
    });
  })
  .post('/', requireRoleFresh('admin'), async (c) => {
    const db = c.get('db');
    const body = conversionRuleCreateBody.parse(await readJson(c));
    const qtyTemplate = body.qtyTemplate === '' ? null : body.qtyTemplate;
    const errors = validateRule({ ...body, qtyTemplate });
    if (errors.length > 0) throw invalidRule([{ errors }]);
    requireTestedSamples(body.testedSamples);

    const actor = actorOf(c);
    const now = new Date().toISOString();
    const id = ulid();
    await runBatch(c.env.DB, [
      insertConversionRuleQuery(db, { id, position: await nextRulePosition(db), name: body.name, pattern: body.pattern, caseInsensitive: body.caseInsensitive, codeTemplate: body.codeTemplate, qtyTemplate, outputCase: body.outputCase, enabled: body.enabled, actor, now }),
      ...logged(db, [{ id, change: 'created' }], actor, now),
    ]);
    return c.json({ id }, 201);
  })
  .post('/reorder', requireRoleFresh('admin'), async (c) => {
    const db = c.get('db');
    const { ids } = conversionRuleReorderBody.parse(await readJson(c));
    if (new Set(ids).size !== ids.length) throw badRequest('invalid_reorder', 'ids contains duplicates');
    const rows = await listGlobalRuleRows(db);
    const known = new Set(rows.map((r) => r.id));
    if (ids.length !== rows.length || ids.some((id) => !known.has(id))) {
      throw new AppError(409, 'rules_changed', 'ids must be exactly the current rules; reload and try again', { ids: rows.map((r) => r.id) });
    }
    const actor = actorOf(c);
    const now = new Date().toISOString();
    const current = new Map(rows.map((r) => [r.id, r.position]));
    const moved = ids.flatMap((id, i) => (current.get(id) === i + 1 ? [] : [{ id, position: i + 1 }]));
    if (moved.length > 0) {
      await runBatch(c.env.DB, [
        ...moved.map((m) => setRulePositionQuery(db, m.id, m.position, actor, now)),
        ...logged(db, moved.map((m) => ({ id: m.id, change: 'updated' as const })), actor, now),
      ]);
    }
    return c.json({ ok: true });
  })
  .post('/test', requireRole('member'), async (c) => {
    const db = c.get('db');
    const body = conversionRuleTestBody.parse(await readJson(c));
    const rules = body.rules ? draftsToRules(body.rules) : (await listGlobalRuleRows(db)).map(ruleFromRow);
    const locationPrefix = await getLocationPrefix(db);

    // Resolution depends on the job's UPC/EAN switch; with no job, a sample is tried both ways and
    // the EAN-mode result is reported only when it differs from the plain one.
    const convertNorm = createConverter(rules, { locationPrefix, eanMode: false });
    const convertEan = createConverter(rules, { locationPrefix, eanMode: true });
    const samples = body.samples.map((input) => ({ input, n: normalizeBarcode(input) }));
    const valid = samples.flatMap((s) => (s.n.ok ? [s.n] : []));
    const normResults = new Map(valid.map((n) => [n.norm, convertNorm(n.norm)]));
    const eanResults = new Map(valid.map((n) => [n.norm, convertEan(n.ean)]));
    const [normRes, eanRes] = await Promise.all([
      resolveGlobally(db, 'norm', [...normResults.values()].map((r) => r.convertedCode)),
      resolveGlobally(db, 'ean', [...eanResults.values()].map((r) => r.convertedCode)),
    ]);
    const shadowed = findShadowedRules(valid.map((n) => n.norm), rules, { locationPrefix });

    return c.json({
      results: samples.map(({ input, n }) => {
        if (!n.ok) return { input, normalized: null, error: n.reason, result: null, eanResult: null, shadowed: [] };
        const nr = normResults.get(n.norm)!;
        const er = eanResults.get(n.norm)!;
        const result = outcome(nr, normRes.get(nr.convertedCode));
        const ean = outcome(er, eanRes.get(er.convertedCode));
        return {
          input,
          normalized: n.norm,
          error: null,
          result,
          eanResult: sameOutcome(result, ean) ? null : ean,
          shadowed: shadowed.filter((s) => s.sample === n.norm).map((s) => ({ ruleId: s.ruleId, shadowedBy: s.shadowedBy })),
        };
      }),
    });
  })
  .post('/convert', requireRole('member'), async (c) => {
    const db = c.get('db');
    const body = conversionRuleConvertBody.parse(await readJson(c));
    const job = body.jobId ? (await requireJobAccess(c, body.jobId, 'viewer')).job : null;
    const norms = body.barcodes.flatMap((b) => {
      const n = normalizeBarcode(b);
      return n.ok ? [n.norm] : [];
    });
    const hints = await convertedBarcodeHints(db, job?.normalize_upc_ean === 1, norms);
    return c.json({
      results: body.barcodes.map((barcode) => {
        const n = normalizeBarcode(barcode);
        return { barcode, convertedBarcode: n.ok ? (hints.get(n.norm) ?? null) : null };
      }),
    });
  })
  .post('/impact', requireRole('admin'), async (c) => {
    const body = conversionRuleImpactBody.parse(await readJson(c));
    return c.json(await computeImpact(c.get('db'), draftsToRules(body.rules)));
  })
  .post('/import', requireRoleFresh('admin', { skip: isDryRun }), async (c) => {
    const db = c.get('db');
    const body = conversionRuleImportBody.parse(await readJson(c));
    const dryRun = isDryRun(c);
    const parsed = body.rules.map((r, index) => ({ index, ...r, errors: validateRule({ ...r, qtyTemplate: r.qtyTemplate === '' ? null : r.qtyTemplate }) }));
    const failing = parsed.filter((r) => r.errors.length > 0);
    const current = await listGlobalRuleRows(db);
    const counts = { current: current.length, incoming: parsed.length, invalid: failing.length };

    if (dryRun) return c.json({ valid: failing.length === 0, rules: parsed, counts });
    if (failing.length > 0) throw invalidRule(failing.map((r) => ({ index: r.index, errors: r.errors })));

    const actor = actorOf(c);
    const now = new Date().toISOString();
    const created = parsed.map((r, i) => ({ id: ulid(), position: i + 1, ...r }));
    // Ids are not part of the file, so a replace deletes every old rule and creates new ones.
    await runBatch(c.env.DB, [
      deleteAllGlobalRulesQuery(db),
      ...created.map((r) =>
        insertConversionRuleQuery(db, { id: r.id, position: r.position, name: r.name, pattern: r.pattern, caseInsensitive: r.caseInsensitive, codeTemplate: r.codeTemplate, qtyTemplate: r.qtyTemplate === '' ? null : r.qtyTemplate, outputCase: r.outputCase, enabled: r.enabled, actor, now }),
      ),
      ...logged(db, [...current.map((r) => ({ id: r.id, change: 'deleted' as const })), ...created.map((r) => ({ id: r.id, change: 'created' as const }))], actor, now),
    ]);
    return c.json({ ok: true, counts });
  })
  .patch('/:id', requireRoleFresh('admin'), async (c) => {
    const db = c.get('db');
    const existing = await getGlobalRuleRow(db, c.req.param('id'));
    if (!existing) throw notFound('Rule not found');
    const { testedSamples, ...changes } = conversionRulePatchBody.parse(await readJson(c));
    const qtyTemplate = changes.qtyTemplate === '' ? null : changes.qtyTemplate;
    const merged = {
      pattern: changes.pattern ?? existing.pattern,
      caseInsensitive: changes.caseInsensitive ?? existing.case_insensitive === 1,
      codeTemplate: changes.codeTemplate ?? existing.code_template,
      qtyTemplate: qtyTemplate === undefined ? existing.qty_template : qtyTemplate,
    };
    const errors = validateRule(merged);
    if (errors.length > 0) throw invalidRule([{ id: existing.id, errors }]);
    if (MATCHING_FIELDS.some((f) => changes[f] !== undefined)) requireTestedSamples(testedSamples);

    const actor = actorOf(c);
    const now = new Date().toISOString();
    const update: RuleChanges = { ...changes, ...(qtyTemplate === undefined ? {} : { qtyTemplate }) };
    await runBatch(c.env.DB, [updateConversionRuleQuery(db, existing.id, update, actor, now), ...logged(db, [{ id: existing.id, change: 'updated' }], actor, now)]);
    return c.json({ ok: true });
  })
  .delete('/:id', requireRoleFresh('admin'), async (c) => {
    const db = c.get('db');
    const existing = await getGlobalRuleRow(db, c.req.param('id'));
    if (!existing) throw notFound('Rule not found');
    const actor = actorOf(c);
    const now = new Date().toISOString();
    await runBatch(c.env.DB, [deleteConversionRuleQuery(db, existing.id), ...logged(db, [{ id: existing.id, change: 'deleted' }], actor, now)]);
    return c.json({ ok: true });
  });
