ALTER TABLE tool_call_observations
  ADD COLUMN error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 160);
