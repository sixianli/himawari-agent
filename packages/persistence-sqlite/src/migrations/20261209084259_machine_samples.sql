CREATE TABLE service_processes (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  release TEXT CHECK (release IS NULL OR length(trim(release)) BETWEEN 1 AND 120),
  last_sample_at TEXT NOT NULL CHECK (last_sample_at >= started_at),
  stopped_at TEXT CHECK (stopped_at IS NULL OR stopped_at >= started_at),
  PRIMARY KEY (owner_id, agent_id, started_at)
) STRICT;

CREATE TABLE machine_samples (
  owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  minute TEXT NOT NULL,
  process_started_at TEXT NOT NULL,
  cpu_permille INTEGER CHECK (cpu_permille IS NULL OR cpu_permille BETWEEN 0 AND 1000),
  memory_used_bytes INTEGER NOT NULL CHECK (memory_used_bytes >= 0),
  memory_total_bytes INTEGER NOT NULL CHECK (memory_total_bytes > 0),
  service_memory_bytes INTEGER NOT NULL CHECK (service_memory_bytes >= 0),
  disk_free_bytes INTEGER CHECK (disk_free_bytes IS NULL OR disk_free_bytes >= 0),
  disk_total_bytes INTEGER CHECK (disk_total_bytes IS NULL OR disk_total_bytes > 0),
  database_bytes INTEGER CHECK (database_bytes IS NULL OR database_bytes >= 0),
  network_received_bytes INTEGER CHECK (network_received_bytes IS NULL OR network_received_bytes >= 0),
  network_sent_bytes INTEGER CHECK (network_sent_bytes IS NULL OR network_sent_bytes >= 0),
  PRIMARY KEY (owner_id, agent_id, minute),
  FOREIGN KEY (owner_id, agent_id, process_started_at)
    REFERENCES service_processes(owner_id, agent_id, started_at) ON DELETE CASCADE
) STRICT;

CREATE INDEX machine_samples_process_index
  ON machine_samples(owner_id, agent_id, process_started_at);
