ALTER TABLE runs ADD COLUMN answer_visible INTEGER NOT NULL DEFAULT 0 CHECK (answer_visible IN (0, 1));
