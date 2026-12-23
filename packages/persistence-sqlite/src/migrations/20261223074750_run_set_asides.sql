CREATE TABLE run_set_asides (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  set_aside_at TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 64),
  after_sequence INTEGER NOT NULL CHECK (after_sequence >= 0),
  history_segment_id TEXT,
  history_length INTEGER CHECK (history_length IS NULL OR history_length >= 0),
  history_classification TEXT,
  CHECK ((history_segment_id IS NULL) = (history_length IS NULL)),
  CHECK ((history_segment_id IS NULL) = (history_classification IS NULL))
) STRICT;

CREATE INDEX run_set_asides_thread_index ON run_set_asides(owner_id, agent_id, thread_id, run_id);
CREATE INDEX run_set_asides_agent_index ON run_set_asides(agent_id);
CREATE INDEX run_set_asides_thread_only_index ON run_set_asides(thread_id);

INSERT INTO run_set_asides (
  run_id, owner_id, agent_id, thread_id, set_aside_at, reason, after_sequence,
  history_segment_id, history_length, history_classification
)
SELECT r.id, r.owner_id, r.agent_id, r.thread_id, r.updated_at,
  CASE WHEN r.status = 'awaiting_approval' THEN 'waited_for_owner' ELSE 'background_command' END,
  th.message_watermark, head.segment_id, head.length, head.classification
FROM runs r
JOIN threads th ON th.id = r.thread_id
LEFT JOIN conversation_heads head ON head.owner_id = r.owner_id AND head.agent_id = r.agent_id
  AND head.run_id = r.id
WHERE (
  r.status = 'awaiting_approval' AND EXISTS (
    SELECT 1 FROM turns own JOIN turns later ON later.thread_id = own.thread_id
      AND later.turn_index > own.turn_index
    WHERE own.run_id = r.id
  )
) OR EXISTS (
  SELECT 1 FROM run_background_holds hold
  WHERE hold.owner_id = r.owner_id AND hold.agent_id = r.agent_id AND hold.run_id = r.id
    AND hold.released_at IS NULL
);
