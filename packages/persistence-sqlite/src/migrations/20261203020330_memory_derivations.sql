CREATE TABLE memory_derivations (
  id INTEGER PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  downstream_memory_id TEXT NOT NULL REFERENCES memory_records(id) ON DELETE CASCADE,
  downstream_revision INTEGER NOT NULL CHECK (downstream_revision >= 1),
  upstream_memory_id TEXT NOT NULL REFERENCES memory_records(id) ON DELETE CASCADE,
  upstream_revision INTEGER CHECK (upstream_revision IS NULL OR upstream_revision >= 1),
  batch_id TEXT NOT NULL CHECK (length(batch_id) BETWEEN 1 AND 200),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  CHECK (downstream_memory_id <> upstream_memory_id),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
) STRICT;

CREATE UNIQUE INDEX memory_derivations_edge_index
  ON memory_derivations(downstream_memory_id, upstream_memory_id, downstream_revision);

CREATE INDEX memory_derivations_upstream_index
  ON memory_derivations(upstream_memory_id) WHERE valid_to IS NULL;

CREATE INDEX memory_derivations_downstream_index
  ON memory_derivations(downstream_memory_id) WHERE valid_to IS NULL;

CREATE INDEX memory_derivations_batch_index ON memory_derivations(batch_id);

INSERT OR IGNORE INTO memory_derivations (
  owner_id, agent_id, downstream_memory_id, downstream_revision, upstream_memory_id,
  upstream_revision, batch_id, valid_from, valid_to
)
SELECT change.owner_id, change.agent_id, change.memory_id, change.after_revision,
  basis.memory_id, NULL, change.consolidation_id, change.created_at, change.undone_at
FROM memory_consolidation_changes AS change
JOIN memory_consolidation_change_basis AS basis ON basis.change_id = change.id
WHERE change.action = 'reflect' AND change.memory_id <> basis.memory_id
  AND (change.undone_at IS NULL OR change.undone_at >= change.created_at);
