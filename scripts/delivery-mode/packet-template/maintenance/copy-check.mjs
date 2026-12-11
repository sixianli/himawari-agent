import { spawnSync } from "node:child_process";
import { chmodSync, chownSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fixed } from "../s0-db/read-s0-db.mjs";
import { newPrefix, node, sqliteDriver, staticRootConfiguration, targetSchema } from "./maintenance-common.mjs";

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

function himawari(settings, work, args) {
  const child = spawnSync(settings.runuser, ["-u", settings.account, "--", "/usr/bin/env", "-i", `HOME=${work}`, `PATH=${path.dirname(settings.node)}:/usr/bin:/bin`, "LANG=C.UTF-8", `${settings.prefix}/bin/himawari`, ...args], { encoding: "utf8", timeout: 600_000 });
  if (child.status !== 0) fail("COPY_CHECK_COMMAND_FAILED", `himawari ${args.slice(0, 2).join(" ")} exit=${child.status ?? child.signal}: ${`${child.stderr}`.trim().slice(-800)}`);
  const line = `${child.stdout}`.trim().split("\n").filter(Boolean).at(-1) ?? "";
  try {
    return JSON.parse(line);
  } catch {
    fail("COPY_CHECK_OUTPUT_UNREADABLE", `himawari ${args.slice(0, 2).join(" ")} printed ${line.slice(0, 400)}`);
  }
}

export async function copyCheck(settings) {
  const original = JSON.parse(readFileSync(settings.configuration, "utf8"));
  const work = mkdtempSync(path.join(path.dirname(settings.stateRoot), "copy-check-"));
  try {
    const copyRoot = path.join(work, "state");
    mkdirSync(path.join(copyRoot, "data"), { recursive: true, mode: 0o700 });
    const started = Date.now();
    const Database = settings.driver();
    const source = new Database(settings.database, { readonly: true, fileMustExist: true });
    try {
      await source.backup(path.join(copyRoot, "data", "product.sqlite"), { progress: () => 0x7fffffff });
    } finally {
      source.close();
    }
    const copiedMs = Date.now() - started;
    const configurationPath = path.join(work, "config.json");
    writeFileSync(configurationPath, `${JSON.stringify(copyConfiguration(original, settings.stateRoot, copyRoot), null, 2)}\n`, { mode: 0o600 });
    for (const [entry, mode] of [[work, 0o700], [copyRoot, 0o700], [path.join(copyRoot, "data"), 0o700], [path.join(copyRoot, "data", "product.sqlite"), 0o600], [configurationPath, 0o600]]) {
      chownSync(entry, settings.uid, settings.gid);
      chmodSync(entry, mode);
    }
    const migrated = himawari(settings, work, ["db", "migrate", "--config", configurationPath, "--confirm", "APPLY_MIGRATIONS"]);
    if (migrated.currentSequence !== settings.targetSchema) fail("COPY_CHECK_SCHEMA_NOT_REACHED", `migrate ended at ${migrated.currentSequence}, the new release needs ${settings.targetSchema}`);
    const status = himawari(settings, work, ["db", "status", "--config", configurationPath]);
    if (status.quickCheck !== "ok" || status.schemaSequence !== settings.targetSchema) fail("COPY_CHECK_DATABASE_UNHEALTHY", JSON.stringify({ quickCheck: status.quickCheck, schemaSequence: status.schemaSequence }));
    return { passed: true, copiedMs, totalMs: Date.now() - started, appliedSequences: migrated.appliedSequences, schemaSequence: status.schemaSequence };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export const productionSettings = Object.freeze({ configuration: fixed.configuration, stateRoot: fixed.stateRoot, database: fixed.database, uid: fixed.uid, gid: fixed.gid, account: "himawari-prod", prefix: newPrefix, node, runuser, driver: sqliteDriver, targetSchema });

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  copyCheck(productionSettings).then(
    (result) => console.log(`COPY_CHECK_PASSED ${JSON.stringify(result)}`),
    (error) => {
      console.error(`COPY_CHECK_FAILED ${error.code ?? "COPY_CHECK_UNEXPECTED"} ${error.message}`.slice(0, 2000));
      process.exitCode = 1;
    },
  );
}
