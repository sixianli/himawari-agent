import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { schemaCatalog } from "../src/schema-catalog.ts";
import { openMigratedDatabase } from "./support/migrated-database.ts";

const TABLES = ["app_connection_profiles", "file_labels", "owner_place_names"];

it("[ADR-0385] the tables behind the new pages exist and are catalogued with who removes them", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-second-level-tables-"));
  try {
    const database = await openMigratedDatabase(path.join(directory, "product.sqlite"));
    const created = database
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
      .pluck()
      .all() as string[];
    database.close();
    expect(created).toEqual(expect.arrayContaining(TABLES));
    const catalogued = schemaCatalog.filter(({ table }) => TABLES.includes(table));
    expect(catalogued.map(({ table }) => table).sort()).toEqual(TABLES);
    expect(catalogued.find(({ table }) => table === "file_labels")?.productPort).toBe(
      "FileLabelStorePort",
    );
  } finally {
    await rm(directory, { recursive: true });
  }
});
