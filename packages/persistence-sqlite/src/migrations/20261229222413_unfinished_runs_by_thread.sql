CREATE INDEX runs_unfinished_by_thread_index ON runs(thread_id)
  WHERE status NOT IN ('completed', 'failed', 'cancelled');
