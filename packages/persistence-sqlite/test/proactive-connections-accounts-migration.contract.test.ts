import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
} from "../src/index.ts";

const directories: string[] = [];
const T0 = "2026-11-01T00:00:00.000Z";
const T1 = "2026-11-02T00:00:00.000Z";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function beforeAccounts() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-connection-accounts-"));
  directories.push(directory);
  const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  const migrations = await loadBundledMigrations();
  const index = migrations.findIndex(({ name }) => name === "proactive_connections_accounts");
  expect(index).toBeGreaterThan(0);
  applyMigrations(database, migrations.slice(0, index));
  for (const owner of ["owner-a", "owner-b"]) {
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(owner);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(`agent-${owner}`, owner);
    database
      .prepare(
        `INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
          content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type)
         VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', 'sha256:x', 'fixture', 'fixture-key', 'active', ?, 'text/plain')`,
      )
      .run(`payload-${owner}`, owner, `agent-${owner}`, T0);
    database
      .prepare(
        `INSERT INTO proactive_connections (owner_id, agent_id, source, account_ref, token_ref,
          cursor, status, connected_at, updated_at)
         VALUES (?, ?, 'gmail', ?, ?, 'history-7', 'needs_reconnect', ?, ?)`,
      )
      .run(owner, `agent-${owner}`, `payload-${owner}`, `payload-${owner}`, T0, T1);
  }
  const snapshot = await createVerifiedMigrationSnapshot(
    database,
    path.join(directory, "snapshot.sqlite"),
  );
  return { database, migrations, snapshot };
}

describe("[ACCT-MIGRATION] proactive_connections gets one row per mailbox", () => {
  it("keeps every old connection as the default mailbox with its cursor, status and times", async () => {
    const { database, migrations, snapshot } = await beforeAccounts();
    applyMigrations(database, migrations, { snapshot });
    const rows = database
      .prepare(
        `SELECT owner_id AS owner, source, account_key AS accountKey, account_ref AS accountRef,
           token_ref AS tokenRef, cursor, status, is_default AS isDefault,
           connected_at AS connectedAt, updated_at AS updatedAt
         FROM proactive_connections ORDER BY owner_id`,
      )
      .all();
    expect(rows).toEqual([
      {
        owner: "owner-a",
        source: "gmail",
        accountKey: "primary",
        accountRef: "payload-owner-a",
        tokenRef: "payload-owner-a",
        cursor: "history-7",
        status: "needs_reconnect",
        isDefault: 1,
        connectedAt: T0,
        updatedAt: T1,
      },
      {
        owner: "owner-b",
        source: "gmail",
        accountKey: "primary",
        accountRef: "payload-owner-b",
        tokenRef: "payload-owner-b",
        cursor: "history-7",
        status: "needs_reconnect",
        isDefault: 1,
        connectedAt: T0,
        updatedAt: T1,
      },
    ]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  }, 30_000);

  it("[reverse] allows a second mailbox but never a second default one or a repeated key", async () => {
    const { database, migrations, snapshot } = await beforeAccounts();
    applyMigrations(database, migrations, { snapshot });
    const add = (key: string, isDefault: number) =>
      database
        .prepare(
          `INSERT INTO proactive_connections (owner_id, agent_id, source, account_key, account_ref,
            token_ref, cursor, status, is_default, connected_at, updated_at)
           VALUES ('owner-a', 'agent-owner-a', 'gmail', ?, 'payload-owner-a', 'payload-owner-a',
            NULL, 'connected', ?, ?, ?)`,
        )
        .run(key, isDefault, T1, T1);
    expect(() => add("work", 0)).not.toThrow();
    expect(() => add("other", 1)).toThrow();
    expect(() => add("work", 0)).toThrow();
    expect(() => add("Bad Key", 0)).toThrow();
    expect(
      database
        .prepare("SELECT COUNT(*) FROM proactive_connections WHERE owner_id = 'owner-a'")
        .pluck()
        .get(),
    ).toBe(2);
    database.close();
  }, 30_000);
});
