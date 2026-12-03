import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = "packages/persistence-sqlite/src/migrations";

const DEVICE_IDENTITY_COLUMNS = new Set([
  "endpoint",
  "device_label",
  "client_id",
  "subscription_id",
]);
const SETTING_COLUMN = /^(notify_.+|.+_enabled|enabled|locale|theme|accent|kinds|preferences?)$/;

export const ALLOWED_DEVICE_SETTING_COLUMNS = Object.freeze({
  "web_push_subscriptions.locale":
    "语言只作这台设备推送订阅创建时的备用值；发送时以账号的语言偏好为准",
  "web_push_subscriptions.notify_reminder":
    "迁移 0071 之后不再读取，开关以 web_push_account_kinds 为准；这一列等后续迁移删除",
  "web_push_subscriptions.notify_approval":
    "迁移 0071 之后不再读取，开关以 web_push_account_kinds 为准；这一列等后续迁移删除",
  "web_push_subscriptions.notify_run":
    "迁移 0071 之后不再读取，开关以 web_push_account_kinds 为准；这一列等后续迁移删除",
});

function tableColumns(migrationsDirectory) {
  const tables = new Map();
  const add = (table, column) => {
    if (!tables.has(table)) tables.set(table, new Set());
    tables.get(table).add(column);
  };
  for (const name of readdirSync(migrationsDirectory).sort()) {
    if (!name.endsWith(".sql")) continue;
    const sql = readFileSync(path.join(migrationsDirectory, name), "utf8");
    for (const match of sql.matchAll(/CREATE TABLE (\w+) \(([\s\S]*?)\n\)/g)) {
      for (const line of match[2].split("\n")) {
        const column = /^\s{2}([a-z_][a-z0-9_]*)\s+(TEXT|INTEGER|REAL|BLOB)\b/.exec(line);
        if (column) add(match[1], column[1]);
      }
    }
    for (const match of sql.matchAll(/ALTER TABLE (\w+) ADD COLUMN (\w+)/g))
      add(match[1], match[2]);
  }
  return tables;
}

export function checkSettingsScope({ root = repositoryRoot } = {}) {
  const problems = [];
  for (const [table, columns] of tableColumns(path.join(root, MIGRATIONS))) {
    if (![...columns].some((column) => DEVICE_IDENTITY_COLUMNS.has(column))) continue;
    for (const column of columns) {
      if (!SETTING_COLUMN.test(column)) continue;
      if (`${table}.${column}` in ALLOWED_DEVICE_SETTING_COLUMNS) continue;
      problems.push(
        `SETTING_STORED_PER_DEVICE ${table}.${column}：这张表一行对应一台设备，设置不能存在这里。把它存进账号级的表（例如 owner_preferences 或 web_push_account_kinds），让每台设备读同一份`,
      );
    }
  }
  return { problems, passed: problems.length === 0 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkSettingsScope();
  for (const problem of result.problems) process.stderr.write(`${problem}\n`);
  process.stdout.write(
    `SETTINGS_SCOPE ${result.passed ? "passed" : "failed"} problems=${result.problems.length}\n`,
  );
  process.exitCode = result.passed ? 0 : 1;
}
