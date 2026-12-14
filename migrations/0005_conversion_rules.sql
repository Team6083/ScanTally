-- Conversion rules: regex rewrites of scanned barcodes (with an optional quantity multiplier), applied before mappings.
CREATE TABLE conversion_rules (
  id text PRIMARY KEY,
  -- Reserved for per-job rules, always null for now
  job_id text,
  position real NOT NULL,
  name text NOT NULL,
  pattern text NOT NULL,
  case_insensitive integer NOT NULL DEFAULT 0,
  code_template text NOT NULL,
  qty_template text,
  enabled integer NOT NULL DEFAULT 1,
  created_by_sub text NOT NULL,
  updated_by_sub text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL
);

CREATE INDEX idx_conversion_rules_position ON conversion_rules (job_id, position);

-- change_log may now describe a conversion rule. SQLite cannot alter a CHECK, so the table is rebuilt with every row and its seq kept.
CREATE TABLE change_log_new (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type text NOT NULL CHECK (entity_type IN ('job', 'mapping', 'job_mapping', 'sku_ref', 'conversion_rule')),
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

INSERT INTO change_log_new (seq, entity_type, entity_id, job_id, change, actor, reason, at)
SELECT seq, entity_type, entity_id, job_id, change, actor, reason, at FROM change_log;

-- AUTOINCREMENT must keep counting from the old high-water mark, even if the newest rows were deleted.
UPDATE sqlite_sequence
SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'change_log')
WHERE name = 'change_log_new' AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'change_log');

INSERT INTO sqlite_sequence (name, seq)
SELECT 'change_log_new', seq FROM sqlite_sequence
WHERE name = 'change_log' AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'change_log_new');

DROP TABLE change_log;

ALTER TABLE change_log_new RENAME TO change_log;

CREATE INDEX idx_change_log_entity ON change_log (entity_type, entity_id);
CREATE INDEX idx_change_log_job ON change_log (job_id);

-- Result lines gain the 'conversion_empty' unknown reason (the converted code came out empty).
CREATE TABLE job_result_lines_new (
  job_id text NOT NULL REFERENCES jobs (id),
  line_key text NOT NULL,
  line_type text NOT NULL CHECK (line_type IN ('sku', 'unknown', 'barcode')),
  sku text,
  display_name text,
  quantity integer NOT NULL,
  -- JSON array of { "barcode", "source", "ruleId", "convertedCode", "multiplier", "effectiveQuantity", "warnings" }.
  -- barcode is the raw scanned key. source is job_mapping, global_mapping or sku_ref (null for unknown and barcode lines).
  -- Rows frozen before conversion rules hold only barcode and source.
  barcodes text NOT NULL,
  unknown_reason text CHECK (unknown_reason IS NULL OR unknown_reason IN ('unmapped', 'ambiguous', 'conversion_empty')),
  frozen_at text NOT NULL,
  location text,
  PRIMARY KEY (job_id, line_key)
);

INSERT INTO job_result_lines_new (job_id, line_key, line_type, sku, display_name, quantity, barcodes, unknown_reason, frozen_at, location)
SELECT job_id, line_key, line_type, sku, display_name, quantity, barcodes, unknown_reason, frozen_at, location FROM job_result_lines;

DROP TABLE job_result_lines;

ALTER TABLE job_result_lines_new RENAME TO job_result_lines;
