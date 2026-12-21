import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, chownSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fixed } from "../s0-db/read-s0-db.mjs";
import { currentSchema, evidenceRoot, newPrefix, node, oldPrefix, persistence, readMigrationContent, sqliteDriver, staticRootConfiguration, targetSchema, verifyMigrationTransition } from "./maintenance-common.mjs";

export const runuser = "/usr/sbin/runuser";

function fail(code, detail) {
  const error = new Error(`${code}: ${detail}`);
  error.code = code;
  throw error;
}

export function movedUnder(value, from, to) {
  if (typeof value === "string") return value === from || value.startsWith(`${from}/`) ? to + value.slice(from.length) : value;
  if (Array.isArray(value)) return value.map((item) => movedUnder(item, from, to));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, movedUnder(item, from, to)]));
  return value;
}

export function copyConfiguration(original, stateRoot, copyRoot) {
  return movedUnder(staticRootConfiguration(original), stateRoot, copyRoot);
}

function run(settings, prefix, work, args) {
  const child = spawnSync(settings.runuser, ["-u", settings.account, "--", "/usr/bin/env", "-i", `HOME=${work}`, `PATH=${path.dirname(settings.node)}:/usr/bin:/bin`, "LANG=C.UTF-8", `${prefix}/bin/himawari`, ...args], { encoding: "utf8", timeout: 600_000 });
  const line = `${child.stdout}`.trim().split("\n").filter(Boolean).at(-1) ?? "";
  return { status: child.status ?? child.signal, stderr: `${child.stderr}`.trim(), line };
}

function himawari(settings, prefix, work, args, code = "COPY_CHECK_COMMAND_FAILED") {
  const child = run(settings, prefix, work, args);
  if (child.status !== 0) fail(code, `himawari ${args.slice(0, 2).join(" ")} exit=${child.status}: ${child.stderr.slice(-800)}`);
  try {
    return JSON.parse(child.line);
  } catch {
    fail("COPY_CHECK_OUTPUT_UNREADABLE", `himawari ${args.slice(0, 2).join(" ")} printed ${child.line.slice(0, 400)}`);
  }
}

export function* releaseSources(prefix) {
  const root = path.join(prefix, "lib/himawari-agent/node_modules/@himawari-agent");
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.[cm]?js$/.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    yield { name: path.relative(root, file), text: readFileSync(file, "utf8") };
  }
}

function writeOwned(settings, file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chownSync(file, settings.uid, settings.gid);
}

function olderReleaseCanTell(settings, work, configuration) {
  const child = run(settings, settings.oldPrefix, work, ["db", "open-check", "--config", configuration]);
  if (child.status === 0) return true;
  if (child.stderr.includes('"ADMIN_ARGUMENT_INVALID"')) return false;
  fail("COPY_CHECK_OLDER_RELEASE_UNREADABLE", `the running release cannot open an unchanged copy of its own database: ${child.stderr.slice(-800)}`);
}

async function requireOlderReleaseKeepsWorking(settings, work, configuration, applied) {
  const breaks = applied.flatMap((migration) => migration.olderReleaseBreaks.map((change) => `${migration.id}: ${change}`));
  if (breaks.length > 0) fail("COPY_CHECK_OLDER_RELEASE_SHUT_OUT", `${breaks.join("; ")}; ship it in two releases, first add and stop using the old shape, then drop it`);
  const retires = applied.flatMap((migration) => migration.retires);
  if (retires.length > 0) {
    const inUse = (await settings.retiredNamesInUse())(retires, releaseSources(settings.oldPrefix));
    if (inUse.length > 0) fail("COPY_CHECK_OLDER_RELEASE_STILL_USES", `${inUse.slice(0, 5).map(({ retired, source }) => `${retired} in ${source}`).join("; ")}; deploy the commit that stops using it first, then this one`);
  }
  himawari(settings, settings.oldPrefix, work, ["db", "open-check", "--config", configuration], "COPY_CHECK_OLDER_RELEASE_SHUT_OUT");
}

export async function copyCheck(settings) {
  const schemas = { currentSchema: settings.currentSchema, targetSchema: settings.targetSchema };
  if (settings.currentSchema === settings.targetSchema) return { passed: true, ...schemas, olderRelease: "same-schema" };
  const original = JSON.parse(readFileSync(settings.configuration, "utf8"));
  const work = mkdtempSync(path.join(path.dirname(settings.stateRoot), "copy-check-"));
  try {
    const copyRoot = path.join(work, "state");
    const database = path.join(copyRoot, "data", "product.sqlite");
    mkdirSync(path.dirname(database), { recursive: true, mode: 0o700 });
    const started = Date.now();
    const Database = settings.driver();
    const source = new Database(settings.database, { readonly: true, fileMustExist: true });
    try {
      await source.backup(database, { progress: () => 0x7fffffff });
    } finally {
      source.close();
    }
    const copiedMs = Date.now() - started;
    const configurationPath = path.join(work, "config.json");
    const olderConfigurationPath = path.join(work, "older-config.json");
    writeOwned(settings, configurationPath, copyConfiguration(original, settings.stateRoot, copyRoot));
    writeOwned(settings, olderConfigurationPath, movedUnder(original, settings.stateRoot, copyRoot));
    for (const [entry, mode] of [[work, 0o700], [copyRoot, 0o700], [path.dirname(database), 0o700], [database, 0o600]]) {
      chownSync(entry, settings.uid, settings.gid);
      chmodSync(entry, mode);
    }
    const canTell = olderReleaseCanTell(settings, work, olderConfigurationPath);
    const before = settings.readContent(database);
    const migrated = himawari(settings, settings.prefix, work, ["db", "migrate", "--config", configurationPath, "--confirm", "APPLY_MIGRATIONS"]);
    if (migrated.currentSequence !== settings.targetSchema) fail("COPY_CHECK_SCHEMA_NOT_REACHED", `migrate ended at ${migrated.currentSequence}, the new release needs ${settings.targetSchema}`);
    settings.verifyTransition(before, settings.readContent(database));
    const migrationMs = Math.round(migrated.applied.reduce((sum, migration) => sum + migration.milliseconds, 0));
    if (canTell) {
      await requireOlderReleaseKeepsWorking(settings, work, olderConfigurationPath, migrated.applied);
      if (migrationMs >= settings.takeoverBudgetMs) fail("COPY_CHECK_MIGRATION_TOO_SLOW", `the migrations took ${migrationMs} ms on the copy and the new release has ${settings.takeoverBudgetMs} ms to take over; move the slow part out of the migration`);
    }
    const status = himawari(settings, settings.prefix, work, ["db", "open-check", "--config", configurationPath]);
    if (status.quickCheck !== "ok" || status.schemaSequence !== settings.targetSchema) fail("COPY_CHECK_DATABASE_UNHEALTHY", JSON.stringify({ quickCheck: status.quickCheck, schemaSequence: status.schemaSequence }));
    return {
      passed: true,
      ...schemas,
      olderRelease: canTell ? "keeps-working" : "cannot-tell",
      rehearsal: { migrationIds: migrated.applied.map(({ id }) => id), schemaFingerprint: migrated.schemaFingerprint },
      migrationMs,
      copiedMs,
      totalMs: Date.now() - started,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export const productionSettings = Object.freeze({
  configuration: fixed.configuration, stateRoot: fixed.stateRoot, database: fixed.database, uid: fixed.uid, gid: fixed.gid, account: "himawari-prod",
  prefix: newPrefix, oldPrefix, node, runuser, driver: sqliteDriver, currentSchema, targetSchema, takeoverBudgetMs: __PKT_STARTUP_READY_BUDGET_MS__,
  readContent: (database) => readMigrationContent(newPrefix, database),
  verifyTransition: verifyMigrationTransition,
  retiredNamesInUse: async () => (await persistence(newPrefix)).retiredNamesInUse,
});

export function retainReport(directory, gid, result) {
  const file = path.join(directory, "s1-copy-check.json");
  const staged = path.join(directory, `s1-copy-check.${randomUUID()}.json`);
  writeFileSync(staged, `${JSON.stringify({ schemaVersion: "himawari.__PKT_LABEL__-copy-check.v1", ...result }, null, 2)}\n`, { flag: "wx", mode: 0o640 });
  chownSync(staged, process.getuid(), gid);
  renameSync(staged, file);
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  copyCheck(productionSettings).then(
    (result) => {
      retainReport(evidenceRoot, fixed.gid, result);
      console.log(`COPY_CHECK_PASSED ${JSON.stringify(result)}`);
    },
    (error) => {
      console.error(`COPY_CHECK_FAILED ${error.code ?? "COPY_CHECK_UNEXPECTED"} ${error.message} ${JSON.stringify(error.maintenanceDetail ?? {})}`.slice(0, 2000));
      process.exitCode = 1;
    },
  );
}
