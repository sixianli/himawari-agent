ALTER TABLE owed_reviews ADD COLUMN settled_by_run TEXT
  CHECK (settled_by_run IS NULL OR length(settled_by_run) BETWEEN 1 AND 256);
