import { apiGet, apiPut } from './client';

export interface MappingUsingPrefix {
  id: string;
  barcodeNorm: string;
  sku: string;
}

export interface JobMappingUsingPrefix {
  id: string;
  jobId: string;
  barcodeNorm: string;
  sku: string;
}

export const getSettings = (): Promise<{ locationPrefix: string }> => apiGet('/api/console/settings');

export const putSettings = (
  locationPrefix: string,
): Promise<{
  locationPrefix: string;
  mappingsUsingPrefix: MappingUsingPrefix[];
  jobMappingsUsingPrefix: JobMappingUsingPrefix[];
}> =>
  apiPut('/api/console/settings', { locationPrefix });
