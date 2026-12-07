CREATE TABLE memory_change_batch_rule_actions (
  action TEXT PRIMARY KEY CHECK (length(action) BETWEEN 1 AND 40)
) STRICT;

INSERT INTO memory_change_batch_rule_actions (action) VALUES ('updated'), ('suspended'), ('unsure');

CREATE TABLE memory_change_batch_rules (
  batch_id TEXT NOT NULL REFERENCES memory_change_batches(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  rule_id TEXT NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 64),
  action TEXT NOT NULL REFERENCES memory_change_batch_rule_actions(action),
  before_revision INTEGER NOT NULL CHECK (before_revision >= 1),
  before_status TEXT NOT NULL CHECK (length(before_status) BETWEEN 1 AND 40),
  before_parameters TEXT NOT NULL CHECK (
    json_valid(before_parameters) AND json_type(before_parameters) = 'object'
  ),
  after_revision INTEGER NOT NULL CHECK (after_revision >= before_revision),
  after_parameters TEXT CHECK (
    after_parameters IS NULL OR (json_valid(after_parameters) AND json_type(after_parameters) = 'object')
  ),
  recorded_at TEXT NOT NULL,
  undone_revision INTEGER CHECK (undone_revision IS NULL OR undone_revision > after_revision),
  PRIMARY KEY (batch_id, rule_id),
  FOREIGN KEY (owner_id, agent_id, rule_id)
    REFERENCES rule_book_rules(owner_id, agent_id, rule_id) ON DELETE CASCADE,
  CHECK ((action = 'unsure') = (after_revision = before_revision)),
  CHECK ((action = 'unsure') = (after_parameters IS NULL))
) STRICT;

CREATE INDEX memory_change_batch_rules_rule_index
  ON memory_change_batch_rules(owner_id, agent_id, rule_id);
