import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import {
  applyMigrations,
  compactProductDatabase,
  inspectSqliteDatabaseReadOnly,
  loadBundledMigrations,
  openQualifiedDatabase,
} from "@himawari-agent/persistence-sqlite";
import { afterEach, expect, it } from "vitest";
import { runAdminCli } from "../src/index.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function deployment() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "himawari-compact-cli-")));
  roots.push(root);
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
  const configuration = path.join(root, "configuration.json");
  await writeFile(
    configuration,
    JSON.stringify({
      ...config,
      stateRoot,
      runtimeDirectory: path.join(stateRoot, "runtime"),
      cacheDirectory: path.join(stateRoot, "cache"),
      memory: { ...config.memory, storagePath: path.join(stateRoot, "data", "memory") },
    }),
    { mode: 0o600 },
  );
  const databasePath = path.join(stateRoot, "data", "product.sqlite");
  const database = openQualifiedDatabase(databasePath);
  applyMigrations(database, await loadBundledMigrations());
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, ?)").run("kept-owner", 3);
  database.close();
  return { configuration, databasePath };
}

function leaveFreePages(databasePath: string) {
  const database = openQualifiedDatabase(databasePath);
  const insert = database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)");
  database.transaction(() => {
    for (let index = 0; index < 1500; index += 1)
      insert.run(`expired-${index}-${"x".repeat(3000)}`);
  })();
  database.prepare("DELETE FROM owners WHERE id LIKE 'expired-%'").run();
  database.pragma("wal_checkpoint(TRUNCATE)");
  database.close();
}

async function compact(configuration: string, confirmation?: string) {
  let output = "";
  let error = "";
  const sink = (append: (text: string) => void) =>
    new Writable({
      write(chunk, _encoding, done) {
        append(String(chunk));
        done();
      },
    });
  const code = await runAdminCli(
    [
      "db",
      "compact",
      "--config",
      configuration,
      ...(confirmation ? ["--confirm", confirmation] : []),
    ],
    sink((text) => {
      output += text;
    }),
    sink((text) => {
      error += text;
    }),
  );
  return {
    code,
    error,
    result: code === 0 ? JSON.parse(output.trim().split("\n").at(-1) ?? "") : null,
  };
}

function owners(databasePath: string) {
  const database = openQualifiedDatabase(databasePath);
  try {
    return database.prepare("SELECT id, revision FROM owners ORDER BY id").all();
  } finally {
    database.close();
  }
}

it("[ADR-0329] rewrites the stopped product database once, switches on incremental reclaim and keeps every row", async () => {
  const { configuration, databasePath } = await deployment();
  leaveFreePages(databasePath);
  const sizeBefore = (await stat(databasePath)).size;
  const rowsBefore = owners(databasePath);
  const schema = inspectSqliteDatabaseReadOnly(databasePath).schemaSequence;

  const refused = await compact(configuration);
  expect(refused.code).not.toBe(0);
  expect(refused.error).toContain("CONFIRMATION_REQUIRED");

  const first = await compact(configuration, "COMPACT_DATABASE");
  expect(first.code, first.error).toBe(0);
  expect(first.result).toMatchObject({
    command: "db.compact",
    compacted: true,
    reason: "switch-to-incremental",
    renumberedTables: [],
    before: { autoVacuum: "none" },
    after: { autoVacuum: "incremental", freePages: 0 },
  });
  expect(first.result.before.freePages).toBeGreaterThan(first.result.before.pageCount / 2);
  expect((await stat(databasePath)).size).toBeLessThan(sizeBefore / 2);
  expect(owners(databasePath)).toEqual(rowsBefore);
  expect(inspectSqliteDatabaseReadOnly(databasePath).schemaSequence).toBe(schema);

  const again = await compact(configuration, "COMPACT_DATABASE");
  expect(again.result).toMatchObject({ compacted: false, reason: "not-needed" });

  leaveFreePages(databasePath);
  const regrown = await compact(configuration, "COMPACT_DATABASE");
  expect(regrown.result).toMatchObject({
    compacted: true,
    reason: "free-pages",
    after: { autoVacuum: "incremental", freePages: 0 },
  });
});

it("[ADR-0329] leaves the database as it is when the disk cannot hold the rewrite", async () => {
  const { databasePath } = await deployment();
  leaveFreePages(databasePath);
  const sizeBefore = (await stat(databasePath)).size;
  const result = compactProductDatabase(databasePath, { freeBytes: () => 0 });
  expect(result).toMatchObject({ compacted: false, reason: "disk-space", availableBytes: 0 });
  expect(result.requiredFreeBytes).toBeGreaterThan(result.before.liveBytes * 2);
  expect(result.after).toEqual(result.before);
  expect((await stat(databasePath)).size).toBe(sizeBefore);
});

it("[ADR-0329] refuses to rewrite when a table without any index would get new rowids", async () => {
  const { databasePath } = await deployment();
  const database = openQualifiedDatabase(databasePath);
  database.exec("CREATE TABLE scratch_without_index (note TEXT) STRICT");
  database.prepare("INSERT INTO scratch_without_index (note) VALUES ('a'), ('b'), ('c')").run();
  database.prepare("DELETE FROM scratch_without_index WHERE note = 'a'").run();
  database.close();
  leaveFreePages(databasePath);
  const result = compactProductDatabase(databasePath);
  expect(result).toMatchObject({
    compacted: false,
    reason: "rowids-would-change",
    renumberedTables: ["scratch_without_index"],
  });
  expect(result.after.autoVacuum).toBe("none");
});
