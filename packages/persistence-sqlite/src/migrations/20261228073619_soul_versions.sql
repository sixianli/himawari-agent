CREATE TABLE soul_version_sources (
  source TEXT PRIMARY KEY CHECK (length(source) BETWEEN 1 AND 64)
) STRICT;

INSERT INTO soul_version_sources (source)
VALUES ('factory'), ('owner_edit'), ('chat'), ('proposal'), ('restored');

CREATE TABLE soul_versions (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  content_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  source TEXT NOT NULL REFERENCES soul_version_sources(source) ON DELETE RESTRICT,
  evidence_ref TEXT REFERENCES payloads(ref) ON DELETE RESTRICT,
  request_key TEXT NOT NULL CHECK (length(request_key) BETWEEN 1 AND 256),
  run_id TEXT CHECK (run_id IS NULL OR length(run_id) BETWEEN 1 AND 256),
  restored_from INTEGER CHECK (restored_from IS NULL OR restored_from >= 1),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id, version),
  UNIQUE (owner_id, agent_id, request_key)
) STRICT;

CREATE INDEX soul_versions_fk_agent_id ON soul_versions (agent_id);
CREATE INDEX soul_versions_fk_content_ref ON soul_versions (content_ref);
CREATE INDEX soul_versions_fk_evidence_ref ON soul_versions (evidence_ref);
CREATE INDEX soul_versions_fk_source ON soul_versions (source);
CREATE INDEX soul_versions_by_run ON soul_versions (owner_id, agent_id, run_id);

CREATE TRIGGER soul_versions_never_change
BEFORE UPDATE ON soul_versions
BEGIN
  SELECT RAISE(ABORT, 'SOUL_VERSION_IMMUTABLE');
END;

CREATE TABLE soul_proposal_kinds (
  kind TEXT PRIMARY KEY CHECK (length(kind) BETWEEN 1 AND 64)
) STRICT;

INSERT INTO soul_proposal_kinds (kind) VALUES ('noticed'), ('rules'), ('factory');

CREATE TABLE soul_proposal_states (
  state TEXT PRIMARY KEY CHECK (length(state) BETWEEN 1 AND 64)
) STRICT;

INSERT INTO soul_proposal_states (state)
VALUES ('waiting'), ('accepted'), ('declined'), ('expired'), ('withdrawn');

CREATE TABLE soul_proposals (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL REFERENCES soul_proposal_kinds(kind) ON DELETE RESTRICT,
  subject_digest TEXT NOT NULL CHECK (length(subject_digest) = 64),
  content_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  state TEXT NOT NULL REFERENCES soul_proposal_states(state) ON DELETE RESTRICT,
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 256),
  tool_call_id TEXT NOT NULL CHECK (length(tool_call_id) BETWEEN 1 AND 256),
  expires_at TEXT NOT NULL CHECK (expires_at GLOB '????-??-??T??:??:??.???Z'),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  settled_at TEXT CHECK (settled_at IS NULL OR settled_at GLOB '????-??-??T??:??:??.???Z'),
  CHECK ((state = 'waiting') = (settled_at IS NULL))
) STRICT;

CREATE UNIQUE INDEX soul_proposals_one_waiting
ON soul_proposals (owner_id, agent_id) WHERE state = 'waiting';
CREATE INDEX soul_proposals_by_time ON soul_proposals (owner_id, agent_id, created_at);
CREATE INDEX soul_proposals_fk_agent_id ON soul_proposals (agent_id);
CREATE INDEX soul_proposals_fk_content_ref ON soul_proposals (content_ref);
CREATE INDEX soul_proposals_fk_kind ON soul_proposals (kind);
CREATE INDEX soul_proposals_fk_state ON soul_proposals (state);
