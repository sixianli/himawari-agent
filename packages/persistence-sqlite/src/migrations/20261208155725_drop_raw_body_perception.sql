UPDATE perception_records SET episode_id = NULL
 WHERE type = 'health.sample' AND episode_id IS NOT NULL;

DELETE FROM perception_records
 WHERE type = 'motion.activity'
    OR (type = 'health.sample' AND json_extract(evidence, '$.subtype') <> 'workout');

UPDATE perception_episodes SET
  record_count = (SELECT COUNT(*) FROM perception_records
                   WHERE episode_id = perception_episodes.id AND status = 'active'),
  status = CASE WHEN EXISTS (SELECT 1 FROM perception_records
                   WHERE episode_id = perception_episodes.id AND status = 'active')
                THEN 'active' ELSE 'deleted' END
 WHERE record_count <> (SELECT COUNT(*) FROM perception_records
                         WHERE episode_id = perception_episodes.id AND status = 'active');
