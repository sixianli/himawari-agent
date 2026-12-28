import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase } from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("[ADR-0416] the table that keeps how each step came out", () => {
  it("is catalogued as pointers to protected sentences and goes with its round", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-step-results-table-"));
    directories.push(directory);
    const file = path.join(directory, "product.sqlite");
    await copyMigratedDatabase(file);
    const database = openQualifiedDatabase(file);
    try {
      const parents = database.pragma("foreign_key_list(step_results)") as {
        table: string;
        on_delete: string;
      }[];
      expect(parents.find(({ table }) => table === "runs")?.on_delete).toBe("CASCADE");
      expect(schemaCatalog.find(({ table }) => table === "step_results")).toMatchObject({
        productPort: "StepResultStorePort",
        encryption: "payload_reference",
        deletion: "cascade with Owner, Agent or Run deletion",
      });
    } finally {
      database.close();
    }
  });
});
