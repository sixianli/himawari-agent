UPDATE approval_requests
SET record_json = json_set(record_json, '$.answerGoesTo', 'program')
WHERE status = 'pending'
  AND record_json IS NOT NULL
  AND (
    json_type(record_json, '$.display.handOver') = 'object'
    OR json_type(record_json, '$.display.passwordAsk') = 'object'
    OR json_extract(record_json, '$.display.macChrome.state') = 'away'
    OR json_extract(record_json, '$.intentSnapshot.capabilityRef') = 'workspace.file.apply'
    OR EXISTS (
      SELECT 1 FROM json_each(record_json, '$.intentSnapshot.targets')
      WHERE json_extract(json_each.value, '$.type') IN ('soul-proposal', 'skill-trial')
    )
  );
