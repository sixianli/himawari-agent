CREATE TABLE own_mail_months (
  month TEXT PRIMARY KEY CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  free_mails INTEGER NOT NULL CHECK (free_mails >= 0),
  read_at TEXT NOT NULL CHECK (read_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE TABLE own_mail_submissions (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  owner_id TEXT REFERENCES owners(id) ON DELETE SET NULL,
  agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
  month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  mails INTEGER NOT NULL CHECK (mails > 0),
  created_at TEXT NOT NULL CHECK (created_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;

CREATE INDEX own_mail_submissions_month ON own_mail_submissions (month);
CREATE INDEX own_mail_submissions_fk_owner_id ON own_mail_submissions (owner_id);
CREATE INDEX own_mail_submissions_fk_agent_id ON own_mail_submissions (agent_id);

CREATE TABLE own_mail_names (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 240),
  updated_at TEXT NOT NULL CHECK (updated_at GLOB '????-??-??T??:??:??.???Z'),
  PRIMARY KEY (owner_id, agent_id)
) STRICT;

CREATE INDEX own_mail_names_fk_agent_id ON own_mail_names (agent_id);
