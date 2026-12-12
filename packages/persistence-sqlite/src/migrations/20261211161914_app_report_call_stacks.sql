ALTER TABLE app_reports ADD COLUMN call_stack TEXT CHECK (
  call_stack IS NULL OR (kind IN ('crash', 'hang') AND length(call_stack) BETWEEN 1 AND 65536)
);
