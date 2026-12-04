CREATE TABLE action_ledger (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 200),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 200),
  tool_call_id TEXT NOT NULL CHECK (length(tool_call_id) BETWEEN 1 AND 300),
  step TEXT CHECK (step IS NULL OR length(step) BETWEEN 1 AND 400),
  thread_id TEXT NOT NULL CHECK (length(thread_id) BETWEEN 1 AND 300),
  tool TEXT NOT NULL CHECK (length(tool) BETWEEN 1 AND 128),
  capability_ref TEXT NOT NULL CHECK (length(capability_ref) BETWEEN 1 AND 200),
  detail TEXT NOT NULL CHECK (
    json_valid(detail) AND json_type(detail) = 'object'
    AND json_type(detail, '$.zh') = 'text'
    AND json_type(detail, '$.en') = 'text'
    AND json_type(detail, '$.ja') = 'text'
    AND length(detail) <= 4000
  ),
  title TEXT CHECK (title IS NULL OR length(title) BETWEEN 1 AND 300),
  preview TEXT CHECK (preview IS NULL OR length(preview) BETWEEN 1 AND 2000),
  undo TEXT NOT NULL CHECK (undo IN ('program', 'assisted', 'none')),
  state TEXT NOT NULL CHECK (state IN ('asked', 'started', 'done', 'not_done', 'unknown')),
  basis TEXT CHECK (basis IS NULL OR basis IN ('approved', 'rule', 'allowance', 'option', 'policy')),
  basis_ref TEXT CHECK (basis_ref IS NULL OR length(basis_ref) BETWEEN 1 AND 300),
  error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 128),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z'),
  started_at TEXT CHECK (started_at IS NULL OR started_at GLOB '????-??-??T??:??:??.???Z'),
  settled_at TEXT CHECK (settled_at IS NULL OR settled_at GLOB '????-??-??T??:??:??.???Z'),
  CHECK ((state = 'asked') = (basis IS NULL)),
  CHECK ((state = 'asked') = (started_at IS NULL)),
  CHECK ((state IN ('asked', 'started')) = (settled_at IS NULL)),
  CHECK (basis_ref IS NULL OR basis IS NOT NULL),
  CHECK (error_code IS NULL OR state IN ('not_done', 'unknown'))
) STRICT;

CREATE INDEX action_ledger_time_index
  ON action_ledger(owner_id, agent_id, created_at DESC, id DESC);

CREATE INDEX action_ledger_call_index
  ON action_ledger(owner_id, agent_id, run_id, tool_call_id);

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
  AND NEW.detail IS OLD.detail
  AND NEW.title IS OLD.title
  AND NEW.preview IS OLD.preview
  AND NEW.undo IS OLD.undo
  AND NEW.created_at IS OLD.created_at
  AND (
    (OLD.state = 'asked' AND NEW.state = 'started')
    OR (
      OLD.state = 'started'
      AND NEW.state IN ('done', 'not_done', 'unknown')
      AND NEW.basis IS OLD.basis
      AND NEW.basis_ref IS OLD.basis_ref
      AND NEW.started_at IS OLD.started_at
    )
  )
)
BEGIN SELECT RAISE(ABORT, 'ACTION_LEDGER_APPEND_ONLY'); END;

CREATE TRIGGER action_ledger_no_delete BEFORE DELETE ON action_ledger
WHEN EXISTS (SELECT 1 FROM agents WHERE id = OLD.agent_id)
  AND EXISTS (SELECT 1 FROM owners WHERE id = OLD.owner_id)
BEGIN SELECT RAISE(ABORT, 'ACTION_LEDGER_APPEND_ONLY'); END;
