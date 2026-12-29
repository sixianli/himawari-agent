ALTER TABLE vault_release_requests ADD COLUMN new_login TEXT
  CHECK (new_login IS NULL OR (json_valid(new_login) AND json_type(new_login) = 'object'));
