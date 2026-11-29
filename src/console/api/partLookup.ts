import { apiGet } from './client';
import type { PartLookupResponse } from './types';

export const lookupPart = (barcode: string): Promise<PartLookupResponse> =>
  apiGet(`/api/console/part-lookup?barcode=${encodeURIComponent(barcode)}`);
