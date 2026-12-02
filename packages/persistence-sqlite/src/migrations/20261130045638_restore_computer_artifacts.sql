UPDATE thread_artifacts SET deleted_at = NULL
WHERE deleted_at IS NOT NULL AND copy_ref IS NOT NULL AND created_at >= '2026-11-29T18:50:00.000Z';
