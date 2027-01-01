import { describe, expect, it } from "vitest";
import { forcedLogProblems } from "../../scripts/check-database-log.mjs";

const problems = (files) =>
  forcedLogProblems({ files: Object.keys(files), read: (file) => files[file] });

describe("[ADR-0441] nothing forces the live database's log empty", () => {
  it.each([
    ["packages/a/src/worker.ts", 'database.pragma("wal_checkpoint(TRUNCATE)");'],
    ["scripts/tidy.py", 'connection.execute("PRAGMA wal_checkpoint(restart)")'],
    ["scripts/tidy.sh", "sqlite3 product.sqlite 'PRAGMA wal_checkpoint = FULL'"],
  ])("stops %s", (file, line) => {
    expect(problems({ [file]: `first\n${line}\n` })).toEqual([
      expect.stringContaining(`${file}:2：`),
    ]);
  });

  it("REVERSE: lets the gentle one and tests pass", () => {
    const forced = 'pragma("wal_checkpoint(TRUNCATE)")';
    expect(
      problems({
        "packages/a/src/worker.ts": 'pragma("wal_checkpoint(PASSIVE)")',
        "test/integration/a.test.ts": forced,
        "scripts/test_a.py": forced,
      }),
    ).toEqual([]);
  });
});
