CREATE TABLE condition_tasks (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 256),
  condition_ref TEXT NOT NULL CHECK (length(condition_ref) BETWEEN 1 AND 256),
  action_ref TEXT NOT NULL CHECK (length(action_ref) BETWEEN 1 AND 256),
  owner_words_ref TEXT CHECK (owner_words_ref IS NULL OR length(owner_words_ref) BETWEEN 1 AND 256),
  repeat TEXT NOT NULL CHECK (repeat IN ('once', 'every')),
  created_by TEXT NOT NULL CHECK (created_by IN ('owner', 'agreed', 'self')),
  timer_id TEXT REFERENCES subthread_timers(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('waiting', 'done', 'stopped', 'expired')),
  expires_at TEXT CHECK (expires_at IS NULL OR expires_at GLOB '????-??-??T??:??:??.???Z'),
  last_checked_at TEXT
    CHECK (last_checked_at IS NULL OR last_checked_at GLOB '????-??-??T??:??:??.???Z'),
  met_count INTEGER NOT NULL CHECK (met_count >= 0),
  last_met_at TEXT CHECK (last_met_at IS NULL OR last_met_at GLOB '????-??-??T??:??:??.???Z'),
  last_met_ref TEXT CHECK (last_met_ref IS NULL OR length(last_met_ref) BETWEEN 1 AND 256),
  revision INTEGER NOT NULL CHECK (revision >= 0),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX condition_tasks_status ON condition_tasks(owner_id, agent_id, status, created_at);
CREATE INDEX condition_tasks_timer ON condition_tasks(timer_id);
CREATE INDEX condition_tasks_thread ON condition_tasks(thread_id);
