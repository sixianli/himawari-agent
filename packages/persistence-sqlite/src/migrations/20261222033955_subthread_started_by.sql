ALTER TABLE subthreads ADD COLUMN started_by TEXT NOT NULL DEFAULT 'owner'
  CHECK (length(started_by) BETWEEN 1 AND 32);

ALTER TABLE subthreads ADD COLUMN basis_ref TEXT
  CHECK (basis_ref IS NULL OR length(basis_ref) BETWEEN 1 AND 256);
