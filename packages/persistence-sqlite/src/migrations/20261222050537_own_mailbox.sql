CREATE TABLE own_mail_addresses (
  address TEXT PRIMARY KEY CHECK (length(address) BETWEEN 3 AND 320 AND address = lower(address)),
  owner_id TEXT REFERENCES owners(id) ON DELETE SET NULL,
  agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
  site TEXT CHECK (site IS NULL OR length(site) BETWEEN 1 AND 253),
  closed_at TEXT CHECK (closed_at IS NULL OR closed_at GLOB '????-??-??T??:??:??.???Z'),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX own_mail_addresses_owner ON own_mail_addresses (owner_id, agent_id, created_at);
CREATE INDEX own_mail_addresses_fk_agent_id ON own_mail_addresses (agent_id);

CREATE TABLE own_mail_pauses (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  paused_at TEXT NOT NULL CHECK (paused_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id)
) STRICT;

CREATE INDEX own_mail_pauses_fk_agent_id ON own_mail_pauses (agent_id);

CREATE TABLE own_mails (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  address TEXT NOT NULL REFERENCES own_mail_addresses(address) ON DELETE RESTRICT,
  sender TEXT NOT NULL CHECK (length(sender) BETWEEN 1 AND 32),
  conversation TEXT NOT NULL CHECK (length(conversation) BETWEEN 1 AND 128),
  message_key TEXT CHECK (message_key IS NULL OR length(message_key) = 64),
  identity TEXT NOT NULL CHECK (length(identity) = 64),
  content_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  received_at TEXT NOT NULL CHECK (received_at GLOB '????-??-??T??:??:??.???Z'),
  told_at TEXT CHECK (told_at IS NULL OR told_at GLOB '????-??-??T??:??:??.???Z'),
  UNIQUE (owner_id, agent_id, address, sender, identity)
) STRICT;

CREATE INDEX own_mails_recent ON own_mails (owner_id, agent_id, received_at, id);
CREATE INDEX own_mails_conversation ON own_mails (owner_id, agent_id, conversation, received_at);
CREATE INDEX own_mails_message_key ON own_mails (owner_id, agent_id, message_key);
CREATE INDEX own_mails_untold ON own_mails (owner_id, agent_id, received_at) WHERE told_at IS NULL;
CREATE INDEX own_mails_fk_agent_id ON own_mails (agent_id);
CREATE INDEX own_mails_fk_address ON own_mails (address);
CREATE INDEX own_mails_fk_content_ref ON own_mails (content_ref);

CREATE TABLE own_mail_files (
  mail_id TEXT NOT NULL REFERENCES own_mails(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 1000),
  content_ref TEXT NOT NULL REFERENCES payloads(ref) ON DELETE RESTRICT,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  PRIMARY KEY (mail_id, position)
) STRICT;

CREATE INDEX own_mail_files_fk_content_ref ON own_mail_files (content_ref);
