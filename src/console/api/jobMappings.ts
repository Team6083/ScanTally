import { apiDelete, apiGet, apiPatch, apiPost, apiPostText, downloadFile } from './client';
import type {
  ConflictResolution,
  ConvertedBarcodeHint,
  CsvImportResponse,
  JobMappingCreateBody,
  JobMappingDto,
  MappingPreviewRow,
  PromoteResponse,
} from './types';

const base = (jobId: string) => `/api/console/jobs/${jobId}/mappings`;

export const listJobMappings = (jobId: string): Promise<{ mappings: JobMappingDto[] }> => apiGet(base(jobId));

export const createJobMapping = (jobId: string, body: JobMappingCreateBody): Promise<{ id: string } & ConvertedBarcodeHint> =>
  apiPost(base(jobId), body);

export const updateJobMapping = (
  jobId: string,
  id: string,
  body: { sku?: string; note?: string | null; reason?: string },
): Promise<{ ok: true } & ConvertedBarcodeHint> => apiPatch(`${base(jobId)}/${id}`, body);

export const deleteJobMapping = (jobId: string, id: string, reason?: string): Promise<{ ok: true }> =>
  apiDelete(`${base(jobId)}/${id}`, reason ? { reason } : {});

export const importJobMappings = (
  jobId: string,
  csvText: string,
  dryRun: boolean,
  reason?: string,
): Promise<CsvImportResponse<MappingPreviewRow>> =>
  apiPostText(`${base(jobId)}/import?dryRun=${dryRun}${reason ? `&reason=${encodeURIComponent(reason)}` : ''}`, csvText);

export const exportJobMappingsCsv = (jobId: string): Promise<void> =>
  downloadFile(`${base(jobId)}/export.csv`, `job-${jobId}-mappings.csv`);

export const promoteJobMappings = (
  jobId: string,
  mappingIds: string[],
  conflictResolutions: Record<string, ConflictResolution>,
): Promise<PromoteResponse> => apiPost(`${base(jobId)}/promote`, { mappingIds, conflictResolutions });
