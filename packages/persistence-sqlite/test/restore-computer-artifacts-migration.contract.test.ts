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

describe("restore computer artifacts migration", () => {
  it("clears the deleted mark on files saved since computer files were recorded, and keeps older marks", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-restore-artifacts-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const index = migrations.findIndex(({ name }) => name === "restore_computer_artifacts");
    expect(index).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, index));
    database.pragma("foreign_keys = OFF");
    const insert = database.prepare(
      `INSERT INTO thread_artifacts (id, owner_id, agent_id, thread_id, run_id, tool_call_id, source,
        path, kind, media_type, size_bytes, sha256, version, copy_ref, overlapped, created_at, deleted_at)
       VALUES (?, 'o', 'a', 't', 'r', ?, 'bash', ?, 'web', 'text/html', 10, NULL, 1, ?, 0, ?, ?)`,
    );
    const marked = "2026-11-30T00:00:00.000Z";
    insert.run("new-gone", "c1", "game-2048.html", "payload-1", "2026-11-29T19:30:00.000Z", marked);
    insert.run("old-gone", "c2", "old.html", "payload-2", "2026-11-20T00:00:00.000Z", marked);
    insert.run("new-no-copy", "c3", "x.html", null, "2026-11-29T19:30:00.000Z", marked);
    insert.run("new-alive", "c4", "alive.html", "payload-3", "2026-11-29T19:30:00.000Z", null);
    database.pragma("foreign_keys = ON");

    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "snapshot.sqlite"),
    );
    applyMigrations(database, migrations.slice(0, index + 1), { snapshot });

    const rows = database
      .prepare("SELECT id, deleted_at AS deletedAt FROM thread_artifacts ORDER BY id")
      .all();
    expect(rows).toEqual([
      { id: "new-alive", deletedAt: null },
      { id: "new-gone", deletedAt: null },
      { id: "new-no-copy", deletedAt: marked },
      { id: "old-gone", deletedAt: marked },
    ]);
    database.close();
  }, 30_000);
});
