import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  chownSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const comparedTables = [
  "runs",
  "threads",
  "thread_gateway_events",
  "run_coordination_checkpoints",
  "model_budget_accounts",
  "model_budget_allocations",
  "model_invocation_identities",
  "run_payload_artifacts",
];

class CopyCheckFailure extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

function fail(code, detail) {
  throw new CopyCheckFailure(code, detail);
}

const installed = (prefix, name) => path.join(prefix, "lib/himawari-agent", name);

function movedUnder(value, from, to) {
  if (typeof value === "string")
    return value === from || value.startsWith(`${from}/`) ? to + value.slice(from.length) : value;
  if (Array.isArray(value)) return value.map((item) => movedUnder(item, from, to));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, movedUnder(item, from, to)]),
    );
  return value;
}

function himawari(settings, prefix, work, args, code = "COPY_CHECK_COMMAND_FAILED") {
  const environment = [
    `HOME=${work}`,
    `PATH=${path.dirname(settings.node)}:/usr/bin:/bin`,
    "LANG=C.UTF-8",
  ];
  const child = spawnSync(
    settings.runuser,
    [
      "-u",
      settings.account,
      "--",
      "/usr/bin/env",
      "-i",
      ...environment,
      `${prefix}/bin/himawari`,
      ...args,
    ],
    { encoding: "utf8", timeout: 600_000 },
  );
  const command = `himawari ${args.slice(0, 2).join(" ")}`;
  if (child.status !== 0)
    fail(
      code,
      `${command} exit=${child.status ?? child.signal}: ${`${child.stderr}`.trim().slice(-800)}`,
    );
  const line = `${child.stdout}`.trim().split("\n").at(-1) ?? "";
  try {
    return JSON.parse(line);
  } catch {
    return fail("COPY_CHECK_OUTPUT_UNREADABLE", `${command} printed ${line.slice(0, 400)}`);
  }
}

function* releaseSources(prefix) {
  const root = installed(prefix, "node_modules/@himawari-agent");
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.[cm]?js$/.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    yield { name: path.relative(root, file), text: readFileSync(file, "utf8") };
  }
}

function columnDigests(database, table) {
  const statement = database.prepare(`SELECT rowid AS "rowid", * FROM "${table}" ORDER BY rowid`);
  const names = statement.columns().map(({ name }) => name);
  const hashes = names.map(() => createHash("sha256"));
  for (const row of statement.raw().iterate())
    row.forEach((value, index) => {
      const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
      hashes[index]
        .update(`${value === null ? "null" : typeof value}:${bytes.length}:`)
        .update(bytes);
    });
  return Object.fromEntries(names.map((name, index) => [name, hashes[index].digest("hex")]));
}

function schemaSequence(database, key = "current_sequence") {
  return Number(database.prepare("SELECT value FROM schema_metadata WHERE key=?").pluck().get(key));
}

function readContent(Database, file) {
  const database = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return {
      minimumWriter: schemaSequence(database, "minimum_writer_sequence"),
      ledger: database
        .prepare(
          "SELECT sequence,name,phase,digest,applied_at FROM schema_migration_ledger ORDER BY sequence",
        )
        .all()
        .map((row) => JSON.stringify(row)),
      grants: JSON.stringify(
        database
          .prepare(
            "SELECT key,revision,value_json FROM product_state_records WHERE key LIKE 'host-workspace:directory-grant:%' ORDER BY key",
          )
          .all(),
      ),
      integrity: database.pragma("integrity_check", { simple: true }),
      brokenReferences: database.pragma("foreign_key_check").length,
      tables: Object.fromEntries(
        comparedTables.map((table) => [table, columnDigests(database, table)]),
      ),
    };
  } finally {
    database.close();
  }
}

function whatChanged(before, after, { currentSchema, targetSchema }) {
  const changed = [];
  if (after.minimumWriter < before.minimumWriter || after.minimumWriter > targetSchema)
    changed.push(`minimum writer ${before.minimumWriter} -> ${after.minimumWriter}`);
  if (after.ledger.length !== before.ledger.length + targetSchema - currentSchema)
    changed.push(`ledger rows ${before.ledger.length} -> ${after.ledger.length}`);
  before.ledger.forEach((row, index) => {
    if (after.ledger[index] !== row) changed.push(`ledger row ${index + 1}`);
  });
  if (after.grants !== before.grants) changed.push("workspace grants");
  if (after.integrity !== "ok") changed.push(`integrity ${String(after.integrity).slice(0, 200)}`);
  if (after.brokenReferences !== before.brokenReferences)
    changed.push(`broken references ${before.brokenReferences} -> ${after.brokenReferences}`);
  for (const [table, columns] of Object.entries(before.tables))
    for (const [column, digest] of Object.entries(columns))
      if (Object.hasOwn(after.tables[table], column) && after.tables[table][column] !== digest)
        changed.push(`${table}.${column}`);
  return changed;
}

function requireOlderReleaseKeepsWorking(settings, persistence, applied) {
  const breaks = applied.flatMap((migration) =>
    migration.olderReleaseBreaks.map((change) => `${migration.id}: ${change}`),
  );
  if (breaks.length > 0)
    fail(
      "COPY_CHECK_OLDER_RELEASE_SHUT_OUT",
      `${breaks.join("; ")}; ship it in two releases, first add and stop using the old shape, then drop it`,
    );
  const retires = applied.flatMap((migration) => migration.retires);
  const inUse =
    retires.length > 0
      ? persistence.retiredNamesInUse(retires, releaseSources(settings.oldPrefix))
      : [];
  if (inUse.length > 0)
    fail(
      "COPY_CHECK_OLDER_RELEASE_STILL_USES",
      `${inUse
        .slice(0, 5)
        .map(({ retired, source }) => `${retired} in ${source}`)
        .join("; ")}; deploy the commit that stops using it first, then this one`,
    );
}

async function copyCheck(settings) {
  const persistence = await import(
    pathToFileURL(
      installed(settings.prefix, "node_modules/@himawari-agent/persistence-sqlite/dist/index.js"),
    )
  );
  const Database = createRequire(installed(settings.prefix, "package.json"))("better-sqlite3");
  const started = Date.now();
  const source = new Database(path.join(settings.stateRoot, "data/product.sqlite"), {
    readonly: true,
    fileMustExist: true,
  });
  const schemas = {
    currentSchema: schemaSequence(source),
    targetSchema: persistence.LATEST_MIGRATION_SEQUENCE,
  };
  if (schemas.currentSchema === schemas.targetSchema) {
    source.close();
    return schemas;
  }
  const work = mkdtempSync(path.join(path.dirname(settings.stateRoot), "copy-check-"));
  try {
    const copyRoot = path.join(work, "state");
    const database = path.join(copyRoot, "data/product.sqlite");
    mkdirSync(path.dirname(database), { recursive: true });
    await source.backup(database, { progress: () => 0x7fffffff });
    const copiedMs = Date.now() - started;
    const files = { older: path.join(work, "older.json"), newer: path.join(work, "newer.json") };
    for (const [file, original] of [
      [files.older, settings.oldConfiguration],
      [files.newer, settings.configuration],
    ])
      writeFileSync(
        file,
        JSON.stringify(
          movedUnder(JSON.parse(readFileSync(original, "utf8")), settings.stateRoot, copyRoot),
        ),
      );
    for (const [entry, mode] of [
      [work, 0o700],
      [copyRoot, 0o700],
      [path.dirname(database), 0o700],
      [database, 0o600],
      [files.older, 0o600],
      [files.newer, 0o600],
    ]) {
      chownSync(entry, settings.uid, settings.gid);
      chmodSync(entry, mode);
    }
    himawari(
      settings,
      settings.oldPrefix,
      work,
      ["db", "open-check", "--config", files.older],
      "COPY_CHECK_OLDER_RELEASE_UNREADABLE",
    );
    const before = readContent(Database, database);
    const migrated = himawari(settings, settings.prefix, work, [
      "db",
      "migrate",
      "--config",
      files.newer,
      "--confirm",
      "APPLY_MIGRATIONS",
    ]);
    if (migrated.currentSequence !== schemas.targetSchema)
      fail(
        "COPY_CHECK_SCHEMA_NOT_REACHED",
        `migrate ended at ${migrated.currentSequence}, the new release needs ${schemas.targetSchema}`,
      );
    const changed = whatChanged(before, readContent(Database, database), schemas);
    if (changed.length > 0) fail("COPY_CHECK_CONTENT_CHANGED", changed.slice(0, 10).join("; "));
    requireOlderReleaseKeepsWorking(settings, persistence, migrated.applied);
    himawari(
      settings,
      settings.oldPrefix,
      work,
      ["db", "open-check", "--config", files.older],
      "COPY_CHECK_OLDER_RELEASE_SHUT_OUT",
    );
    const migrationMs = Math.round(
      migrated.applied.reduce((sum, migration) => sum + migration.milliseconds, 0),
    );
    if (migrationMs >= settings.takeoverBudgetMs)
      fail(
        "COPY_CHECK_MIGRATION_TOO_SLOW",
        `the migrations took ${migrationMs} ms on the copy and the new release has ${settings.takeoverBudgetMs} ms to take over; move the slow part out of the migration`,
      );
    const status = himawari(settings, settings.prefix, work, [
      "db",
      "open-check",
      "--config",
      files.newer,
    ]);
    if (status.quickCheck !== "ok" || status.schemaSequence !== schemas.targetSchema)
      fail(
        "COPY_CHECK_DATABASE_UNHEALTHY",
        JSON.stringify({ quickCheck: status.quickCheck, schemaSequence: status.schemaSequence }),
      );
    return {
      ...schemas,
      rehearsal: {
        migrationIds: migrated.applied.map(({ id }) => id),
        schemaFingerprint: migrated.schemaFingerprint,
      },
      migrationMs,
      copiedMs,
      totalMs: Date.now() - started,
    };
  } finally {
    source.close();
    rmSync(work, { recursive: true, force: true });
  }
}

try {
  console.log(`COPY_CHECK_PASSED ${JSON.stringify(await copyCheck(JSON.parse(process.argv[2])))}`);
} catch (error) {
  console.error(
    `COPY_CHECK_FAILED ${error.code ?? "COPY_CHECK_UNEXPECTED"} ${error.message}`.slice(0, 2000),
  );
  process.exitCode = 1;
}
