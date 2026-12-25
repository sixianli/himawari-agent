INSERT INTO owner_skill_sources (source) VALUES ('self_proposed');

CREATE TABLE skill_trial_states (
  state TEXT PRIMARY KEY CHECK (length(state) BETWEEN 1 AND 64)
) STRICT;

INSERT INTO skill_trial_states (state) VALUES
  ('running'), ('better'), ('not_better'), ('not_needed'), ('not_read'), ('undecided'), ('stopped');

CREATE TABLE skill_trials (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  source TEXT NOT NULL REFERENCES owner_skill_sources(source) ON DELETE RESTRICT,
  base_version INTEGER CHECK (base_version IS NULL OR base_version >= 1),
  content_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  plan_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  evidence_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 256),
  tool_call_id TEXT NOT NULL CHECK (length(tool_call_id) BETWEEN 1 AND 256),
  state TEXT NOT NULL REFERENCES skill_trial_states(state) ON DELETE RESTRICT,
  result_ref TEXT REFERENCES payloads(ref) ON DELETE RESTRICT,
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  settled_at TEXT CHECK (settled_at IS NULL OR settled_at GLOB '????-??-??T??:??:??.???Z'),
  CHECK ((state = 'running') = (settled_at IS NULL)),
  CHECK ((result_ref IS NULL) = (settled_at IS NULL)),
  UNIQUE (owner_id, agent_id, run_id, tool_call_id)
) STRICT;

CREATE INDEX skill_trials_fk_agent_id ON skill_trials (agent_id);
CREATE INDEX skill_trials_fk_source ON skill_trials (source);
CREATE INDEX skill_trials_fk_content_ref ON skill_trials (content_ref);
CREATE INDEX skill_trials_fk_plan_ref ON skill_trials (plan_ref);
CREATE INDEX skill_trials_fk_evidence_ref ON skill_trials (evidence_ref);
CREATE INDEX skill_trials_fk_state ON skill_trials (state);
CREATE INDEX skill_trials_fk_result_ref ON skill_trials (result_ref);
CREATE INDEX skill_trials_by_name ON skill_trials (owner_id, agent_id, name, created_at);

CREATE TABLE skill_trial_grades (
  trial_id TEXT NOT NULL REFERENCES skill_trials(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL CHECK (length(task_id) BETWEEN 1 AND 128),
  arm TEXT NOT NULL CHECK (arm IN ('candidate', 'baseline')),
  grade_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  spent_micros INTEGER NOT NULL CHECK (spent_micros >= 0),
  graded_at TEXT NOT NULL CHECK (graded_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (trial_id, task_id, arm)
) STRICT;

CREATE INDEX skill_trial_grades_fk_grade_ref ON skill_trial_grades (grade_ref);
