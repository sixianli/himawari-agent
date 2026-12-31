import { describe, expect, it } from "vitest";
import { forcedLogProblems } from "../../scripts/check-database-log.mjs";

const problems = (files, allowed = new Map()) =>
  forcedLogProblems({ files: Object.keys(files), read: (file) => files[file], allowed });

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

  it("REVERSE: lets the gentle one, tests and the listed place pass", () => {
    const forced = 'pragma("wal_checkpoint(TRUNCATE)")';
    expect(
      problems(
        {
          "packages/a/src/worker.ts": 'pragma("wal_checkpoint(PASSIVE)")',
          "test/integration/a.test.ts": forced,
          "scripts/test_a.py": forced,
          "packages/a/src/move.ts": forced,
        },
        new Map([["packages/a/src/move.ts", "nobody writes"]]),
      ),
    ).toEqual([]);
  });

  it("asks to take a place off the list once it no longer does it", () => {
    expect(problems({}, new Map([["packages/a/src/gone.ts", "nobody writes"]]))).toEqual([
      expect.stringContaining("packages/a/src/gone.ts："),
    ]);
  });
});
