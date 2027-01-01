CREATE TABLE rows_left_in_dropped_tables (
  row_count INTEGER NOT NULL CONSTRAINT dropped_tables_are_empty CHECK (row_count = 0)
) STRICT;
INSERT INTO rows_left_in_dropped_tables SELECT COUNT(*) FROM gateway_stream_events;
INSERT INTO rows_left_in_dropped_tables SELECT COUNT(*) FROM gateway_run_snapshots;
INSERT INTO rows_left_in_dropped_tables SELECT COUNT(*) FROM gateway_thread_snapshots;
INSERT INTO rows_left_in_dropped_tables SELECT COUNT(*) FROM gateway_read_model_metadata;
INSERT INTO rows_left_in_dropped_tables SELECT COUNT(*) FROM thread_fork_lineage;
DROP TABLE rows_left_in_dropped_tables;
DROP TRIGGER thread_fork_source_deleted;
DROP TABLE gateway_stream_events;
DROP TABLE gateway_run_snapshots;
DROP TABLE gateway_thread_snapshots;
DROP TABLE gateway_read_model_metadata;
DROP TABLE thread_fork_lineage;
