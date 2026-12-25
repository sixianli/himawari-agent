import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
} from "../src/index.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

const T0 = "2026-12-01T00:00:00.000Z";

describe("drop the memory topic label and the unused approval table", () => {
  it("removes sensitive_topic and memory_approval_requests and keeps every memory", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-drop-topic-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    try {
      const migrations = await loadBundledMigrations();
      const sequence = migrations.findIndex(
        ({ name }) => name === "drop_sensitive_topic_and_memory_approvals",
      );
      expect(sequence).toBeGreaterThan(0);
      applyMigrations(database, migrations.slice(0, sequence));
      database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
      database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
      database
        .prepare(
          `INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
            content_digest, lifecycle_state, created_at)
           VALUES ('p1', 'o', 'a', 'private', 'sqlite_blob', x'00', 'd', 'active', ?)`,
        )
        .run(T0);
      database
        .prepare(
          `INSERT INTO memory_records (id, owner_id, agent_id, revision, status, content_ref,
            classification, inference, confidence_permille, policy_version, updated_at, category,
            sensitive_topic)
           VALUES ('m1', 'o', 'a', 1, 'active', 'p1', 'private', 0, 900, 'v1', ?, 'health', 'health')`,
        )
        .run(T0);
      database.pragma("foreign_keys = ON");
      const snapshot = await createVerifiedMigrationSnapshot(
        database,
        path.join(directory, "snapshot.sqlite"),
      );
      applyMigrations(database, migrations, { snapshot });
      const columns = (
        database.prepare("SELECT name FROM pragma_table_info('memory_records')").all() as {
          name: string;
        }[]
      ).map(({ name }) => name);
      expect(columns).not.toContain("sensitive_topic");
      expect(columns).toContain("category");
      expect(
        database
          .prepare("SELECT name FROM sqlite_master WHERE name LIKE 'memory_approval_requests%'")
          .all(),
      ).toEqual([]);
      expect(
        database.prepare("SELECT id, category, content_ref FROM memory_records").all(),
      ).toEqual([{ id: "m1", category: "health", content_ref: "p1" }]);
    } finally {
      database.close();
    }
  }, 30_000);
});
