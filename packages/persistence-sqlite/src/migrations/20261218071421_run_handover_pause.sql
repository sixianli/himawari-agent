ALTER TABLE run_coordination_checkpoints ADD COLUMN handover_pause_json TEXT CHECK (
  handover_pause_json IS NULL OR (
    json_valid(handover_pause_json)
    AND json_extract(handover_pause_json, '$.version') = 'handover-pause.v1'
    AND length(json_extract(handover_pause_json, '$.continuationRef')) > 0
    AND length(json_extract(handover_pause_json, '$.toolCallId')) > 0
    AND length(json_extract(handover_pause_json, '$.traceEventId')) > 0
  )
);
