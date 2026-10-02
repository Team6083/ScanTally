import type { Generated } from 'kysely';

export interface JobsTable {
  id: string;
  name: string;
  description: string | null;
  status: 'open' | 'paused' | 'closed';
  normalize_upc_ean: number;
  token_hash: string;
  token_enc: string;
  token_version: number;
  archived: number;
  created_by_sub: string;
  created_by_name: string;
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
}

export type ResultLineType = 'sku' | 'unknown';
export type UnknownReason = 'unmapped' | 'ambiguous';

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

export interface SkuRefsTable {
  sku: string;
  name: string;
  imported_at: string;
}

export interface SettingsTable {
  key: string;
  value: string;
}

export type ChangeEntityType = 'job' | 'mapping' | 'sku_ref';
export type ChangeKind =
  | 'created'
  | 'updated'
  | 'status_changed'
  | 'events_appended'
  | 'corrected'
  | 'refrozen'
  | 'archived'
  | 'unarchived'
  | 'deleted';

export interface ChangeLogTable {
  seq: Generated<number>;
  entity_type: ChangeEntityType;
  entity_id: string;
  change: ChangeKind;
  actor: string;
  at: string;
}

export interface JobTombstonesTable {
  job_id: string;
  name: string;
  deleted_at: string;
  deleted_by_sub: string;
}

export interface Database {
  jobs: JobsTable;
  job_devices: JobDevicesTable;
  scan_events: ScanEventsTable;
  job_result_lines: JobResultLinesTable;
  barcode_mappings: BarcodeMappingsTable;
  sku_refs: SkuRefsTable;
  settings: SettingsTable;
  change_log: ChangeLogTable;
  job_tombstones: JobTombstonesTable;
}
