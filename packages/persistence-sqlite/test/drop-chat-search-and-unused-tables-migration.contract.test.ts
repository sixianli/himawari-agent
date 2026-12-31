import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
} from "../src/index.ts";

const AT = "2026-12-30T00:00:00.000Z";
const DROPPED = [
  "memory_conversation_review_changes",
  "memory_conversation_reviews",
  "run_checkpoints",
  "storage_health_samples",
  "thread_search_projection",
  "thread_title_search_projection",
];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

type Database = ReturnType<typeof openQualifiedDatabase>;

const objects = (database: Database) =>
  database
    .prepare(
      "SELECT type, name, tbl_name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
    )
    .all() as { type: string; name: string; tbl_name: string }[];

it("[ADR 0306] drops the chat search index and four unused tables, keeps the chat, and a memory can still be deleted", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-search-drop-"));
  directories.push(directory);
  const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  const migrations = await loadBundledMigrations();
  const position = migrations.findIndex(
    ({ name }) => name === "drop_chat_search_and_unused_tables",
  );
  applyMigrations(database, migrations.slice(0, position));
  const insert = (table: string, row: Record<string, unknown>) =>
    database
      .prepare(
        `INSERT INTO ${table} (${Object.keys(row).join(", ")})
         VALUES (${Object.keys(row).map((name) => `@${name}`)})`,
      )
      .run(row);
  const scope = { owner_id: "owner", agent_id: "agent" };
  insert("owners", { id: "owner", revision: 0 });
  insert("agents", { id: "agent", owner_id: "owner", revision: 0 });
  insert("threads", {
    id: "chat",
    ...scope,
    revision: 0,
    status: "open",
    created_at: AT,
    updated_at: AT,
  });
  insert("thread_title_search_projection", {
    ...scope,
    thread_id: "chat",
    title_revision: 1,
    classification: "private",
    token_ref: "token",
    projection_version: "1",
  });
  insert("memory_conversation_reviews", {
    id: "review",
    ...scope,
    thread_id: "chat",
    episode_id: "episode",
    episode_created_at: AT,
    day: "2026-12-30",
    status: "completed",
    attempts: 1,
    started_at: AT,
  });
  insert("memory_conversation_review_changes", {
    review_id: "review",
    memory_id: "memory",
    action: "created",
    source_message_id: "message",
    created_at: AT,
  });
  const before = objects(database);
  const chat = database.prepare("SELECT * FROM threads").all();
  expect(chat).toHaveLength(1);

  const snapshot = await createVerifiedMigrationSnapshot(
    database,
    path.join(directory, "pre-migration.sqlite"),
  );
  applyMigrations(database, migrations.slice(0, position + 1), { snapshot });

  expect(database.prepare("SELECT * FROM threads").all()).toEqual(chat);
  expect(objects(database)).toEqual(
    before.filter(
      ({ name, tbl_name }) =>
        !DROPPED.includes(tbl_name) && name !== "memory_conversation_review_changes_memory_deleted",
    ),
  );
  expect(database.pragma("foreign_key_check")).toEqual([]);
  expect(() => database.prepare("DELETE FROM memory_records").run()).not.toThrow();
  database.close();
}, 60_000);
