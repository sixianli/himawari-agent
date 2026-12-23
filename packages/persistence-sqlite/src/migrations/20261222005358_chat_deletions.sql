CREATE TABLE chat_deletions (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (length(state) BETWEEN 1 AND 32),
  round_count INTEGER NOT NULL CHECK (round_count >= 1),
  first_sequence INTEGER NOT NULL CHECK (first_sequence >= 1),
  memory_count INTEGER NOT NULL CHECK (memory_count >= 0),
  file_count INTEGER NOT NULL CHECK (file_count >= 0),
  said_from TEXT NOT NULL CHECK (said_from GLOB '????-??-??T??:??:??.???Z'),
  said_until TEXT NOT NULL CHECK (said_until GLOB '????-??-??T??:??:??.???Z'),
  bundle_ref TEXT REFERENCES payloads(ref) ON DELETE SET NULL,
  forget_memories INTEGER NOT NULL CHECK (forget_memories IN (0, 1)),
  delete_files INTEGER NOT NULL CHECK (delete_files IN (0, 1)),
  requested_at TEXT NOT NULL CHECK (requested_at GLOB '????-??-??T??:??:??.???Z'),
  purge_at TEXT NOT NULL CHECK (purge_at GLOB '????-??-??T??:??:??.???Z'),
  settled_at TEXT CHECK (settled_at IS NULL OR settled_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;
CREATE INDEX chat_deletions_scope_index ON chat_deletions(owner_id, agent_id, state, purge_at);
CREATE INDEX chat_deletions_fk_agent_id ON chat_deletions(agent_id);
CREATE INDEX chat_deletions_fk_thread_id ON chat_deletions(thread_id);
CREATE INDEX chat_deletions_fk_bundle_ref ON chat_deletions(bundle_ref);

CREATE TABLE chat_deletion_marks (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1)
) STRICT;

CREATE TABLE chat_deletion_rounds (
  deletion_id TEXT NOT NULL REFERENCES chat_deletions(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 256),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  PRIMARY KEY (deletion_id, run_id)
) STRICT;
CREATE INDEX chat_deletion_rounds_run_index ON chat_deletion_rounds(owner_id, agent_id, run_id);
CREATE INDEX chat_deletion_rounds_fk_agent_id ON chat_deletion_rounds(agent_id);

CREATE TABLE chat_deletion_messages (
  deletion_id TEXT NOT NULL REFERENCES chat_deletions(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL CHECK (length(message_id) BETWEEN 1 AND 256),
  thread_id TEXT NOT NULL CHECK (length(thread_id) BETWEEN 1 AND 256),
  cited_as TEXT NOT NULL CHECK (length(cited_as) BETWEEN 1 AND 512),
  PRIMARY KEY (deletion_id, message_id)
) STRICT;
CREATE INDEX chat_deletion_messages_cited_index ON chat_deletion_messages(cited_as);

CREATE TABLE chat_deletion_payloads (
  deletion_id TEXT NOT NULL REFERENCES chat_deletions(id) ON DELETE CASCADE,
  payload_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  PRIMARY KEY (deletion_id, payload_ref)
) STRICT;
CREATE INDEX chat_deletion_payloads_fk_payload_ref ON chat_deletion_payloads(payload_ref);

CREATE TABLE chat_deletion_rebuilds (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  target TEXT NOT NULL CHECK (length(target) BETWEEN 1 AND 32),
  first_sequence INTEGER NOT NULL CHECK (first_sequence >= 1),
  last_sequence INTEGER NOT NULL CHECK (last_sequence >= first_sequence),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  PRIMARY KEY (thread_id, target, first_sequence)
) STRICT;
CREATE INDEX chat_deletion_rebuilds_scope_index ON chat_deletion_rebuilds(owner_id, agent_id, target);
CREATE INDEX chat_deletion_rebuilds_fk_agent_id ON chat_deletion_rebuilds(agent_id);

CREATE TABLE chat_deletion_memories (
  deletion_id TEXT NOT NULL REFERENCES chat_deletions(id) ON DELETE CASCADE,
  memory_id TEXT NOT NULL REFERENCES memory_records(id) ON DELETE CASCADE,
  change TEXT NOT NULL CHECK (length(change) BETWEEN 1 AND 32),
  before_status TEXT NOT NULL CHECK (length(before_status) BETWEEN 1 AND 32),
  before_content_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  before_stance TEXT CHECK (before_stance IS NULL OR length(before_stance) BETWEEN 1 AND 16),
  after_content_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  after_stance TEXT CHECK (after_stance IS NULL OR length(after_stance) BETWEEN 1 AND 16),
  applied_at TEXT CHECK (applied_at IS NULL OR applied_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (deletion_id, memory_id)
) STRICT;
CREATE INDEX chat_deletion_memories_fk_memory_id ON chat_deletion_memories(memory_id);
CREATE INDEX chat_deletion_memories_fk_before_content_ref ON chat_deletion_memories(before_content_ref);
CREATE INDEX chat_deletion_memories_fk_after_content_ref ON chat_deletion_memories(after_content_ref);

CREATE TABLE chat_deletion_files (
  deletion_id TEXT NOT NULL REFERENCES chat_deletions(id) ON DELETE CASCADE,
  path TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 1024),
  sha256 TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
  size_bytes INTEGER CHECK (size_bytes IS NULL OR size_bytes >= 0),
  moved_at TEXT CHECK (moved_at IS NULL OR moved_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (deletion_id, path)
) STRICT;

DROP TRIGGER action_ledger_only_moves_forward;
CREATE TRIGGER action_ledger_only_moves_forward BEFORE UPDATE ON action_ledger
WHEN NOT (
  NEW.id IS OLD.id
  AND NEW.owner_id IS OLD.owner_id
  AND NEW.agent_id IS OLD.agent_id
  AND NEW.run_id IS OLD.run_id
  AND NEW.tool_call_id IS OLD.tool_call_id
  AND NEW.step IS OLD.step
  AND NEW.thread_id IS OLD.thread_id
  AND NEW.tool IS OLD.tool
  AND NEW.capability_ref IS OLD.capability_ref
  AND NEW.undo IS OLD.undo
  AND NEW.undo_of IS OLD.undo_of
  AND NEW.created_at IS OLD.created_at
  AND (
    (
      NEW.state IS OLD.state
      AND NEW.basis IS OLD.basis
      AND NEW.basis_ref IS OLD.basis_ref
      AND NEW.error_code IS OLD.error_code
      AND NEW.started_at IS OLD.started_at
      AND NEW.settled_at IS OLD.settled_at
      AND NEW.hold_until IS OLD.hold_until
      AND EXISTS (
        SELECT 1 FROM chat_deletion_rounds round
        WHERE round.owner_id = OLD.owner_id AND round.agent_id = OLD.agent_id
          AND round.run_id = OLD.run_id
      )
    )
    OR (OLD.state = 'asked' AND NEW.state = 'started' AND OLD.hold_until IS NULL
      AND NEW.detail IS OLD.detail AND NEW.title IS OLD.title AND NEW.preview IS OLD.preview
      AND NEW.reason IS OLD.reason)
    OR (
      OLD.state = 'started'
      AND NEW.detail IS OLD.detail AND NEW.title IS OLD.title AND NEW.preview IS OLD.preview
      AND NEW.reason IS OLD.reason
      AND NEW.state IN ('done', 'not_done', 'unknown')
      AND NEW.basis IS OLD.basis
      AND NEW.basis_ref IS OLD.basis_ref
      AND NEW.started_at IS OLD.started_at
      AND NEW.hold_until IS OLD.hold_until
    )
  )
)
BEGIN SELECT RAISE(ABORT, 'ACTION_LEDGER_APPEND_ONLY'); END;

CREATE INDEX memory_people_fk_merged_into ON memory_people(merged_into);
CREATE INDEX memory_person_links_fk_other_person_id ON memory_person_links(other_person_id);
CREATE INDEX memory_person_suggestions_fk_candidate_id ON memory_person_suggestions(candidate_id);
