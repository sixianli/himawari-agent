ALTER TABLE paired_devices ADD COLUMN sources TEXT
  CHECK (sources IS NULL OR (json_valid(sources) AND json_type(sources) = 'object'));
