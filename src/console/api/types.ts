/**
 * Console API response/request shapes. Where the Worker returns a DB row as-is (events, devices,
 * change log, SKU refs), we import the table type directly from the backend source — it's
 * `import type` only, so nothing runtime is pulled into the bundle, and the shapes can't drift.
 */
import type { z } from 'zod';
import type { ScanEventsTable, JobDevicesTable, ChangeLogTable, SkuRefsTable } from '../../db/schema';
import type { ResolvedSummaryLine } from '../../db/summary';
import type {
  MappingCsvDiffRow,
  SkuCsvDiffRow,
} from '../../domain/csv';
import type {
  createJobBody,
  patchJobBody,
  correctionBody,
  mappingCreateBody,
  mappingUpdateBody,
  settingsBody,
} from '../../shared/schemas/console';

export type JobStatus = 'open' | 'paused' | 'closed';

export interface JobDto {
  id: string;
  name: string;
  description: string | null;
  status: JobStatus;
  normalizeUpcEan: boolean;
  skuResolution: boolean;
  locationSwitching: boolean;
  duplicateWarning: boolean;
  quantityInput: boolean;
  archived: boolean;
  createdBySub: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  closedBySub: string | null;
}

export type JobListItem = JobDto & { totalUnits: number; unknownCount: number };

export interface MeResponse {
  sub: string;
  name: string;
  photoUrl?: string;
  roles: string[];
  isMember: boolean;
  isAdmin: boolean;
  csrfToken: string;
  /** Optional features this deployment has configured. */
  features: { partLookup: boolean };
}

export interface PartMatch {
  sku: string;
  name: string;
  price: string;
  inStock: boolean | null;
  stockStatus: string;
  url: string | null;
}

export interface PartLookupResponse {
  outcome: 'found' | 'not_found' | 'unsupported';
  matches: PartMatch[];
}

export interface MappingDto {
  id: string;
  barcodeNorm: string;
  barcodeEan: string;
  sku: string;
  note: string | null;
  createdBySub: string;
  createdAt: string;
  updatedAt: string;
  conflict: boolean;
  /** Unfinished jobs that carry their own mapping for this barcode. */
  overriddenByJobs: number;
}

export type ResolutionSource = 'job_mapping' | 'global_mapping' | 'sku_ref';

export interface JobMappingDto {
  id: string;
  jobId: string;
  barcodeNorm: string;
  barcodeEan: string;
  sku: string;
  note: string | null;
  createdBySub: string;
  /** Set when a scanner added the mapping from the scan page. */
  createdByScanner: { deviceId: string; scannerName: string | null } | null;
  createdAt: string;
  updatedAt: string;
  promotedAt: string | null;
  overridesGlobal: { id: string; sku: string }[];
}

export interface JobMappingCreateBody {
  barcode: string;
  sku: string;
  note?: string;
  alsoGlobal?: boolean;
  reason?: string;
}

export interface PromoteConflict {
  mappingId: string;
  barcodeNorm: string;
  jobSku: string;
  globalSku: string;
  globalMappingId: string;
}

export type ConflictResolution = 'keep_global' | 'replace_global';

export interface PromoteResponse {
  results: {
    mappingId: string;
    barcodeNorm: string;
    outcome: 'added' | 'replaced' | 'already_global' | 'kept_global';
  }[];
}

export type ScanEventRow = ScanEventsTable;
export type JobDeviceRow = JobDevicesTable & { event_count: number };
export type ChangeLogRow = ChangeLogTable;
export type SkuRefRow = SkuRefsTable;

export interface JobSummaryResponse {
  frozen: boolean;
  lines: ResolvedSummaryLine[];
  unknowns: ResolvedSummaryLine[];
  lateEvents: ScanEventRow[];
}

export interface ChangesResponse {
  changes: ChangeLogRow[];
  nextCursor: number;
}

export interface EventsPageResponse {
  events: ScanEventRow[];
  nextCursor: string | null;
}

export type { MappingCsvDiffRow, SkuCsvDiffRow };

export interface CsvImportResponse<Diff> {
  diff: Diff[];
}

export type CreateJobBody = z.input<typeof createJobBody>;
export type PatchJobBody = z.infer<typeof patchJobBody>;
export type CorrectionBody = z.infer<typeof correctionBody>;
export type MappingCreateBody = z.infer<typeof mappingCreateBody>;
export type MappingUpdateBody = z.infer<typeof mappingUpdateBody>;
export type SettingsBody = z.infer<typeof settingsBody>;

export interface ApiErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}
