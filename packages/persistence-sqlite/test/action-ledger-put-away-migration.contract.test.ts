import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHAT_CONTENT_REGISTRY } from "../src/chat-deletion/chat-content-registry.ts";
import { chatContentRegistryProblems } from "../src/chat-deletion/registry-problems.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";
import { openMigratedDatabase } from "./support/migrated-database.ts";

const directories: string[] = [];
const AT = "2027-01-01T09:11:39.000Z";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("[ADR-0446] ledger entries put away with the file they are about", () => {
  it("[I-270101-zb76] is registered for chat deletion, described with its port, and goes with its ledger entry", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-put-away-"));
    directories.push(directory);
    const database = await openMigratedDatabase(path.join(directory, "product.sqlite"));
    try {
      expect(chatContentRegistryProblems(database, CHAT_CONTENT_REGISTRY)).toEqual([]);
      expect(schemaCatalog.find(({ table }) => table === "action_ledger_put_away")).toMatchObject({
        productPort: "ActionLedgerStorePort",
        encryption: "none",
        deletion: "removed with its ledger entry",
      });

      expect(() =>
        database
          .prepare("INSERT INTO action_ledger_put_away (entry_id, put_away_at) VALUES ('none', ?)")
          .run(AT),
      ).toThrow(/FOREIGN KEY/u);
      expect(
        database
          .prepare(
            `SELECT "table", on_delete FROM pragma_foreign_key_list('action_ledger_put_away')`,
          )
          .all(),
      ).toEqual([{ table: "action_ledger", on_delete: "CASCADE" }]);
    } finally {
      database.close();
    }
  });
});
