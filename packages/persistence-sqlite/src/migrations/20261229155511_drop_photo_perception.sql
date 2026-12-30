DELETE FROM perception_records WHERE type IN ('photo.asset', 'photo.screenshot');

UPDATE perception_episodes SET
  record_count = (SELECT COUNT(*) FROM perception_records
                   WHERE episode_id = perception_episodes.id AND status = 'active'),
  status = CASE WHEN EXISTS (SELECT 1 FROM perception_records
                   WHERE episode_id = perception_episodes.id AND status = 'active')
                THEN 'active' ELSE 'deleted' END
 WHERE record_count <> (SELECT COUNT(*) FROM perception_records
                         WHERE episode_id = perception_episodes.id AND status = 'active');
