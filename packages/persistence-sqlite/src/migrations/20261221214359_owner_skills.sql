CREATE TABLE owner_skill_sources (
  source TEXT PRIMARY KEY CHECK (length(source) BETWEEN 1 AND 64)
) STRICT;

INSERT INTO owner_skill_sources (source) VALUES ('owner_asked');

CREATE TABLE owner_skills (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  current_version INTEGER CHECK (current_version IS NULL OR current_version >= 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??.???Z'),
  UNIQUE (owner_id, agent_id, name)
) STRICT;

CREATE TABLE owner_skill_versions (
  skill_id TEXT NOT NULL REFERENCES owner_skills(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  content_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  source TEXT NOT NULL REFERENCES owner_skill_sources(source) ON DELETE RESTRICT,
  evidence_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 256),
  tool_call_id TEXT NOT NULL CHECK (length(tool_call_id) BETWEEN 1 AND 256),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (skill_id, version),
  UNIQUE (skill_id, run_id, tool_call_id)
) STRICT;

CREATE INDEX owner_skill_versions_fk_content_ref ON owner_skill_versions (content_ref);
CREATE INDEX owner_skill_versions_fk_evidence_ref ON owner_skill_versions (evidence_ref);
CREATE INDEX owner_skill_versions_fk_source ON owner_skill_versions (source);

CREATE TRIGGER owner_skill_versions_never_change
BEFORE UPDATE ON owner_skill_versions
BEGIN
  SELECT RAISE(ABORT, 'OWNER_SKILL_VERSION_IMMUTABLE');
END;

CREATE TRIGGER owner_skills_current_version_exists
BEFORE UPDATE OF current_version ON owner_skills
WHEN NEW.current_version IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM owner_skill_versions
    WHERE skill_id = NEW.id AND version = NEW.current_version
  )
BEGIN
  SELECT RAISE(ABORT, 'OWNER_SKILL_VERSION_MISSING');
END;

CREATE TABLE skill_reads (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 256),
  tool_call_id TEXT NOT NULL CHECK (length(tool_call_id) BETWEEN 1 AND 256),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  version INTEGER CHECK (version IS NULL OR version >= 1),
  read_at TEXT NOT NULL CHECK (read_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id, run_id, tool_call_id)
) STRICT;

CREATE INDEX skill_reads_by_name ON skill_reads (owner_id, agent_id, name, read_at);
CREATE INDEX skill_reads_fk_agent_id ON skill_reads (agent_id);
CREATE INDEX owner_skills_fk_agent_id ON owner_skills (agent_id);
