import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkSettingsScope } from "../../scripts/check-settings-scope.mjs";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture({ sql }) {
  const root = mkdtempSync(join(tmpdir(), "settings-scope-"));
  roots.push(root);
  mkdirSync(join(root, "packages/persistence-sqlite/src/migrations"), { recursive: true });
  writeFileSync(join(root, "packages/persistence-sqlite/src/migrations/0001_x.sql"), sql);
  return root;
}

describe("settings scope check", () => {
  it("fails when a setting is added to a table that has one row per device", () => {
    const root = fixture({
      sql: `CREATE TABLE web_push_subscriptions (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  quiet_hours_enabled INTEGER NOT NULL
) STRICT;
ALTER TABLE web_push_subscriptions ADD COLUMN notify_digest INTEGER;
`,
    });
    const { problems } = checkSettingsScope({ root });
    expect(problems.map((problem) => problem.split("：")[0])).toEqual([
      "SETTING_STORED_PER_DEVICE web_push_subscriptions.quiet_hours_enabled",
      "SETTING_STORED_PER_DEVICE web_push_subscriptions.notify_digest",
    ]);
  });

  it("REVERSE: a per-device table that a later migration drops is not checked", () => {
    const root = fixture({
      sql: `CREATE TABLE web_push_subscriptions (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  notify_run INTEGER NOT NULL
) STRICT;
DROP TABLE web_push_subscriptions;
`,
    });
    expect(checkSettingsScope({ root }).problems).toEqual([]);
  });

  it("passes for an account-wide settings table", () => {
    const root = fixture({
      sql: `CREATE TABLE web_push_account_kinds (
  owner_id TEXT NOT NULL,
  notify_run INTEGER NOT NULL
) STRICT;
`,
    });
    expect(checkSettingsScope({ root }).passed).toBe(true);
  });

  it("passes on the real repository", () => {
    expect(checkSettingsScope().problems).toEqual([]);
  });
});
