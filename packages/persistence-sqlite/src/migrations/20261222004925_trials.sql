CREATE TABLE trials (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
  subject_ref TEXT NOT NULL CHECK (length(subject_ref) BETWEEN 1 AND 256),
  subject_version TEXT NOT NULL CHECK (length(subject_version) BETWEEN 1 AND 128),
  skill_name TEXT CHECK (skill_name IS NULL OR length(skill_name) BETWEEN 1 AND 64),
  skill_ref TEXT REFERENCES payloads(ref) ON DELETE RESTRICT,
  skill_read_at TEXT CHECK (skill_read_at IS NULL OR skill_read_at GLOB '????-??-??T??:??:??.???Z'),
  started_at TEXT NOT NULL CHECK (started_at GLOB '????-??-??T??:??:??.???Z'),
  ending TEXT CHECK (ending IS NULL OR length(ending) BETWEEN 1 AND 32),
  files_truncated INTEGER NOT NULL DEFAULT 0 CHECK (files_truncated IN (0, 1)),
  settled_at TEXT CHECK (settled_at IS NULL OR settled_at GLOB '????-??-??T??:??:??.???Z'),
  draft_dropped_at TEXT CHECK (draft_dropped_at IS NULL OR draft_dropped_at GLOB '????-??-??T??:??:??.???Z'),
  CHECK (skill_ref IS NULL OR skill_name IS NOT NULL),
  CHECK ((ending IS NULL) = (settled_at IS NULL)),
  CHECK (draft_dropped_at IS NULL OR settled_at IS NOT NULL)
) STRICT;

CREATE INDEX trials_by_subject ON trials (owner_id, agent_id, kind, subject_ref, started_at);
CREATE INDEX trials_fk_agent_id ON trials (agent_id);
CREATE INDEX trials_fk_skill_ref ON trials (skill_ref);
CREATE INDEX trials_unfinished ON trials (owner_id, agent_id, started_at) WHERE draft_dropped_at IS NULL;

CREATE TABLE trial_actions (
  thread_id TEXT NOT NULL REFERENCES trials(thread_id) ON DELETE CASCADE,
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 256),
  tool_call_id TEXT NOT NULL CHECK (length(tool_call_id) BETWEEN 1 AND 256),
  step TEXT NOT NULL CHECK (length(step) <= 256),
  tool TEXT NOT NULL CHECK (length(tool) BETWEEN 1 AND 128),
  detail_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  recorded_at TEXT NOT NULL CHECK (recorded_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (run_id, tool_call_id, step)
) STRICT;

CREATE INDEX trial_actions_by_thread ON trial_actions (thread_id, recorded_at);
CREATE INDEX trial_actions_fk_detail_ref ON trial_actions (detail_ref);

CREATE TABLE trial_files (
  thread_id TEXT NOT NULL REFERENCES trials(thread_id) ON DELETE CASCADE,
  path TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 4096),
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 32),
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  sha256 TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
  content_ref TEXT REFERENCES payloads(ref) ON DELETE RESTRICT,
  PRIMARY KEY (thread_id, path)
) STRICT;

CREATE INDEX trial_files_fk_content_ref ON trial_files (content_ref);

CREATE TABLE trial_given_files (
  thread_id TEXT NOT NULL REFERENCES trials(thread_id) ON DELETE CASCADE,
  path TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 4096),
  sha256 TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
  content_ref TEXT REFERENCES payloads(ref) ON DELETE RESTRICT,
  PRIMARY KEY (thread_id, path),
  CHECK ((sha256 IS NULL) = (content_ref IS NULL))
) STRICT;

CREATE INDEX trial_given_files_fk_content_ref ON trial_given_files (content_ref);
