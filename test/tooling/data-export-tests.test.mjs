import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  DATA_EXPORT_FIXTURE,
  failureLine,
  filesThatMigrateFromScratch,
} from "../../scripts/data-export-tests.mjs";

const read = (file) => readFileSync(path.join(repositoryRoot, file), "utf8");

describe("data export tests keep their time limit on a busy machine [I-261216-2qxj]", () => {
  it("no test builds its database by running every migration again", () => {
    expect(filesThatMigrateFromScratch(read)).toEqual([]);
  });

  it("names the file that does, as the shared fixture did in run 51224308678", () => {
    const before = "  applyMigrations(database, await loadBundledMigrations());\n";
    expect(
      filesThatMigrateFromScratch((file) =>
        file === DATA_EXPORT_FIXTURE ? before : "copyMigratedDatabase(databasePath)",
      ),
    ).toEqual([DATA_EXPORT_FIXTURE]);
  });

  it("says how long a failed test took and why, so a timeout is not mistaken for a wrong result", () => {
    expect(
      failureLine({
        fullName: "data export: same hits",
        duration: 30_012.4,
        failureMessages: ["Error: STACK_TRACE_ERROR\n    at somewhere"],
      }),
    ).toBe("DATA_EXPORT_FAILED data export: same hits（30.0 秒）Error: STACK_TRACE_ERROR");
  });
});
