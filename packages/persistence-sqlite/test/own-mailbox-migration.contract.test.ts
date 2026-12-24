import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations, loadBundledMigrations, openQualifiedDatabase } from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const NOW = "2026-12-22T00:00:00.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("[ADR-0382] the tables behind Himawari's own mailbox", () => {
  it("deleting the owner takes the mails along but keeps the address, so nobody else gets it", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-own-mailbox-tables-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    try {
      applyMigrations(database, await loadBundledMigrations());
      database.exec(`
        INSERT INTO owners (id, revision) VALUES ('owner-mail', 0);
        INSERT INTO agents (id, owner_id, revision) VALUES ('agent-mail', 'owner-mail', 0);
        INSERT INTO own_mail_addresses (address, owner_id, agent_id, site, closed_at, created_at) VALUES
          ('himawari@mail.example', 'owner-mail', 'agent-mail', NULL, NULL, '${NOW}');
        INSERT INTO own_mail_pauses VALUES ('owner-mail', 'agent-mail', '${NOW}');
        INSERT INTO own_mail_names VALUES ('owner-mail', 'agent-mail', 'Andy', '${NOW}');
        INSERT INTO own_mail_submissions VALUES
          ('mail-1', 'owner-mail', 'agent-mail', '2026-12', 2, '${NOW}');
      `);
      database.prepare("DELETE FROM agents WHERE id = 'agent-mail'").run();
      database.prepare("DELETE FROM owners WHERE id = 'owner-mail'").run();
      expect(
        database.prepare("SELECT address, owner_id, agent_id FROM own_mail_addresses").all(),
      ).toEqual([{ address: "himawari@mail.example", owner_id: null, agent_id: null }]);
      expect(database.prepare("SELECT * FROM own_mail_pauses").all()).toEqual([]);
      expect(database.prepare("SELECT * FROM own_mail_names").all()).toEqual([]);
      expect(
        database.prepare("SELECT owner_id, agent_id, mails FROM own_mail_submissions").all(),
      ).toEqual([{ owner_id: null, agent_id: null, mails: 2 }]);
    } finally {
      database.close();
    }
  });

  it("the catalog says which of them point to protected letters", () => {
    expect(
      schemaCatalog
        .filter(({ table }) => table.startsWith("own_mail"))
        .map(({ table, encryption }) => [table, encryption]),
    ).toEqual([
      ["own_mail_addresses", "metadata_only"],
      ["own_mail_pauses", "none"],
      ["own_mails", "payload_reference"],
      ["own_mail_files", "payload_reference"],
      ["own_mail_reads", "metadata_only"],
      ["own_mail_names", "metadata_only"],
      ["own_mail_months", "none"],
      ["own_mail_submissions", "metadata_only"],
    ]);
  });
});
