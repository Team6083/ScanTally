import { apiDelete, apiGet, apiPatch, apiPost, downloadFile } from './client';
import type {
  ConversionConvertResponse,
  ConversionImpactResponse,
  ConversionImportPreview,
  ConversionImportResult,
  ConversionRuleCreateBody,
  ConversionRuleDto,
  ConversionRuleImportBody,
  ConversionRulePatchBody,
  ConversionTestResult,
  DraftConversionRule,
} from './types';

const base = '/api/console/conversion-rules';

export const listConversionRules = (): Promise<{ rules: ConversionRuleDto[] }> => apiGet(base);

export const createConversionRule = (body: ConversionRuleCreateBody): Promise<{ id: string }> => apiPost(base, body);

export const patchConversionRule = (id: string, body: ConversionRulePatchBody): Promise<{ ok: true }> =>
  apiPatch(`${base}/${id}`, body);

export const deleteConversionRule = (id: string): Promise<{ ok: true }> => apiDelete(`${base}/${id}`);

export const reorderConversionRules = (ids: string[]): Promise<{ ok: true }> => apiPost(`${base}/reorder`, { ids });

/** Without `rules` the samples are tried against the saved rules. */
export const testConversionRules = (samples: string[], rules?: DraftConversionRule[]): Promise<{ results: ConversionTestResult[] }> =>
  apiPost(`${base}/test`, { samples, rules });

export const impactOfConversionRules = (rules: DraftConversionRule[]): Promise<ConversionImpactResponse> =>
  apiPost(`${base}/impact`, { rules });

export const convertBarcodes = (barcodes: string[], jobId?: string): Promise<ConversionConvertResponse> =>
  apiPost(`${base}/convert`, { barcodes, jobId });

export const exportConversionRules = (): Promise<void> => downloadFile(`${base}/export.json`, 'conversion-rules.json');

export const previewConversionImport = (body: ConversionRuleImportBody): Promise<ConversionImportPreview> =>
  apiPost(`${base}/import?dryRun=true`, body);

export const commitConversionImport = (body: ConversionRuleImportBody): Promise<ConversionImportResult> =>
  apiPost(`${base}/import?dryRun=false`, body);
