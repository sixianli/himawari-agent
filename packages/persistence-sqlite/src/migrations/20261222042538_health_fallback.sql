CREATE TABLE health_fallback (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  switched_on INTEGER NOT NULL CHECK (switched_on IN (0, 1)),
  as_of_ms INTEGER CHECK (as_of_ms IS NULL OR as_of_ms >= 0),
  PRIMARY KEY (owner_id, agent_id)
) STRICT;

CREATE TABLE health_fallback_days (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (day GLOB '????-??-??'),
  figures TEXT NOT NULL CHECK (json_valid(figures) AND json_type(figures) = 'object'),
  PRIMARY KEY (owner_id, agent_id, day)
) STRICT;

INSERT INTO health_fallback (owner_id, agent_id, switched_on, as_of_ms)
SELECT owner_id, agent_id, 1, MAX(received_at_ms)
  FROM perception_records
 WHERE type IN ('health.day', 'health.sample') AND status = 'active'
   AND local_day > date('now', '-30 days')
 GROUP BY owner_id, agent_id;

WITH kept AS (
  SELECT owner_id, agent_id, local_day, received_at_ms, id, type, evidence
    FROM perception_records
   WHERE type IN ('health.day', 'health.sample') AND status = 'active'
     AND local_day > date('now', '-30 days')
), figures AS (
  SELECT owner_id, agent_id, local_day, received_at_ms, id, 'sleepAnalysis' AS kind,
         json_extract(evidence, '$.asleepMinutes') AS value, 'min' AS unit
    FROM kept WHERE type = 'health.day'
  UNION ALL
  SELECT owner_id, agent_id, local_day, received_at_ms, id, 'stepCount',
         json_extract(evidence, '$.steps'), 'count'
    FROM kept WHERE type = 'health.day'
  UNION ALL
  SELECT owner_id, agent_id, local_day, received_at_ms, id, 'restingHeartRate',
         json_extract(evidence, '$.restingHeartRate'), 'count/min'
    FROM kept WHERE type = 'health.day'
  UNION ALL
  SELECT owner_id, agent_id, local_day, MAX(received_at_ms), MAX(id), 'workout',
         SUM(json_extract(evidence, '$.value')), 'min'
    FROM kept WHERE type = 'health.sample'
   GROUP BY owner_id, agent_id, local_day
), latest AS (
  SELECT owner_id, agent_id, local_day, kind, value, unit,
         ROW_NUMBER() OVER (
           PARTITION BY owner_id, agent_id, local_day, kind ORDER BY received_at_ms DESC, id DESC
         ) AS rank
    FROM figures WHERE value IS NOT NULL
)
INSERT INTO health_fallback_days (owner_id, agent_id, day, figures)
SELECT owner_id, agent_id, local_day,
       json_group_object(kind, json_object('value', value, 'unit', unit))
  FROM latest WHERE rank = 1
 GROUP BY owner_id, agent_id, local_day;

DELETE FROM perception_records WHERE type IN ('health.day', 'health.sample');

UPDATE perception_episodes SET
  record_count = (SELECT COUNT(*) FROM perception_records
                   WHERE episode_id = perception_episodes.id AND status = 'active'),
  status = CASE WHEN EXISTS (SELECT 1 FROM perception_records
                   WHERE episode_id = perception_episodes.id AND status = 'active')
                THEN 'active' ELSE 'deleted' END
 WHERE record_count <> (SELECT COUNT(*) FROM perception_records
                         WHERE episode_id = perception_episodes.id AND status = 'active');
