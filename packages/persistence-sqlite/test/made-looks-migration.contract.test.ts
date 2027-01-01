import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHAT_CONTENT_REGISTRY } from "../src/chat-deletion/chat-content-registry.ts";
import { chatContentRegistryProblems } from "../src/chat-deletion/registry-problems.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";
import { openMigratedDatabase } from "./support/migrated-database.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("[ADR-0445] tables of the looks somebody made", () => {
  it("say where the drawings are kept, stay when a chat is deleted, and lose every picture with its look", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-made-looks-"));
    directories.push(directory);
    const database = await openMigratedDatabase(path.join(directory, "product.sqlite"));
    try {
      expect(chatContentRegistryProblems(database, CHAT_CONTENT_REGISTRY)).toEqual([]);
      const described = (name: string) => schemaCatalog.find(({ table }) => table === name);
      expect(described("made_looks")).toMatchObject({
        productPort: "MadeLookStorePort",
        encryption: "payload_reference",
      });
      expect(described("made_look_pictures")).toMatchObject({
        productPort: "MadeLookStorePort",
        encryption: "payload_reference",
        deletion: "removed with its look",
      });
      expect(described("picture_drawings")).toMatchObject({
        productPort: "MadeLookStorePort",
        encryption: "metadata_only",
      });
      expect(
        database
          .prepare(
            `SELECT "from", "table", on_delete FROM pragma_foreign_key_list('made_look_pictures') ORDER BY "from"`,
          )
          .all(),
      ).toEqual([
        { from: "content_ref", table: "payloads", on_delete: "RESTRICT" },
        { from: "look_id", table: "made_looks", on_delete: "CASCADE" },
      ]);
    } finally {
      database.close();
    }
  });
});
