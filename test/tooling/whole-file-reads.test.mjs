import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALLOWLIST_PATH, check, inScope, SCOPES } from "../../scripts/check-whole-file-reads.mjs";

const RECOVERY_POINT = "packages/persistence-sqlite/src/sqlite-recovery-point.ts";
const MIGRATION_ENGINE = "packages/persistence-sqlite/src/migration-engine.ts";
const MAINTENANCE = "scripts/delivery-mode/packet-template/maintenance/maintenance-common.mjs";

function run(sources, allowlist = {}) {
  return check(Object.keys(sources), (file) => sources[file], allowlist);
}

describe("whole-file reads of files that grow", () => {
  it("[I-261211-ba0u] stops the recovery point code that read the whole database before PR 1195", () => {
    const problems = run({
      [RECOVERY_POINT]: [
        "      const plaintext = new Uint8Array(await readFile(source.absolutePath));",
        "        const encrypted = new Uint8Array(await readFile(objectPath));",
      ].join("\n"),
    });
    expect(problems).toEqual([
      `WHOLE_FILE_READ ${RECOVERY_POINT}:1 readFile(source.absolutePath)`,
      `WHOLE_FILE_READ ${RECOVERY_POINT}:2 readFile(objectPath)`,
    ]);
  });

  it("[I-261211-ba0u] stops the pre-migration snapshot digest that stopped deploy 48938125955", () => {
    const problems = run({
      [MIGRATION_ENGINE]: [
        "    snapshotDigest = sha256(readFileSync(snapshot.snapshotPath));",
        "    digest: sha256(readFileSync(absoluteSnapshotPath)),",
      ].join("\n"),
      [MAINTENANCE]:
        '  return { path: source, bytes: info.size, sha256: sha(readFileSync(source)), mode: "0600" };',
    });
    expect(problems).toEqual([
      `WHOLE_FILE_READ ${MIGRATION_ENGINE}:1 readFileSync(snapshot.snapshotPath)`,
      `WHOLE_FILE_READ ${MIGRATION_ENGINE}:2 readFileSync(absoluteSnapshotPath)`,
      `WHOLE_FILE_READ ${MAINTENANCE}:1 readFileSync(source)`,
    ]);
  });

  it("lets text reads and reads in pieces through", () => {
    expect(
      run({
        [MIGRATION_ENGINE]: [
          'const manifest = JSON.parse(readFileSync(path, "utf8"));',
          'const text = await readFile(file, { encoding: "utf8" });',
          "const read = readSync(descriptor, chunk, 0, chunk.length, null);",
        ].join("\n"),
      }),
    ).toEqual([]);
  });

  it("treats a handle read with no encoding and a Python read_bytes as whole-file reads", () => {
    expect(
      run({
        "scripts/operations/backup/example.mjs": "const bytes = await handle.readFile();",
        "scripts/delivery-mode/rollback-remote.py": "data = Path(database).read_bytes()",
      }),
    ).toEqual([
      "WHOLE_FILE_READ scripts/operations/backup/example.mjs:1 readFile()",
      "WHOLE_FILE_READ scripts/delivery-mode/rollback-remote.py:1 data = Path(database).read_bytes()",
    ]);
  });

  it("allows a listed small-file read only as many times as listed, and drops stale entries", () => {
    const allowlist = {
      [MAINTENANCE]: [{ call: "readFileSync(fixed.configuration)", reason: "服务配置，几十 KB" }],
    };
    expect(
      run({ [MAINTENANCE]: "const a = readFileSync(fixed.configuration);" }, allowlist),
    ).toEqual([]);
    expect(
      run(
        {
          [MAINTENANCE]:
            "const a = readFileSync(fixed.configuration);\nconst b = readFileSync(fixed.configuration);",
        },
        allowlist,
      ),
    ).toEqual([
      `WHOLE_FILE_READ_ALLOWLIST_COUNT ${MAINTENANCE} readFileSync(fixed.configuration) allowed=1 found=2`,
    ]);
    expect(run({ [MAINTENANCE]: "const a = 1;" }, allowlist)).toEqual([
      `WHOLE_FILE_READ_ALLOWLIST_STALE ${MAINTENANCE} readFileSync(fixed.configuration)`,
    ]);
  });

  it("leaves tests and fixture checkers out of scope", () => {
    expect(
      inScope("scripts/delivery-mode/packet-template/maintenance/verify-migrate-fixtures.mjs"),
    ).toBe(false);
    expect(inScope("packages/persistence-sqlite/src/sqlite-recovery-point.ts")).toBe(true);
  });

  it("passes on the repository as it is", () => {
    const files = execFileSync("git", ["ls-files", ...SCOPES], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    const allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8"));
    expect(check(files, (file) => readFileSync(file, "utf8"), allowlist)).toEqual([]);
  });
});
