ALTER TABLE inbox_events ADD COLUMN failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0);
ALTER TABLE inbox_events ADD COLUMN not_before TEXT
  CHECK (not_before IS NULL OR not_before GLOB '????-??-??T??:??:??.???Z');
UPDATE inbox_events SET failures = attempts;
