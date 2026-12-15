CREATE TABLE device_time_zones (
  device_id TEXT PRIMARY KEY REFERENCES paired_devices(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  time_zone TEXT NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 64),
  used_at TEXT NOT NULL CHECK (used_at GLOB '????-??-??T??:??:??.???Z'),
  reported_at TEXT NOT NULL CHECK (reported_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX device_time_zones_by_owner ON device_time_zones (owner_id, agent_id, used_at);

CREATE TABLE owner_time_zone_changes (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  time_zone TEXT NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 64),
  effective_from TEXT NOT NULL CHECK (effective_from GLOB '????-??-??T??:??:??.???Z'),
  device_id TEXT,
  recorded_at TEXT NOT NULL CHECK (recorded_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id, sequence)
) STRICT;

CREATE TRIGGER owner_time_zone_changes_append_only
BEFORE UPDATE ON owner_time_zone_changes
BEGIN
  SELECT RAISE(ABORT, 'owner_time_zone_changes is append-only');
END;
