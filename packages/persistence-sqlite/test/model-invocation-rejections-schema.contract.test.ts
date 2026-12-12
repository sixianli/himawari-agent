import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { applyMigrations, loadBundledMigrations, openQualifiedDatabase } from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("the record of a model call the provider refused", () => {
  it("keeps only the HTTP status and time, is catalogued as metadata, and goes with its call", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-rejections-schema-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    applyMigrations(database, await loadBundledMigrations());
    const columns = database
      .prepare("SELECT name FROM pragma_table_info('model_invocation_rejections') ORDER BY cid")
      .all()
      .map((row) => (row as { name: string }).name);
    const parents = database
      .prepare(
        "SELECT \"table\", on_delete AS onDelete FROM pragma_foreign_key_list('model_invocation_rejections')",
      )
      .all();
    database.close();
    expect(columns).toEqual([
      "owner_id",
      "agent_id",
      "invocation_id",
      "http_status",
      "rejected_at",
    ]);
    expect(parents).toEqual([
      { table: "model_invocation_identities", onDelete: "CASCADE" },
      { table: "model_invocation_identities", onDelete: "CASCADE" },
      { table: "model_invocation_identities", onDelete: "CASCADE" },
    ]);
    expect(
      schemaCatalog.find(({ table }) => table === "model_invocation_rejections"),
    ).toMatchObject({
      productPort: "ModelInvocationIdentityPort",
      encryption: "metadata_only",
      deletion: "cascade with its model invocation identity",
    });
  });
});
