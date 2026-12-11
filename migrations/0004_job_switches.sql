-- Job types as feature switches (#105). The defaults are the "Receiving count" preset, so every
-- existing job keeps today's behaviour.
ALTER TABLE jobs ADD COLUMN sku_resolution integer NOT NULL DEFAULT 1;
ALTER TABLE jobs ADD COLUMN location_switching integer NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN duplicate_warning integer NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN quantity_input integer NOT NULL DEFAULT 1;

-- Result lines gain a location and a 'barcode' line type. SQLite cannot alter a CHECK, so the table is rebuilt.
CREATE TABLE job_result_lines_new (
  job_id text NOT NULL REFERENCES jobs (id),
  line_key text NOT NULL,
  line_type text NOT NULL CHECK (line_type IN ('sku', 'unknown', 'barcode')),
  sku text,
  display_name text,
  quantity integer NOT NULL,
  -- JSON array of { "barcode", "source" }, source being job_mapping, global_mapping or sku_ref (null for unknown and barcode lines)
  barcodes text NOT NULL,
  unknown_reason text CHECK (unknown_reason IS NULL OR unknown_reason IN ('unmapped', 'ambiguous')),
  frozen_at text NOT NULL,
  location text,
  PRIMARY KEY (job_id, line_key)
);

INSERT INTO job_result_lines_new (job_id, line_key, line_type, sku, display_name, quantity, barcodes, unknown_reason, frozen_at, location)
SELECT job_id, line_key, line_type, sku, display_name, quantity, barcodes, unknown_reason, frozen_at, NULL FROM job_result_lines;

DROP TABLE job_result_lines;

ALTER TABLE job_result_lines_new RENAME TO job_result_lines;
