import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const OWNER = "owner-setup-code-attempts";
const AGENT = "agent-setup-code-attempts";
const NOW = "2026-12-14T00:00:00.000Z";
const LOCKED_UNTIL = "2026-12-14T00:15:00.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function store() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-setup-code-attempts-"));
  directories.push(directory);
  const databasePath = path.join(directory, "product.sqlite");
  const database = openQualifiedDatabase(databasePath);
  applyMigrations(database, await loadBundledMigrations());
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  database.close();
  const open = () =>
    SqliteProductStateRepository.open({
      stateRoot: directory,
      databasePath,
      minimumFreeBytes: 0,
      now: () => NOW,
    });
  return { open, databasePath };
}

describe("[ADR 0334] wrong setup codes kept in the product database", () => {
  it("locks on the limit across reopening, clears on a right code and goes with the agent", async () => {
    const { open, databasePath } = await store();
    const scope = { ownerId: createOwnerId(OWNER), agentId: createAgentId(AGENT) };
    const wrong = { ...scope, wrongAttemptLimit: 3, lockedUntil: LOCKED_UNTIL };
    let repository = await open();
    try {
      expect(await repository.pairedDevices().readSetupCodeLock(scope)).toBeUndefined();
      expect(await repository.pairedDevices().recordWrongSetupCode(wrong)).toEqual({});
      expect(await repository.pairedDevices().recordWrongSetupCode(wrong)).toEqual({});
      await repository.close();
      repository = await open();
      expect(await repository.pairedDevices().recordWrongSetupCode(wrong)).toEqual({
        lockedUntil: LOCKED_UNTIL,
      });
      expect(await repository.pairedDevices().readSetupCodeLock(scope)).toBe(LOCKED_UNTIL);
      await expect(
        repository.pairedDevices().recordWrongSetupCode({ ...wrong, lockedUntil: "soon" }),
      ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
      await repository.pairedDevices().clearWrongSetupCodes(scope);
      expect(await repository.pairedDevices().readSetupCodeLock(scope)).toBeUndefined();
      expect(await repository.pairedDevices().recordWrongSetupCode(wrong)).toEqual({});
    } finally {
      await repository.close();
    }
    const database = openQualifiedDatabase(databasePath);
    try {
      database.prepare("DELETE FROM agents WHERE id = ?").run(AGENT);
      expect(
        database.prepare("SELECT count(*) AS rows FROM sign_in_setup_code_attempts").get(),
      ).toEqual({ rows: 0 });
    } finally {
      database.close();
    }
    expect(
      schemaCatalog.find(({ table }) => table === "sign_in_setup_code_attempts"),
    ).toMatchObject({ productPort: "PairedDeviceStorePort", encryption: "metadata_only" });
  });
});
