CREATE TABLE main_thread_reviews (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  due_at TEXT NOT NULL CHECK (due_at GLOB '????-??-??T??:??:??.???Z'),
  about_ref TEXT REFERENCES payloads(ref) ON DELETE RESTRICT,
  basis_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'cancelled', 'fired')),
  created_by_run_id TEXT CHECK (created_by_run_id IS NULL OR length(created_by_run_id) BETWEEN 1 AND 256),
  fired_at TEXT CHECK (fired_at IS NULL OR fired_at GLOB '????-??-??T??:??:??.???Z'),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX main_thread_reviews_due ON main_thread_reviews (owner_id, agent_id, status, due_at);
CREATE INDEX main_thread_reviews_fk_about_ref ON main_thread_reviews (about_ref);
CREATE INDEX main_thread_reviews_fk_basis_ref ON main_thread_reviews (basis_ref);
