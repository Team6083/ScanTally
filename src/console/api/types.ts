/**
 * Console API response/request shapes. Where the Worker returns a DB row as-is (events, devices,
 * change log, SKU refs), we import the table type directly from the backend source — it's
 * `import type` only, so nothing runtime is pulled into the bundle, and the shapes can't drift.
 */
import type { z } from 'zod';
import type { ScanEventsTable, JobDevicesTable, ChangeLogTable, SkuRefsTable } from '../../db/schema';
import type { ResolvedSummaryLine } from '../../db/summary';
import type { EventConversion, ImpactReport } from '../../db/conversionPreview';
import type { RuleError } from '../../domain/conversion';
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
  conversionRuleCreateBody,
  conversionRulePatchBody,
  conversionRuleReorderBody,
  conversionRuleTestBody,
  conversionRuleImpactBody,
  conversionRuleConvertBody,
  conversionRuleImportBody,
  draftConversionRule,
} from '../../shared/schemas/console';

export type JobStatus = 'open' | 'paused' | 'closed';
export type AccessLevel = 'viewer' | 'editor' | 'owner';
export type GeneralAccess = 'off' | 'view' | 'edit';
export type ShareLevel = 'viewer' | 'editor';
export type JobScope = 'all' | 'mine' | 'shared';

export interface UserProfile {
  sub: string;
  name: string;
  photoUrl: string | null;
}

export interface JobShareRow extends UserProfile {
  level: ShareLevel;
  createdAt: string;
}

export interface JobSharesResponse {
  generalAccess: GeneralAccess;
  shares: JobShareRow[];
}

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
  owner: UserProfile;
  generalAccess: GeneralAccess;
  /** The signed-in user's level on this job (admins are always owner). */
  myAccess: AccessLevel;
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
  features: { partLookup: boolean; partbookImport: boolean };
}

/** GET /skus/partbook: the preview, and the CSV that commits exactly it. */
export interface PartbookSkusResponse {
  csv: string;
  diff: SkuCsvDiffRow[];
  /** Supplier parts partbook has no SKU for. */
  withoutSku: number;
}

export interface PartMatch {
  sku: string;
  name: string;
  price: string;
  inStock: boolean | null;
  stockStatus: string;
  url: string | null;
  fetchedAt: string | null;
  stale: boolean;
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
  events: (ScanEventRow & EventConversion)[];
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

// --- Conversion rules ---------------------------------------------------------------------------

export interface ConversionRuleDto {
  id: string;
  position: number;
  name: string;
  pattern: string;
  caseInsensitive: boolean;
  codeTemplate: string;
  qtyTemplate: string | null;
  outputCase: 'none' | 'upper' | 'lower';
  enabled: boolean;
  createdBySub: string;
  updatedBySub: string;
  createdAt: string;
  updatedAt: string;
}

export type ConversionRuleCreateBody = z.input<typeof conversionRuleCreateBody>;
export type ConversionRulePatchBody = z.input<typeof conversionRulePatchBody>;
export type ConversionRuleReorderBody = z.input<typeof conversionRuleReorderBody>;
export type DraftConversionRule = z.input<typeof draftConversionRule>;
export type ConversionRuleTestBody = z.input<typeof conversionRuleTestBody>;
export type ConversionRuleImpactBody = z.input<typeof conversionRuleImpactBody>;
export type ConversionRuleConvertBody = z.input<typeof conversionRuleConvertBody>;
export type ConversionRuleImportBody = z.input<typeof conversionRuleImportBody>;

/** 400 `invalid_rule` carries `details.errors` in this shape (index is set for a rule within a list). */
export interface InvalidRuleDetails {
  errors: { index?: number; id?: string; errors: RuleError[] }[];
}

export interface ConversionOutcome {
  convertedCode: string;
  ruleId: string | null;
  multiplier: number;
  warnings: 'invalid_multiplier'[];
  sku: string | null;
  unknownReason: 'unmapped' | 'ambiguous' | 'conversion_empty' | null;
  source: 'job_mapping' | 'global_mapping' | 'sku_ref' | null;
}

export interface ConversionTestResult {
  input: string;
  /** null with `error` set when the sample is not a valid barcode. */
  normalized: string | null;
  error: 'empty' | 'too_long' | null;
  result: ConversionOutcome | null;
  /** The result for a job that treats UPC-A and EAN-13 as one; null when it equals `result`. */
  eanResult: ConversionOutcome | null;
  shadowed: { ruleId: string; shadowedBy: string }[];
}

export type ConversionImpactResponse = ImpactReport;

export interface ConversionConvertResponse {
  results: { barcode: string; convertedBarcode: string | null }[];
}

/** Create/update responses and CSV dry runs tell when a conversion rule rewrites the stored barcode. */
export interface ConvertedBarcodeHint {
  convertedBarcode: string | null;
}

/** A CSV dry-run row; accepted rows carry the converted code when a rule rewrites the barcode. */
export type MappingPreviewRow = MappingCsvDiffRow & { convertedBarcode?: string | null };

export interface ConversionImportResult {
  ok: true;
  counts: { current: number; incoming: number; invalid: number };
}

export interface ConversionImportPreview {
  valid: boolean;
  rules: (ConversionRuleCreateBody & { index: number; errors: RuleError[] })[];
  counts: { current: number; incoming: number; invalid: number };
}
