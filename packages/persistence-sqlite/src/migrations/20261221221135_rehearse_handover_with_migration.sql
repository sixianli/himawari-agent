CREATE TABLE handover_rehearsals (
  rehearsal_id TEXT NOT NULL PRIMARY KEY,
  noted_at TEXT NOT NULL
);
CREATE INDEX handover_rehearsals_noted_at ON handover_rehearsals (noted_at);
ALTER TABLE model_route_alerts ADD COLUMN handover_rehearsal_note TEXT;
INSERT INTO handover_rehearsals (rehearsal_id, noted_at) VALUES ('rehearsal-1', '2026-12-21T22:11:35.000Z');
