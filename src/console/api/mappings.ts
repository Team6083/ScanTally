import { apiDelete, apiGet, apiPatch, apiPost, apiPostText, downloadFile } from './client';
import type { ConvertedBarcodeHint, CsvImportResponse, MappingCreateBody, MappingDto, MappingPreviewRow, MappingUpdateBody } from './types';

export const listMappings = (search?: string): Promise<{ mappings: MappingDto[] }> =>
  apiGet(`/api/console/mappings${search ? `?search=${encodeURIComponent(search)}` : ''}`);

export const createMapping = (body: MappingCreateBody): Promise<{ id: string } & ConvertedBarcodeHint> =>
  apiPost('/api/console/mappings', body);

export const updateMapping = (id: string, body: MappingUpdateBody): Promise<{ ok: true } & ConvertedBarcodeHint> =>
  apiPatch(`/api/console/mappings/${id}`, body);

export const deleteMapping = (id: string): Promise<{ ok: true }> => apiDelete(`/api/console/mappings/${id}`);

export const importMappingsPreview = (csvText: string): Promise<CsvImportResponse<MappingPreviewRow>> =>
  apiPostText(`/api/console/mappings/import?dryRun=true`, csvText);

export const importMappingsCommit = (csvText: string): Promise<CsvImportResponse<MappingPreviewRow>> =>
  apiPostText(`/api/console/mappings/import?dryRun=false`, csvText);

export const exportMappingsCsv = (): Promise<void> => downloadFile('/api/console/mappings/export.csv', 'mappings.csv');
