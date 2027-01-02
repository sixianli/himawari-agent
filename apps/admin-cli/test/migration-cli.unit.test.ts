import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import {
  acquireStateRootLock,
  applyMigrations,
  describeMigrationSet,
  inspectSqliteDatabaseReadOnly,
  loadBundledMigrations,
  openQualifiedDatabase,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { expect, it } from "vitest";
import { runAdminCli } from "../src/index.js";

async function deployment(root: string) {
  const config = JSON.parse(
    await readFile(
      new URL(
        "../../../test/integration/fixtures/file-summary/configuration.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const stateRoot = path.join(root, "state");
  await mkdir(path.join(stateRoot, "data"), { recursive: true, mode: 0o700 });
  const input = path.join(root, "configuration.json");
  await writeFile(
    input,
    JSON.stringify({
      ...config,
      stateRoot,
      runtimeDirectory: path.join(stateRoot, "runtime"),
      cacheDirectory: path.join(stateRoot, "cache"),
      memory: { ...config.memory, storagePath: path.join(stateRoot, "data", "memory") },
    }),
    { mode: 0o600 },
  );
  return { config, stateRoot, input, databasePath: path.join(stateRoot, "data", "product.sqlite") };
}

async function cli(...args: readonly string[]) {
  const printed = { output: "", error: "" };
  const sink = (stream: keyof typeof printed) =>
    new Writable({
      write(chunk, _encoding, done) {
        printed[stream] += String(chunk);
        done();
      },
    });
  const code = await runAdminCli([...args], sink("output"), sink("error"));
  return {
    code,
    result: JSON.parse(printed.output.trim().split("\n").at(-1) || "null"),
    error: JSON.parse(printed.error.trim().split("\n").at(-1) || "null")?.error?.code ?? null,
  };
}

it("[ADR 0351] opens the database the way the service does and reports what it found", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "himawari-open-check-cli-")));
  try {
    const { config, stateRoot, input, databasePath } = await deployment(root);
    const migrations = await loadBundledMigrations();
    const db = openQualifiedDatabase(databasePath);
    applyMigrations(db, migrations.slice(0, -1));
    db.close();
    const check = () => cli("db", "open-check", "--config", input);
    expect(await check()).toMatchObject({ code: 1, error: "SQLITE_MIGRATION_SNAPSHOT_REQUIRED" });

    const migrated = await cli("db", "migrate", "--config", input, "--confirm", "APPLY_MIGRATIONS");
    expect(migrated.result).toMatchObject({
      applied: [{ id: migrations.at(-1)?.id, milliseconds: expect.any(Number) }],
      schemaFingerprint: describeMigrationSet(migrations).fingerprint,
    });
    expect(await check()).toMatchObject({ code: 1, error: "ADMIN_DEPLOYMENT_MISSING" });

    const seeded = openQualifiedDatabase(databasePath);
    seeded.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(config.ownerId);
    seeded
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(config.agentId, config.ownerId);
    seeded
      .prepare(
        "INSERT INTO deployments (id, owner_id, agent_id, status, authority_epoch, fencing_token, transfer_id, revision) VALUES (?, ?, ?, 'active', 1, 0, NULL, 0)",
      )
      .run(config.deploymentId, config.ownerId, config.agentId);
    seeded.close();
    expect(await check()).toMatchObject({
      code: 0,
      result: { command: "db.open-check", quickCheck: "ok", schemaSequence: migrations.length },
    });

    const lock = await acquireStateRootLock(stateRoot);
    try {
      expect(await check()).toMatchObject({ code: 1, error: "SQLITE_STATE_ROOT_LOCKED" });
    } finally {
      await lock.release();
    }
    expect(await cli("db", "open-check")).toMatchObject({
      code: 1,
      error: "ADMIN_ARGUMENT_INVALID",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("upgrades an existing database with a private verified pre-migration snapshot", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "himawari-migrate-cli-")));
  try {
    const { stateRoot, input, databasePath } = await deployment(root);
    const migrations = await loadBundledMigrations();
    const db = openQualifiedDatabase(databasePath);
    applyMigrations(db, migrations.slice(0, 29));
    db.prepare("INSERT INTO owners (id, revision) VALUES (?, ?)").run("existing-owner", 7);
    db.close();
    let output = "",
      error = "";
    const stdout = new Writable({
      write(chunk, _encoding, done) {
        output += String(chunk);
        done();
      },
    });
    const stderr = new Writable({
      write(chunk, _encoding, done) {
        error += String(chunk);
        done();
      },
    });
    expect(
      await runAdminCli(
        ["db", "migrate", "--config", input, "--confirm", "APPLY_MIGRATIONS"],
        stdout,
        stderr,
      ),
      error,
    ).toBe(0);
    expect(inspectSqliteDatabaseReadOnly(databasePath).schemaSequence).toBe(migrations.length);
    const result = JSON.parse(output.trim().split("\n").at(-1) ?? "");
    expect(result.snapshotPath).toBeTypeOf("string");
    expect(inspectSqliteDatabaseReadOnly(result.snapshotPath).schemaSequence).toBe(29);
    expect((await lstat(path.dirname(result.snapshotPath))).mode & 0o077).toBe(0);
    expect((await lstat(result.snapshotPath)).mode & 0o077).toBe(0);
    const after = openQualifiedDatabase(databasePath);
    expect(after.prepare("SELECT revision FROM owners WHERE id = ?").get("existing-owner")).toEqual(
      { revision: 7 },
    );
    after.close();
    const before = await readdir(path.join(stateRoot, "data"));
    output = "";
    expect(
      await runAdminCli(
        ["db", "migrate", "--config", input, "--confirm", "APPLY_MIGRATIONS"],
        stdout,
        stderr,
      ),
    ).toBe(0);
    expect(JSON.parse(output.trim().split("\n").at(-1) ?? "").snapshotPath).toBeNull();
    expect(await readdir(path.join(stateRoot, "data"))).toEqual(before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("[ADR-0448] marks a machine Himawari moved away from, and nothing there writes its database again", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "himawari-moved-away-cli-")));
  try {
    const { input, stateRoot, databasePath } = await deployment(root);
    (await openMigratedDatabase(databasePath)).close();
    const leave = ["state", "moved-away", "--config", input];

    expect(await cli(...leave)).toMatchObject({ code: 1, error: "ADMIN_CONFIRMATION_REQUIRED" });
    expect((await cli("db", "open-check", "--config", input)).error).toBe(
      "ADMIN_DEPLOYMENT_MISSING",
    );

    const running = await acquireStateRootLock(stateRoot);
    expect(await cli(...leave, "--confirm", "MOVED_AWAY")).toMatchObject({
      code: 1,
      error: "ADMIN_TARGET_NOT_STOPPED",
    });
    await running.release();

    expect(await cli(...leave, "--confirm", "MOVED_AWAY")).toMatchObject({
      code: 0,
      result: { command: "state.moved-away" },
    });
    expect((await cli("db", "open-check", "--config", input)).error).toBe(
      "SQLITE_STATE_ROOT_MOVED_AWAY",
    );
    await expect(acquireStateRootLock(stateRoot)).rejects.toMatchObject({
      code: "SQLITE_STATE_ROOT_MOVED_AWAY",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
