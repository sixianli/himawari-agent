CREATE TABLE action_ledger_put_away (
  entry_id TEXT PRIMARY KEY REFERENCES action_ledger(id) ON DELETE CASCADE,
  put_away_at TEXT NOT NULL CHECK (put_away_at GLOB '????-??-??T??:??:??.???Z')
) STRICT;
