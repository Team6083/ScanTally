-- ScanTally v1 schema.
-- IDs are ULIDs unless noted. Timestamps are UTC ISO-8601 strings with milliseconds.

CREATE TABLE jobs (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text,
  status text NOT NULL CHECK (status IN ('open', 'paused', 'closed')),
  normalize_upc_ean integer NOT NULL DEFAULT 0,
  token_hash text NOT NULL UNIQUE,
  token_enc text NOT NULL,
  token_version integer NOT NULL DEFAULT 1,
  archived integer NOT NULL DEFAULT 0,
  created_by_sub text NOT NULL,
  created_by_name text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  closed_at text,
  closed_by_sub text
);

CREATE TABLE job_devices (
  job_id text NOT NULL REFERENCES jobs (id),
  device_id text NOT NULL,
  scanner_name text NOT NULL,
  user_agent text,
  first_seen_at text NOT NULL,
  last_seen_at text NOT NULL,
  revoked_at text,
  PRIMARY KEY (job_id, device_id)
);

CREATE TABLE scan_events (
  id text PRIMARY KEY,
  job_id text NOT NULL REFERENCES jobs (id),
  kind text NOT NULL CHECK (kind IN ('scan', 'void', 'correction')),
  barcode_raw text NOT NULL,
  barcode_norm text NOT NULL,
  barcode_ean text NOT NULL,
  quantity integer,
  voids_event_id text,
  location text,
  device_id text,
  scanner_name text,
  actor_sub text,
  actor_name text,
  reason text,
  client_scanned_at text NOT NULL,
  server_received_at text NOT NULL,
  late integer NOT NULL DEFAULT 0,
  late_decision text CHECK (late_decision IS NULL OR late_decision IN ('accepted', 'rejected'))
);

CREATE INDEX idx_scan_events_job_received ON scan_events (job_id, server_received_at);
CREATE INDEX idx_scan_events_job_norm ON scan_events (job_id, barcode_norm);
CREATE INDEX idx_scan_events_job_ean ON scan_events (job_id, barcode_ean);

CREATE TABLE job_result_lines (
  job_id text NOT NULL REFERENCES jobs (id),
  line_key text NOT NULL,
  line_type text NOT NULL CHECK (line_type IN ('sku', 'unknown')),
  sku text,
  display_name text,
  quantity integer NOT NULL,
  -- JSON array of { "barcode", "source" }, source being job_mapping, global_mapping or sku_ref (null for unknown lines)
  barcodes text NOT NULL,
  unknown_reason text CHECK (unknown_reason IS NULL OR unknown_reason IN ('unmapped', 'ambiguous')),
  frozen_at text NOT NULL,
  PRIMARY KEY (job_id, line_key)
);

CREATE TABLE barcode_mappings (
  id text PRIMARY KEY,
  barcode_norm text NOT NULL UNIQUE,
  barcode_ean text NOT NULL,
  sku text NOT NULL,
  note text,
  created_by_sub text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL
);

CREATE INDEX idx_barcode_mappings_ean ON barcode_mappings (barcode_ean);

CREATE TABLE sku_refs (
  sku text PRIMARY KEY,
  name text NOT NULL,
  imported_at text NOT NULL
);

CREATE TABLE settings (
  key text PRIMARY KEY,
  value text NOT NULL
);

INSERT INTO settings (key, value) VALUES ('location_prefix', 'LOC-');

CREATE TABLE change_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type text NOT NULL CHECK (entity_type IN ('job', 'mapping', 'job_mapping', 'sku_ref')),
  entity_id text NOT NULL,
  job_id text,
  change text NOT NULL CHECK (
    change IN (
      'created', 'updated', 'status_changed', 'events_appended',
      'corrected', 'refrozen', 'archived', 'unarchived', 'deleted', 'promoted'
    )
  ),
  actor text NOT NULL,
  reason text,
  at text NOT NULL
);

CREATE INDEX idx_change_log_entity ON change_log (entity_type, entity_id);
CREATE INDEX idx_change_log_job ON change_log (job_id);

CREATE TABLE job_tombstones (
  job_id text PRIMARY KEY,
  name text NOT NULL,
  deleted_at text NOT NULL,
  deleted_by_sub text NOT NULL
);

CREATE TABLE sessions (
  id text PRIMARY KEY,
  sub text NOT NULL,
  name text NOT NULL,
  roles text NOT NULL,
  refresh_token_enc text NOT NULL,
  access_token_enc text NOT NULL,
  access_expires_at text NOT NULL,
  csrf_token text NOT NULL,
  created_at text NOT NULL,
  last_seen_at text NOT NULL,
  refresh_expires_at text,
  -- Lease taken by the one request that is currently refreshing this session against the IdP.
  refresh_lock_until text
);

CREATE INDEX idx_sessions_sub ON sessions (sub);
CREATE INDEX idx_sessions_refresh_expires ON sessions (refresh_expires_at);

CREATE TABLE job_barcode_mappings (
  id text PRIMARY KEY,
  job_id text NOT NULL REFERENCES jobs (id),
  barcode_norm text NOT NULL,
  barcode_ean text NOT NULL,
  sku text NOT NULL,
  note text,
  created_by_sub text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  promoted_at text
);

CREATE UNIQUE INDEX idx_job_barcode_mappings_norm ON job_barcode_mappings (job_id, barcode_norm);
CREATE INDEX idx_job_barcode_mappings_ean ON job_barcode_mappings (job_id, barcode_ean);
