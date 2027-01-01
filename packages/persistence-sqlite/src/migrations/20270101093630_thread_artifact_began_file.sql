ALTER TABLE thread_artifacts ADD COLUMN began_file INTEGER NOT NULL DEFAULT 0 CHECK (began_file IN (0, 1));
