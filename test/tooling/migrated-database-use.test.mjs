import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const EVERY_MIGRATION_BY_HAND =
  /applyMigrations\(\s*[\w.]+,\s*await loadBundledMigrations\(\)\s*,?\s*\)|const (\w+) = await loadBundledMigrations\(\);\s*applyMigrations\(\s*[\w.]+,\s*\1\s*\)/u;
const TESTS_THE_MIGRATIONS = /migration|schema-contract|foreign-key-indexes|migrated-database/u;

const migratesByHand = (source) => EVERY_MIGRATION_BY_HAND.test(source);
const testSources = () =>
  execFileSync(
    "git",
    [
      "ls-files",
      "--",
      ":(glob)test/**/*.ts",
      ":(glob)apps/*/test/**/*.ts",
      ":(glob)packages/*/test/**/*.ts",
    ],
    { cwd: repositoryRoot, encoding: "utf8" },
  )
    .split("\n")
    .filter((file) => file && !file.startsWith("test/qualification/"));

describe("用例不自己从头跑一遍全部迁移 [I-261216-2qxj]", () => {
  it.each([
    "const database = openQualifiedDatabase(file);\n  applyMigrations(database, await loadBundledMigrations());",
    "const migrations = await loadBundledMigrations();\n  applyMigrations(database, migrations);",
  ])("认得出自己从头跑的写法：%j", (source) => {
    expect(migratesByHand(source)).toBe(true);
  });

  it.each([
    "const database = await openMigratedDatabase(file);",
    "applyMigrations(database, (await loadBundledMigrations()).slice(0, 25));",
    "applyMigrations(database, migrations, { snapshot });",
  ])("不拦拷贝现成的，也不拦只跑到某一步的：%j", (source) => {
    expect(migratesByHand(source)).toBe(false);
  });

  it("除了测迁移本身的文件，都用 openMigratedDatabase 拷贝同一份迁移好的库", () => {
    const offenders = testSources().filter(
      (file) =>
        !TESTS_THE_MIGRATIONS.test(path.basename(file)) &&
        migratesByHand(readFileSync(path.join(repositoryRoot, file), "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
