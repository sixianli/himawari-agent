import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { applyMigrations, loadBundledMigrations, openQualifiedDatabase } from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const directories: string[] = [];
const AT = "2026-12-15T09:11:39.000Z";
const SHA = "a".repeat(64);

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("held file changes migration", () => {
  it("[I-261216-l8rv] lists the table with its port, keeps a deletion free of an after copy, and goes with the owner", async () => {
    const entry = schemaCatalog.find(({ table }) => table === "held_file_changes");
    expect(entry?.productPort).toBe("ThreadArtifactStorePort");
    expect(entry?.deletion).toBe("cascade with Owner or Agent deletion");

    const directory = await mkdtemp(path.join(tmpdir(), "himawari-held-changes-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    applyMigrations(database, await loadBundledMigrations());
    database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
    database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
    const insert = database.prepare(
      `INSERT INTO held_file_changes (id, owner_id, agent_id, thread_id, run_id, tool_call_id,
        approval_id, path, kind, sha256_before, sha256_after, size_bytes, proposed_copy_ref,
        state, created_at, expires_at, settled_at)
       VALUES (?, 'o', 'a', 't', 'r', ?, ?, 'pvz.html', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run("deleted", "c1", "ap1", "deleted", SHA, null, null, null, "pending", AT, AT, null);
    insert.run("modified", "c2", "ap2", "modified", SHA, SHA, 10, "copy", "applied", AT, AT, AT);
    expect(() =>
      insert.run(
        "bad-delete",
        "c3",
        "ap3",
        "deleted",
        SHA,
        SHA,
        10,
        "copy",
        "pending",
        AT,
        AT,
        null,
      ),
    ).toThrow(/CHECK/u);
    expect(() =>
      insert.run("bad-state", "c4", "ap4", "modified", SHA, SHA, 10, "copy", "pending", AT, AT, AT),
    ).toThrow(/CHECK/u);
    expect(() =>
      insert.run(
        "same-card",
        "c5",
        "ap1",
        "deleted",
        SHA,
        null,
        null,
        null,
        "pending",
        AT,
        AT,
        null,
      ),
    ).toThrow(/UNIQUE/u);

    database.prepare("DELETE FROM agents WHERE id = 'a'").run();
    expect(database.prepare("SELECT count(*) AS count FROM held_file_changes").get()).toEqual({
      count: 0,
    });
    database.close();
  });
});
