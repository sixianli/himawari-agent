import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, beforeEach, expect } from "vitest";

export const migrationHistoriesPerTestFile = { inMigrationPackage: 3, elsewhere: 1 };
const migrationPackage = "/packages/persistence-sqlite/";
const ledgerInsert = "INSERT INTO schema_migration_ledger";
const sharedTemplateDirectory = "himawari-sqlite-templates-";
const watchedState = Symbol.for("himawari.vitest.migration-budget");
const require = createRequire(import.meta.url);

export function migrationHistoryLength(
  directory = new URL("../../packages/persistence-sqlite/src/migrations/", import.meta.url),
) {
  return readdirSync(directory).filter((name) => name.endsWith(".sql")).length;
}

export function migrationBudgetFailure({ file, applied, history }) {
  const histories = file.includes(migrationPackage)
    ? migrationHistoriesPerTestFile.inMigrationPackage
    : migrationHistoriesPerTestFile.elsewhere;
  const allowed = history * histories;
  if (applied <= allowed) return undefined;
  return new Error(
    `TEST_MIGRATION_BUDGET_EXCEEDED ${file} 的用例一共执行了 ${applied} 条数据库迁移，上限是 ${allowed} 条（全部 ${history} 条迁移跑 ${histories} 遍）。每条用例都从空库迁移，机器一慢就会超过 5 秒时限。改成在 beforeAll 里迁移一次、每条用例复制或共用：要最新的库用 @himawari-agent/persistence-sqlite/test-support 的 copyMigratedDatabase，要停在中途版本或带种子数据的库用 packages/persistence-sqlite/test/support/database-built-once.ts 的 databaseBuiltOnce。`,
  );
}

const state = { runningTests: 0, applied: 0, appliedToSharedTemplate: 0 };

function countMigrationsOnceSqliteIsLoaded() {
  const sqlite = require.cache[require.resolve("better-sqlite3")]?.exports;
  if (!sqlite) return;
  const { prototype } = sqlite;
  const alreadyWatched = watchedState in prototype;
  prototype[watchedState] = state;
  if (alreadyWatched) return;
  const { prepare } = prototype;
  prototype.prepare = function prepareCountingMigrations(sql, ...rest) {
    const current = prototype[watchedState];
    if (current.runningTests > 0 && typeof sql === "string" && sql.startsWith(ledgerInsert)) {
      if (this.name.includes(sharedTemplateDirectory)) current.appliedToSharedTemplate += 1;
      else current.applied += 1;
    }
    return prepare.call(this, sql, ...rest);
  };
}

beforeAll(countMigrationsOnceSqliteIsLoaded);
beforeEach(() => {
  countMigrationsOnceSqliteIsLoaded();
  state.runningTests += 1;
});
afterEach(() => {
  state.runningTests -= 1;
});
afterAll(() => {
  const history = migrationHistoryLength();
  const failure = migrationBudgetFailure({
    file: expect.getState().testPath,
    applied: state.applied + Math.max(0, state.appliedToSharedTemplate - history),
    history,
  });
  if (failure) throw failure;
});
