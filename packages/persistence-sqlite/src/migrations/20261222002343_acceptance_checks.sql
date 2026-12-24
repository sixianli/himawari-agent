CREATE TABLE acceptance_checks (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 256),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('project_line', 'subthread', 'skill_trial')),
  subject_id TEXT NOT NULL CHECK (length(subject_id) BETWEEN 1 AND 256),
  version TEXT CHECK (version IS NULL OR length(version) BETWEEN 1 AND 256),
  maker_run_id TEXT NOT NULL CHECK (length(maker_run_id) BETWEEN 1 AND 256),
  requirements_ref TEXT NOT NULL CHECK (length(requirements_ref) BETWEEN 1 AND 256),
  status TEXT NOT NULL CHECK (status IN ('open', 'finished', 'void')),
  started_at TEXT NOT NULL CHECK (started_at GLOB '????-??-??T??:??:??.???Z'),
  ended_at TEXT CHECK (ended_at IS NULL OR ended_at GLOB '????-??-??T??:??:??.???Z'),
  CHECK ((status = 'open') = (ended_at IS NULL))
) STRICT;

CREATE INDEX acceptance_checks_subject_index
  ON acceptance_checks (owner_id, agent_id, subject_kind, subject_id, started_at);
CREATE INDEX acceptance_checks_agent_index ON acceptance_checks (agent_id);

CREATE TABLE acceptance_requirements (
  check_id TEXT NOT NULL REFERENCES acceptance_checks(id) ON DELETE CASCADE,
  requirement_id TEXT NOT NULL CHECK (length(requirement_id) BETWEEN 1 AND 128),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
  PRIMARY KEY (check_id, requirement_id),
  UNIQUE (check_id, ordinal)
) STRICT;

CREATE TABLE acceptance_runs (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  check_id TEXT NOT NULL REFERENCES acceptance_checks(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL CHECK (added_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX acceptance_runs_check_index ON acceptance_runs (check_id, added_at);

CREATE TABLE acceptance_results (
  check_id TEXT NOT NULL,
  requirement_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('met', 'unmet', 'unchecked')),
  reason_ref TEXT NOT NULL CHECK (length(reason_ref) BETWEEN 1 AND 256),
  run_id TEXT REFERENCES acceptance_runs(run_id) ON DELETE CASCADE,
  recorded_at TEXT NOT NULL CHECK (recorded_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (check_id, requirement_id),
  FOREIGN KEY (check_id, requirement_id)
    REFERENCES acceptance_requirements(check_id, requirement_id) ON DELETE CASCADE,
  CHECK (outcome = 'unchecked' OR run_id IS NOT NULL)
) STRICT;

CREATE INDEX acceptance_results_run_index ON acceptance_results (run_id);

CREATE TABLE acceptance_evidence (
  check_id TEXT NOT NULL,
  requirement_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('screenshot', 'command_output', 'text', 'file')),
  content_ref TEXT NOT NULL CHECK (length(content_ref) BETWEEN 1 AND 256),
  run_id TEXT NOT NULL REFERENCES acceptance_runs(run_id) ON DELETE CASCADE,
  tool_call_id TEXT NOT NULL CHECK (length(tool_call_id) BETWEEN 1 AND 512),
  PRIMARY KEY (check_id, requirement_id, ordinal),
  FOREIGN KEY (check_id, requirement_id)
    REFERENCES acceptance_results(check_id, requirement_id) ON DELETE CASCADE
) STRICT;

CREATE INDEX acceptance_evidence_run_index ON acceptance_evidence (run_id);
