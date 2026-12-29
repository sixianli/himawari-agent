CREATE TABLE project_coordinators (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL UNIQUE REFERENCES threads(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE TABLE project_words (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES thread_messages(id) ON DELETE CASCADE,
  question_message_id TEXT REFERENCES thread_messages(id) ON DELETE SET NULL,
  said_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  said_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  said_at TEXT NOT NULL CHECK (said_at GLOB '????-??-??T??:??:??.???Z'),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  answered_at TEXT CHECK (answered_at IS NULL OR answered_at GLOB '????-??-??T??:??:??.???Z'),
  UNIQUE (project_id, message_id)
) STRICT;

CREATE INDEX project_words_message_index ON project_words (message_id);
CREATE INDEX project_words_question_index ON project_words (question_message_id)
  WHERE question_message_id IS NOT NULL;
CREATE INDEX project_words_thread_index ON project_words (said_thread_id);
CREATE INDEX project_words_run_index ON project_words (said_run_id);
CREATE INDEX project_words_waiting_index ON project_words (created_at) WHERE answered_at IS NULL;

CREATE TABLE project_questions (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  subject TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 300),
  asked_at TEXT NOT NULL CHECK (asked_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (project_id, subject)
) STRICT;

CREATE TABLE project_limits (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  budget_micros INTEGER CHECK (budget_micros IS NULL OR budget_micros > 0),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id)
) STRICT;
