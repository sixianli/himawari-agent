ALTER TABLE device_actions ADD COLUMN access_id TEXT CHECK (access_id IS NULL OR length(access_id) BETWEEN 1 AND 64);
ALTER TABLE paired_devices ADD COLUMN access_states TEXT CHECK (access_states IS NULL OR (json_valid(access_states) AND json_type(access_states) = 'array'));
