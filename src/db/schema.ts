import type { Generated } from 'kysely';

export type GeneralAccess = 'off' | 'view' | 'edit';
export type ShareLevel = 'viewer' | 'editor';

export interface JobsTable {
  id: string;
  name: string;
  description: string | null;
  status: 'open' | 'paused' | 'closed';
  normalize_upc_ean: number;
  sku_resolution: number;
  location_switching: number;
  duplicate_warning: number;
  quantity_input: number;
  token_hash: string;
  token_enc: string;
  token_version: number;
  archived: number;
  created_by_sub: string;
  created_by_name: string;
  owner_sub: string;
  general_access: GeneralAccess;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  closed_by_sub: string | null;
}

export interface JobDevicesTable {
  job_id: string;
  device_id: string;
  scanner_name: string;
  user_agent: string | null;
  first_seen_at: string;
  last_seen_at: string;
  revoked_at: string | null;
}

export type ScanEventKind = 'scan' | 'void' | 'correction';
export type LateDecision = 'accepted' | 'rejected';

export interface ScanEventsTable {
  id: string;
  job_id: string;
  kind: ScanEventKind;
  barcode_raw: string;
  barcode_norm: string;
  barcode_ean: string;
  quantity: number | null;
  voids_event_id: string | null;
  location: string | null;
  device_id: string | null;
  scanner_name: string | null;
  actor_sub: string | null;
  actor_name: string | null;
  reason: string | null;
  client_scanned_at: string;
  server_received_at: string;
  late: number;
  late_decision: LateDecision | null;
  group_id: string | null;
}

export type ResultLineType = 'sku' | 'unknown' | 'barcode';
export type UnknownReason = 'unmapped' | 'ambiguous' | 'conversion_empty';

export interface JobResultLinesTable {
  job_id: string;
  line_key: string;
  line_type: ResultLineType;
  sku: string | null;
  display_name: string | null;
  quantity: number;
  barcodes: string;
  unknown_reason: UnknownReason | null;
  frozen_at: string;
  location: string | null;
}

export interface BarcodeMappingsTable {
  id: string;
  barcode_norm: string;
  barcode_ean: string;
  sku: string;
  note: string | null;
  created_by_sub: string;
  created_at: string;
  updated_at: string;
}

export interface JobBarcodeMappingsTable {
  id: string;
  job_id: string;
  barcode_norm: string;
  barcode_ean: string;
  sku: string;
  note: string | null;
  created_by_sub: string;
  created_at: string;
  updated_at: string;
  promoted_at: string | null;
}

export interface ConversionRulesTable {
  id: string;
  /** Reserved for per-job rules; always null for now. */
  job_id: string | null;
  position: number;
  name: string;
  pattern: string;
  case_insensitive: number;
  code_template: string;
  qty_template: string | null;
  output_case: 'none' | 'upper' | 'lower';
  enabled: number;
  created_by_sub: string;
  updated_by_sub: string;
  created_at: string;
  updated_at: string;
}

export interface SkuRefsTable {
  sku: string;
  name: string;
  imported_at: string;
}

export interface SettingsTable {
  key: string;
  value: string;
}

export type ChangeEntityType = 'job' | 'mapping' | 'job_mapping' | 'sku_ref' | 'conversion_rule';
export type ChangeKind =
  | 'created'
  | 'updated'
  | 'status_changed'
  | 'events_appended'
  | 'corrected'
  | 'refrozen'
  | 'archived'
  | 'unarchived'
  | 'deleted'
  | 'promoted';

export interface ChangeLogTable {
  seq: Generated<number>;
  entity_type: ChangeEntityType;
  entity_id: string;
  job_id: string | null;
  change: ChangeKind;
  actor: string;
  reason: string | null;
  at: string;
}

export interface SessionsTable {
  id: string;
  sub: string;
  name: string;
  photo_url: string | null;
  roles: string;
  refresh_token_enc: string;
  access_token_enc: string;
  access_expires_at: string;
  csrf_token: string;
  created_at: string;
  last_seen_at: string;
  refresh_expires_at: string | null;
  refresh_lock_until: string | null;
}

export interface JobTombstonesTable {
  job_id: string;
  name: string;
  deleted_at: string;
  deleted_by_sub: string;
}

export interface UsersTable {
  sub: string;
  name: string;
  photo_url: string | null;
  last_login_at: string;
}

export interface JobSharesTable {
  job_id: string;
  user_sub: string;
  level: ShareLevel;
  created_at: string;
  created_by_sub: string;
}

export interface Database {
  jobs: JobsTable;
  job_devices: JobDevicesTable;
  scan_events: ScanEventsTable;
  job_result_lines: JobResultLinesTable;
  barcode_mappings: BarcodeMappingsTable;
  job_barcode_mappings: JobBarcodeMappingsTable;
  conversion_rules: ConversionRulesTable;
  sku_refs: SkuRefsTable;
  settings: SettingsTable;
  change_log: ChangeLogTable;
  job_tombstones: JobTombstonesTable;
  sessions: SessionsTable;
  users: UsersTable;
  job_shares: JobSharesTable;
}
