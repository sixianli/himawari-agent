ALTER TABLE memory_reminders ADD COLUMN title TEXT
  CHECK (title IS NULL OR length(title) BETWEEN 1 AND 20);

CREATE TRIGGER memory_reminders_title_goes_with_memory
AFTER UPDATE OF status ON memory_records
WHEN NEW.status IN ('deletion_pending', 'deleted_verified')
BEGIN
  UPDATE memory_reminders SET title = NULL WHERE memory_id = NEW.id AND title IS NOT NULL;
END;
