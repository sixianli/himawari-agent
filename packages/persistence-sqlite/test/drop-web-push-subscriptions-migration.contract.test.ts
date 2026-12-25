import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
  schemaCatalog,
} from "../src/index.ts";

const directories: string[] = [];
const OWNER = "owner-web-push-drop";
const AGENT = "agent-web-push-drop";
const AT = "2026-11-20T00:00:00.000Z";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("drop web push subscriptions migration", () => {
  it("drops the browser subscriptions table and its index, and keeps the tables iPhone push still uses", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-web-push-drop-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const sequence = migrations.findIndex(({ name }) => name === "drop_web_push_subscriptions");
    expect(sequence).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, sequence));
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT, OWNER);
    database
      .prepare(
        `INSERT INTO web_push_subscriptions (id, owner_id, agent_id, endpoint, p256dh, auth, locale,
           device_label, notify_reminder, notify_approval, notify_run, state, failure_code,
           created_at, updated_at, last_delivered_at)
         VALUES ('mac', ?, ?, 'https://push.example/mac', 'k', 'a', 'zh-CN', 'd', 1, 1, 1, 'active', NULL, ?, ?, NULL)`,
      )
      .run(OWNER, AGENT, AT, AT);
    const objects = () =>
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE name LIKE 'web_push%' OR name LIKE 'apns%' ORDER BY name",
        )
        .all()
        .map((row) => (row as { name: string }).name);
    const before = objects();
    expect(before).toContain("web_push_subscriptions");
    expect(before).toContain("web_push_subscriptions_endpoint_index");

    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "pre-migration.sqlite"),
    );
    applyMigrations(database, migrations, { snapshot });

    const after = objects();
    expect(after).not.toContain("web_push_subscriptions");
    expect(after).not.toContain("web_push_subscriptions_endpoint_index");
    expect(after).toEqual(before.filter((name) => !name.startsWith("web_push_subscriptions")));
    expect(after).toEqual(
      expect.arrayContaining([
        "web_push_outbox",
        "web_push_attempts",
        "web_push_account_kinds",
        "apns_registrations",
      ]),
    );
    expect(schemaCatalog.map(({ table }) => table)).not.toContain("web_push_subscriptions");
    database.close();
  }, 30_000);
});
