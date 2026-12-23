import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { openQualifiedDatabase, schemaCatalog } from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { expect, it } from "vitest";

it("[ADR-0366] 每一张项目的表都登记了归谁管、怎么加密、怎么删", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-project-tables-"));
  const file = path.join(directory, "product.sqlite");
  await copyMigratedDatabase(file);
  const database = openQualifiedDatabase(file);
  try {
    const created = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'project*' ORDER BY name",
      )
      .pluck()
      .all() as string[];
    expect(created).toEqual(["project_lines", "projects"]);
    for (const name of created)
      expect(schemaCatalog.find(({ table }) => table === name)).toMatchObject({
        productPort: "ProjectStorePort",
        encryption: "metadata_only",
      });
  } finally {
    database.close();
    await rm(directory, { recursive: true });
  }
});
