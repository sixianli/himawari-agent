ALTER TABLE own_mail_addresses ADD COLUMN registration_started_at TEXT
  CHECK (
    registration_started_at IS NULL
    OR (site IS NOT NULL AND registration_started_at GLOB '????-??-??T??:??:??.???Z')
  );
