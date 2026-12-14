-- Conversion rules can force the converted code to upper or lower case. Existing rules keep the scanned case ('none').
ALTER TABLE conversion_rules ADD COLUMN output_case text NOT NULL DEFAULT 'none' CHECK (output_case IN ('none', 'upper', 'lower'));
