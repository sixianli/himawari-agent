import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { applyMigrations, loadBundledMigrations, openQualifiedDatabase } from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const directories: string[] = [];
const CONVERSATION_TABLES = [
  "conversation_segments",
  "conversation_items",
  "conversation_heads",
  "conversation_covered_runs",
];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("conversation record migration", () => {
  it("lists the conversation record tables in the schema catalog as metadata the Run's artifact port owns", async () => {
    const tables = new Map(schemaCatalog.map((entry) => [entry.table, entry]));
    for (const table of CONVERSATION_TABLES) {
      expect(tables.get(table)?.productPort).toBe("RunPayloadArtifactPort");
      expect(tables.get(table)?.encryption).toBe("metadata_only");
    }
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-conversation-migration-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    try {
      applyMigrations(database, await loadBundledMigrations());
      const created = new Set(
        database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all(),
      );
      for (const table of CONVERSATION_TABLES) expect(created.has(table)).toBe(true);
    } finally {
      database.close();
    }
  });
});
