import { apiGet, apiPostText, downloadFile } from './client';
import type { CsvImportResponse, SkuCsvDiffRow, SkuRefRow } from './types';

export const listSkus = (search?: string): Promise<{ skus: SkuRefRow[] }> =>
  apiGet(`/api/console/skus${search ? `?search=${encodeURIComponent(search)}` : ''}`);

export const importSkusPreview = (csvText: string): Promise<CsvImportResponse<SkuCsvDiffRow>> =>
  apiPostText('/api/console/skus/import?dryRun=true', csvText);

export const importSkusCommit = (csvText: string): Promise<CsvImportResponse<SkuCsvDiffRow>> =>
  apiPostText('/api/console/skus/import?dryRun=false', csvText);

export const exportSkusCsv = (): Promise<void> => downloadFile('/api/console/skus/export.csv', 'skus.csv');
