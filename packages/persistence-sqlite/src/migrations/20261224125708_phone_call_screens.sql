CREATE TABLE phone_call_cards (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  content_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  asked_until TEXT NOT NULL CHECK (asked_until GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX phone_call_cards_asked_until ON phone_call_cards (owner_id, agent_id, asked_until);
CREATE INDEX phone_call_cards_fk_agent_id ON phone_call_cards (agent_id);
CREATE INDEX phone_call_cards_fk_content_ref ON phone_call_cards (content_ref);

CREATE TABLE phone_call_activities (
  device_id TEXT NOT NULL REFERENCES paired_devices(id) ON DELETE CASCADE,
  call_id TEXT NOT NULL CHECK (length(call_id) <= 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  token TEXT NOT NULL CHECK (length(token) BETWEEN 2 AND 512 AND token NOT GLOB '*[^0-9a-f]*'),
  environment TEXT NOT NULL CHECK (environment IN ('development', 'production')),
  topic TEXT NOT NULL CHECK (length(topic) BETWEEN 1 AND 255),
  locale TEXT NOT NULL CHECK (locale IN ('zh-CN', 'en', 'ja')),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (device_id, call_id)
) STRICT;

CREATE INDEX phone_call_activities_scope ON phone_call_activities (owner_id, agent_id);
CREATE INDEX phone_call_activities_fk_agent_id ON phone_call_activities (agent_id);

INSERT INTO model_usage_purposes (purpose) VALUES ('phone-call');
