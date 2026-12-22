CREATE TABLE memory_origins (
  origin TEXT PRIMARY KEY CHECK (length(origin) BETWEEN 1 AND 40),
  reference_only INTEGER NOT NULL CHECK (reference_only IN (0, 1))
) STRICT;

INSERT INTO memory_origins (origin, reference_only) VALUES
  ('owner', 0),
  ('file', 0),
  ('import', 0),
  ('agent', 0),
  ('reminder', 0),
  ('inferred', 0),
  ('mail', 1),
  ('web', 1),
  ('app', 1),
  ('document', 1),
  ('perception', 1),
  ('outside', 1),
  ('unchecked', 1);

ALTER TABLE memory_records ADD COLUMN origin TEXT REFERENCES memory_origins(origin);
ALTER TABLE memory_history_events ADD COLUMN origin TEXT REFERENCES memory_origins(origin);
ALTER TABLE memory_change_batch_items ADD COLUMN before_origin TEXT REFERENCES memory_origins(origin);

UPDATE memory_records SET origin = CASE
  WHEN tentative = 1 THEN 'unchecked'
  WHEN substr(id, 1, 16) = 'memory:reminder:' THEN 'reminder'
  WHEN import_batch_id IS NOT NULL THEN 'import'
  WHEN substr(id, 1, 11) = 'memory:mcp:' THEN 'agent'
  WHEN inference = 1 THEN 'inferred'
  ELSE 'owner'
END;

CREATE TRIGGER memory_records_origin_when_missing AFTER INSERT ON memory_records
WHEN NEW.origin IS NULL
BEGIN
  UPDATE memory_records SET origin = CASE
    WHEN NEW.tentative = 1 THEN 'unchecked'
    WHEN substr(NEW.id, 1, 16) = 'memory:reminder:' THEN 'reminder'
    WHEN NEW.import_batch_id IS NOT NULL THEN 'import'
    WHEN substr(NEW.id, 1, 11) = 'memory:mcp:' THEN 'agent'
    WHEN NEW.inference = 1 THEN 'inferred'
    ELSE 'owner'
  END
  WHERE id = NEW.id;
END;

INSERT INTO memory_change_batch_kinds (kind) VALUES ('recheck');
