import { apiGet, apiPostText, downloadFile } from './client';
import type { CsvImportResponse, PartbookSkusResponse, SkuCsvDiffRow, SkuRefRow } from './types';

export const listSkus = (search?: string): Promise<{ skus: SkuRefRow[] }> =>
  apiGet(`/api/console/skus${search ? `?search=${encodeURIComponent(search)}` : ''}`);

export const importSkusPreview = (csvText: string): Promise<CsvImportResponse<SkuCsvDiffRow>> =>
  apiPostText('/api/console/skus/import?dryRun=true', csvText);

export const importSkusCommit = (csvText: string): Promise<CsvImportResponse<SkuCsvDiffRow>> =>
  apiPostText('/api/console/skus/import?dryRun=false', csvText);

export const previewPartbookSkus = (): Promise<PartbookSkusResponse> => apiGet('/api/console/skus/partbook');

/** Adds and renames SKUs; unlike importSkusCommit it never removes any. */
export const mergeSkusCommit = (csvText: string): Promise<CsvImportResponse<SkuCsvDiffRow>> =>
  apiPostText('/api/console/skus/import?dryRun=false&mode=merge', csvText);

export const exportSkusCsv = (): Promise<void> => downloadFile('/api/console/skus/export.csv', 'skus.csv');
