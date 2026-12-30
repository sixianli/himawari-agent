import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, beforeEach, expect } from "vitest";

export const migrationHistoriesPerTestFile = 3;
export const limitMillisecondsPerMigration = 50;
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
  const allowed = history * migrationHistoriesPerTestFile;
  if (applied <= allowed) return undefined;
  return new Error(
    `TEST_MIGRATION_BUDGET_EXCEEDED ${file} 的用例一共执行了 ${applied} 条数据库迁移，上限是 ${allowed} 条（全部 ${history} 条迁移跑 ${migrationHistoriesPerTestFile} 遍）。每条用例都从空库迁移，机器一慢就会超过 5 秒时限。改成迁移一次、每条用例复制一份：要最新的库用 @himawari-agent/persistence-sqlite/test-support 的 copyMigratedDatabase，要停在中途版本或带种子数据的库用 packages/persistence-sqlite/test/support/database-built-once.ts 的 databaseBuiltOnce。`,
  );
}

export function caseLimitFailure({ name, applied, limit }) {
  const wanted = applied * limitMillisecondsPerMigration;
  if (limit <= 0 || wanted <= limit) return undefined;
  return new Error(
    `TEST_MIGRATION_CASE_LIMIT “${name}”执行了 ${applied} 条数据库迁移，时限却只有 ${limit} 毫秒，至少要 ${wanted} 毫秒（每条迁移留 ${limitMillisecondsPerMigration} 毫秒，CI 机器空闲时约 12 毫秒）。迁移只会越来越多，机器一慢就会超时假红。这条用例只要一个最新的库，就用 @himawari-agent/persistence-sqlite/test-support 的 copyMigratedDatabase 复制一份；测的就是迁移本身，就给 it 的最后一个参数写 30_000，和集成测试一样。`,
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
const appliedBefore = new Map();
const appliedAnywhere = () => state.applied + state.appliedToSharedTemplate;
beforeEach(({ task }) => {
  countMigrationsOnceSqliteIsLoaded();
  state.runningTests += 1;
  appliedBefore.set(task.id, appliedAnywhere());
});
afterEach(({ task }) => {
  state.runningTests -= 1;
  const applied = appliedAnywhere() - appliedBefore.get(task.id);
  const failure = caseLimitFailure({ name: task.name, applied, limit: task.timeout });
  if (failure) throw failure;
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
