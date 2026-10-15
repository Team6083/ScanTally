-- Groups events that must be processed atomically (Edit qty: void + replacement scan). NULL for ungrouped events.
ALTER TABLE scan_events ADD COLUMN group_id text;
