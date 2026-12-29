CREATE TABLE device_ability_choices (
  device_id TEXT NOT NULL REFERENCES paired_devices(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (length(action) BETWEEN 3 AND 64),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  choice TEXT NOT NULL CHECK (choice IN ('do', 'ask', 'never')),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (device_id, action)
) STRICT;

INSERT INTO device_ability_choices
  (device_id, action, owner_id, agent_id, revision, choice, updated_at)
SELECT DISTINCT policy.device_id, blocked.value, policy.owner_id, policy.agent_id, 1, 'never',
       policy.updated_at
  FROM device_policies AS policy, json_each(policy.blocked_actions) AS blocked;
