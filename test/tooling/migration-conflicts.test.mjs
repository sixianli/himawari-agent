import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  changedExistingFiles,
  loadEntries,
  loadMeta,
  releaseSourcesMentioning,
} from "../../scripts/check-migration-conflicts.mjs";
import {
  analyzeMigrations,
  checkAgainstApplied,
  compareOrders,
  olderReleaseProblems,
  replayAll,
} from "../../scripts/migration-conflicts/analyze.mjs";
import { nextMigrationId, validName } from "../../scripts/new-migration.mjs";

const base = [
  {
    id: "0001",
    file: "0001_start.sql",
    name: "start",
    sql: "CREATE TABLE ledger (id INTEGER PRIMARY KEY, kind TEXT NOT NULL); CREATE TABLE kinds (kind TEXT PRIMARY KEY);",
  },
];

function entry(id, name, sql) {
  return { id, name, file: `${id}_${name}.sql`, sql };
}

describe("migration conflict analysis", () => {
  it("accepts independent new tables in any order", () => {
    const added = [
      entry("20261114000001", "a_table", "CREATE TABLE a (id INTEGER PRIMARY KEY);"),
      entry("20261114000002", "b_table", "CREATE TABLE b (id INTEGER PRIMARY KEY);"),
    ];
    expect(analyzeMigrations({ base, added })).toEqual([]);
  });

  it("accepts two migrations that only add rows to a lookup table", () => {
    const added = [
      entry("20261114000001", "kind_a", "INSERT INTO kinds VALUES ('a');"),
      entry("20261114000002", "kind_b", "INSERT INTO kinds VALUES ('b');"),
    ];
    expect(analyzeMigrations({ base, added })).toEqual([]);
  });

  it("rejects two declared rebuilds of the same table", () => {
    const rebuild = (kind) =>
      `CREATE TABLE ledger_new (id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('${kind}')));
       DROP TABLE ledger; ALTER TABLE ledger_new RENAME TO ledger;`;
    const added = [
      entry("20261114000001", "rebuild_a", rebuild("a")),
      entry("20261114000002", "rebuild_b", rebuild("b")),
    ];
    const meta = {
      20261114000001: { alters: ["ledger"] },
      20261114000002: { alters: ["ledger"] },
    };
    const problems = analyzeMigrations({ base, added, meta });
    expect(problems.some((line) => line.startsWith("CONFLICT") && line.includes("ledger"))).toBe(
      true,
    );
  });

  it("rejects altering an existing table without declaring it", () => {
    const added = [
      entry("20261114000001", "add_column", "ALTER TABLE ledger ADD COLUMN note TEXT;"),
    ];
    const problems = analyzeMigrations({ base, added });
    expect(problems[0]).toMatch(/^UNDECLARED_ALTERATION/);
  });

  it("accepts a declared alteration that no other migration touches", () => {
    const added = [
      entry("20261114000001", "add_column", "ALTER TABLE ledger ADD COLUMN note TEXT;"),
    ];
    expect(
      analyzeMigrations({ base, added, meta: { 20261114000001: { alters: ["ledger"] } } }),
    ).toEqual([]);
  });

  it("rejects two migrations that create the same table", () => {
    const added = [
      entry("20261114000001", "one", "CREATE TABLE twin (id INTEGER);"),
      entry("20261114000002", "two", "CREATE TABLE twin (id INTEGER, extra TEXT);"),
    ];
    expect(analyzeMigrations({ base, added }).some((line) => line.startsWith("CONFLICT"))).toBe(
      true,
    );
  });

  it("rejects duplicate ids and ids already in the base", () => {
    const added = [
      entry("20261114000001", "one", "CREATE TABLE one (id INTEGER);"),
      entry("20261114000001", "two", "CREATE TABLE two (id INTEGER);"),
    ];
    expect(analyzeMigrations({ base, added })[0]).toMatch(/^DUPLICATE_ID/);
    expect(analyzeMigrations({ base, added: [entry("0001", "again", "SELECT 1;")] })[0]).toMatch(
      /^DUPLICATE_ID/,
    );
  });

  it("rejects statements that escape the shadow database", () => {
    const added = [entry("20261114000001", "escape", "ATTACH DATABASE '/tmp/x.db' AS other;")];
    expect(analyzeMigrations({ base, added })[0]).toMatch(/^FORBIDDEN_STATEMENT/);
  });

  it("rejects a migration that fails to apply", () => {
    const added = [entry("20261114000001", "broken", "CREATE TABLE nope (")];
    expect(analyzeMigrations({ base, added })[0]).toMatch(/^MIGRATION_FAILS/);
  });

  it("rejects a migration that depends on another new migration", () => {
    const added = [
      entry("20261114000001", "make_table", "CREATE TABLE made (id INTEGER);"),
      entry("20261114000002", "use_table", "INSERT INTO made VALUES (1);"),
    ];
    expect(analyzeMigrations({ base, added })[0]).toMatch(/^MIGRATION_FAILS/);
  });
});

describe("reverse cases for data, removed values, escapes and main ordering", () => {
  const seeded = [
    {
      id: "0001",
      file: "0001_start.sql",
      name: "start",
      sql: "CREATE TABLE ledger (id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('a','memory_review'))); INSERT INTO ledger VALUES (1, 'a');",
    },
  ];
  const rebuildWithout = `CREATE TABLE ledger_new (id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('a','z')));
    INSERT INTO ledger_new SELECT * FROM ledger; DROP TABLE ledger; ALTER TABLE ledger_new RENAME TO ledger;`;

  it("rejects a rebuild that drops a CHECK value even when the table is declared", () => {
    const added = [entry("20261114000001", "perception", rebuildWithout)];
    const declaredOnly = analyzeMigrations({
      base: seeded,
      added,
      meta: { 20261114000001: { alters: ["ledger"] } },
    });
    expect(
      declaredOnly.some(
        (line) => line.startsWith("UNDECLARED_REMOVAL") && line.includes("memory_review"),
      ),
    ).toBe(true);
    expect(
      analyzeMigrations({
        base: seeded,
        added,
        meta: { 20261114000001: { alters: ["ledger"], removes: ["memory_review"] } },
      }),
    ).toEqual([]);
  });

  it("rejects rewriting or deleting existing rows unless declared", () => {
    const update = [
      entry("20261114000001", "rewrite", "UPDATE ledger SET kind = 'memory_review';"),
    ];
    expect(analyzeMigrations({ base: seeded, added: update })[0]).toMatch(/^UNDECLARED_ALTERATION/);
    const remove = [entry("20261114000001", "remove", "DELETE FROM ledger;")];
    expect(analyzeMigrations({ base: seeded, added: remove })[0]).toMatch(/^UNDECLARED_ALTERATION/);
    const append = [entry("20261114000001", "append", "INSERT INTO ledger VALUES (2, 'a');")];
    expect(analyzeMigrations({ base: seeded, added: append })).toEqual([]);
  });

  it("rejects ATTACH without DATABASE, comment-split VACUUM INTO and writable_schema", () => {
    for (const sql of [
      "ATTACH '/tmp/x.db' AS other;",
      "VACUUM/**/INTO '/tmp/y.db';",
      "PRAGMA writable_schema = 1;",
    ]) {
      expect(
        analyzeMigrations({ base: seeded, added: [entry("20261114000001", "escape", sql)] })[0],
      ).toMatch(/^FORBIDDEN_STATEMENT/);
    }
  });

  it("rejects a late small id whose result differs from a fresh database", () => {
    const withMain = [
      ...seeded,
      entry("20261114000009", "copy_ledger", "CREATE TABLE ledger_copy AS SELECT * FROM ledger;"),
    ];
    const added = [
      entry("20261114000001", "add_column", "ALTER TABLE ledger ADD COLUMN note TEXT;"),
    ];
    const problems = analyzeMigrations({
      base: withMain,
      added,
      meta: { 20261114000001: { alters: ["ledger"] } },
    });
    expect(problems.some((line) => line.startsWith("ORDER_DEPENDENT"))).toBe(true);
  });
});

describe("data, string literals and the production order", () => {
  const kinds = [
    {
      id: "0001",
      file: "0001_start.sql",
      name: "start",
      sql: "CREATE TABLE kinds (kind TEXT PRIMARY KEY, label TEXT);",
    },
  ];

  it("rejects two migrations that write different values under the same key", () => {
    const added = [
      entry("20261114000001", "label_a", "INSERT OR REPLACE INTO kinds VALUES ('x', 'a');"),
      entry("20261114000002", "label_b", "INSERT OR REPLACE INTO kinds VALUES ('x', 'b');"),
    ];
    expect(
      analyzeMigrations({ base: kinds, added }).some((line) => line.startsWith("ORDER_DEPENDENT")),
    ).toBe(true);
  });

  it("rejects a migration that deletes rows another new migration inserts", () => {
    const added = [
      entry("20261114000001", "insert_x", "INSERT INTO kinds VALUES ('x', 'a');"),
      entry("20261114000002", "delete_all", "DELETE FROM kinds;"),
    ];
    expect(
      analyzeMigrations({ base: kinds, added }).some((line) => line.startsWith("ORDER_DEPENDENT")),
    ).toBe(true);
  });

  it("is not fooled by comment markers inside string literals", () => {
    const sql =
      "INSERT INTO kinds VALUES ('/*', 'x'); ATTACH '/tmp/z.db' AS z; INSERT INTO kinds VALUES ('*/', 'y');";
    expect(
      analyzeMigrations({ base: kinds, added: [entry("20261114000001", "tricky", sql)] })[0],
    ).toMatch(/^FORBIDDEN_STATEMENT/);
    expect(
      analyzeMigrations({
        base: kinds,
        added: [entry("20261114000001", "words", "INSERT INTO kinds VALUES ('attach', 'vacuum');")],
      }),
    ).toEqual([]);
  });

  it("catches a late small migration that only deletes rows", () => {
    const seed = entry("0001", "start", "CREATE TABLE t (id INTEGER PRIMARY KEY);");
    const later = entry("20261114000009", "insert_row", "INSERT INTO t VALUES (1);");
    const early = entry("20261114000001", "delete_row", "DELETE FROM t WHERE id = 1;");
    const problems = compareOrders({
      entries: [seed, early, later],
      appliedIds: ["0001", "20261114000009"],
    });
    expect(problems[0]).toMatch(/^ORDER_DEPENDENT/);
  });

  it("counts duplicate rows when comparing data", () => {
    const seed = entry("0001", "start", "CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('a');");
    const later = entry("20261114000009", "insert_row", "INSERT INTO t VALUES ('a');");
    const early = entry("20261114000001", "delete_row", "DELETE FROM t WHERE v = 'a';");
    expect(
      compareOrders({ entries: [seed, early, later], appliedIds: ["0001", "20261114000009"] })[0],
    ).toMatch(/^ORDER_DEPENDENT/);
  });

  it("enforces foreign keys the way production does", () => {
    const seed = entry(
      "0001",
      "start",
      "CREATE TABLE parent (id INTEGER PRIMARY KEY); CREATE TABLE child (id INTEGER, p INTEGER REFERENCES parent(id));",
    );
    const bad = entry(
      "20261114000001",
      "child_first",
      "INSERT INTO child VALUES (1, 7); INSERT INTO parent VALUES (7);",
    );
    expect(analyzeMigrations({ base: [seed], added: [bad] })[0]).toMatch(/^MIGRATION_FAILS/);
  });

  it("rejects a production order that differs from a fresh database", () => {
    const first = entry("20261114000001", "add_label", "ALTER TABLE kinds ADD COLUMN extra TEXT;");
    const second = entry(
      "20261114000009",
      "copy",
      "CREATE TABLE kinds_copy AS SELECT * FROM kinds;",
    );
    const entries = [...kinds, first, second];
    expect(compareOrders({ entries, appliedIds: ["0001", "20261114000009"] })[0]).toMatch(
      /^ORDER_DEPENDENT/,
    );
    expect(compareOrders({ entries, appliedIds: ["0001", "20261114000001"] })).toEqual([]);
    expect(compareOrders({ entries, appliedIds: ["0001", "99999999999999"] })[0]).toMatch(
      /^APPLIED_ID_NOT_IN_COMMIT/,
    );
  });
});

describe("checking a commit against what production applied", () => {
  const seed = entry("0001", "start", "CREATE TABLE t (id INTEGER PRIMARY KEY);");
  const sha = (text) => createHash("sha256").update(text).digest("hex");

  it("rejects a commit whose already-applied migration was edited", () => {
    const problems = checkAgainstApplied({
      entries: [{ ...seed, sql: `${seed.sql} -- edited` }],
      applied: [{ id: "0001", digest: sha(seed.sql) }],
    });
    expect(problems[0]).toMatch(/^APPLIED_MIGRATION_CHANGED/);
  });

  it("accepts the same bytes and runs the pending migrations through the full analysis", () => {
    const pendingBad = entry("20261114000001", "alter_t", "ALTER TABLE t ADD COLUMN x TEXT;");
    expect(
      checkAgainstApplied({
        entries: [seed, pendingBad],
        applied: [{ id: "0001", digest: sha(seed.sql) }],
      })[0],
    ).toMatch(/^UNDECLARED_ALTERATION/);
    expect(
      checkAgainstApplied({
        entries: [seed, pendingBad],
        applied: [{ id: "0001", digest: sha(seed.sql) }],
        meta: { 20261114000001: { alters: ["t"] } },
      }),
    ).toEqual([]);
  });

  it("treats pending numbered migrations as the approved baseline, not as new ones", () => {
    const second = entry(
      "0002",
      "second",
      "DROP TABLE t; CREATE TABLE t (id INTEGER, extra TEXT);",
    );
    const stamped = entry("20261114000001", "more", "CREATE TABLE more (id INTEGER);");
    expect(
      checkAgainstApplied({
        entries: [seed, second, stamped],
        applied: [{ id: "0001", digest: sha(seed.sql) }],
      }),
    ).toEqual([]);
  });

  it("lets pending stamped migrations depend on earlier pending ones, as they already do on main", () => {
    const kinds = entry("20261114000001", "kinds", "CREATE TABLE kinds (kind TEXT PRIMARY KEY);");
    const useKinds = entry("20261114000002", "use_kinds", "INSERT INTO kinds VALUES ('a');");
    const applied = [{ id: "0001", digest: sha(seed.sql) }];
    expect(checkAgainstApplied({ entries: [seed, kinds, useKinds], applied })).toEqual([]);
    expect(analyzeMigrations({ base: [seed], added: [kinds, useKinds] }).join("\n")).toMatch(
      /MIGRATION_FAILS 20261114000002_use_kinds\.sql: no such table: kinds/,
    );
  });

  it("still rejects a pending migration that fails even after the earlier pending ones", () => {
    const kinds = entry("20261114000001", "kinds", "CREATE TABLE kinds (kind TEXT PRIMARY KEY);");
    const broken = entry("20261114000002", "broken", "INSERT INTO missing VALUES ('a');");
    const applied = [{ id: "0001", digest: sha(seed.sql) }];
    expect(checkAgainstApplied({ entries: [seed, kinds, broken], applied })[0]).toMatch(
      /^FULL_REPLAY_FAILS no such table: missing/,
    );
  });

  it("reports a failing pending migration as a problem even when a valid one follows it", () => {
    const kinds = entry("20261114000001", "kinds", "CREATE TABLE kinds (kind TEXT PRIMARY KEY);");
    const broken = entry("20261114000002", "broken", "INSERT INTO missing VALUES ('a');");
    const later = entry("20261114000003", "later", "CREATE TABLE later (id INTEGER);");
    const problems = analyzeMigrations({
      base: [seed],
      added: [kinds, broken, later],
      sequential: true,
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /^MIGRATION_FAILS 20261114000002_broken\.sql: no such table: missing/,
    );
  });

  it("rejects an applied migration whose name differs from the commit", () => {
    expect(
      checkAgainstApplied({
        entries: [seed],
        applied: [{ id: "0001", digest: sha(seed.sql), name: "other_name" }],
      })[0],
    ).toMatch(/^APPLIED_MIGRATION_RENAMED 0001/);
    expect(
      checkAgainstApplied({
        entries: [seed],
        applied: [{ id: "0001", digest: sha(seed.sql), name: seed.name }],
      }),
    ).toEqual([]);
  });

  it("rejects an applied entry that carries no digest", () => {
    expect(checkAgainstApplied({ entries: [seed], applied: [{ id: "0001" }] })[0]).toMatch(
      /^APPLIED_MIGRATION_DIGEST_MISSING 0001/,
    );
    expect(
      checkAgainstApplied({ entries: [seed], applied: [{ id: "0001", digest: "" }] })[0],
    ).toMatch(/^APPLIED_MIGRATION_DIGEST_MISSING 0001/);
  });

  it("rejects an applied id the commit does not have", () => {
    expect(checkAgainstApplied({ entries: [seed], applied: [{ id: "0002" }] })[0]).toMatch(
      /^APPLIED_ID_NOT_IN_COMMIT/,
    );
  });
});

describe("full replay", () => {
  it("passes an ordered set that applies and fails one that does not", () => {
    const first = entry("0001", "start", "CREATE TABLE t (id INTEGER);");
    const second = entry("20261114000001", "more", "ALTER TABLE t ADD COLUMN x TEXT;");
    expect(replayAll([first, second])).toEqual([]);
    expect(replayAll([second, first])[0]).toMatch(/^FULL_REPLAY_FAILS/);
    expect(replayAll([first, first])[0]).toMatch(/^DUPLICATE_ID/);
  });
});

describe("migration generator", () => {
  it("builds a 14 digit id after the newest existing one", () => {
    const now = new Date("2026-11-14T01:02:03Z");
    expect(nextMigrationId([], now)).toBe("20261114010203");
    expect(nextMigrationId(["20261114010203_x.sql"], now)).toBe("20261114010204");
    expect(nextMigrationId(["0095_a.sql"], now)).toBe("20261114010203");
  });

  it("accepts only snake_case names", () => {
    expect(validName("web_push")).toBe(true);
    expect(validName("Web-Push")).toBe(false);
    expect(validName(undefined)).toBe(false);
  });
});

describe("check-migration-conflicts command", () => {
  const script = new URL("../../scripts/check-migration-conflicts.mjs", import.meta.url).pathname;

  it("replays every migration at a real commit", () => {
    const output = execFileSync("node", [script, "--commit", "HEAD"], { encoding: "utf8" });
    expect(output).toMatch(/^MIGRATION_CONFLICTS passed commit=HEAD/);
  });

  it("fails instead of comparing against a stale main when the fetch fails", () => {
    const result = spawnSync("node", [script], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.proxy",
        GIT_CONFIG_VALUE_0: "http://127.0.0.1:1",
        GIT_TERMINAL_PROMPT: "0",
        GITHUB_ACTIONS: "",
      },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/MIGRATION_CONFLICT FETCH_FAILED/);
  });

  it("uses the checked-out main in CI, where the checkout keeps no credentials to fetch with", () => {
    const result = spawnSync("node", [script], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.proxy",
        GIT_CONFIG_VALUE_0: "http://127.0.0.1:1",
        GIT_TERMINAL_PROMPT: "0",
        GITHUB_ACTIONS: "true",
      },
    });
    expect(result.stderr).not.toMatch(/FETCH_FAILED/);
    expect(result.stdout).toMatch(/^MIGRATION_CONFLICTS passed/);
  });

  it("fails on a commit that does not exist", () => {
    const result = spawnSync(
      "node",
      [script, "--commit", "0000000000000000000000000000000000000000"],
      {
        encoding: "utf8",
      },
    );
    expect(result.status).not.toBe(0);
  });
});

describe("existing migration files stay as they were", () => {
  it("reports a changed, renamed or removed file", () => {
    const repository = mkdtempSync(join(tmpdir(), "migration-immutable-"));
    try {
      const directory = join(repository, "packages/persistence-sqlite/src/migrations");
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, "0001_a.sql"), "CREATE TABLE a (id INTEGER);");
      writeFileSync(join(directory, "0002_b.sql"), "CREATE TABLE b (id INTEGER);");
      writeFileSync(join(directory, "0003_c.sql"), "CREATE TABLE c (id INTEGER);");
      const git = (...args) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
          cwd: repository,
          stdio: "ignore",
        });
      git("init", "-q");
      git("add", "-A");
      git("commit", "-q", "-m", "x");
      expect(changedExistingFiles("HEAD", repository)).toEqual([]);
      writeFileSync(join(directory, "0001_a.sql"), "CREATE TABLE a (id INTEGER, extra TEXT);");
      renameSync(join(directory, "0002_b.sql"), join(directory, "0002_renamed.sql"));
      rmSync(join(directory, "0003_c.sql"));
      expect(changedExistingFiles("HEAD", repository)).toEqual([
        "EXISTING_MIGRATION_CHANGED 0001_a.sql",
        "EXISTING_MIGRATION_REMOVED 0002_b.sql",
        "EXISTING_MIGRATION_REMOVED 0003_c.sql",
      ]);
    } finally {
      rmSync(repository, { recursive: true, force: true });
    }
  });
  it("[I-261218-wmkg] lets an applied migration declare a table it already alters as rebuilt, and nothing else", () => {
    const repository = mkdtempSync(join(tmpdir(), "migration-rebuilds-"));
    try {
      const directory = join(repository, "packages/persistence-sqlite/src/migrations");
      mkdirSync(directory, { recursive: true });
      const meta = join(directory, "0001_a.meta.json");
      writeFileSync(join(directory, "0001_a.sql"), "CREATE TABLE a (id INTEGER);");
      writeFileSync(meta, JSON.stringify({ alters: ["a"] }));
      const git = (...args) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
          cwd: repository,
          stdio: "ignore",
        });
      git("init", "-q");
      git("add", "-A");
      git("commit", "-q", "-m", "x");
      writeFileSync(meta, JSON.stringify({ alters: ["a"], rebuilds: ["a"] }));
      expect(changedExistingFiles("HEAD", repository)).toEqual([]);
      writeFileSync(meta, JSON.stringify({ alters: ["a"], rebuilds: ["b"] }));
      expect(changedExistingFiles("HEAD", repository)).toEqual([
        "EXISTING_MIGRATION_CHANGED 0001_a.meta.json",
      ]);
      writeFileSync(meta, JSON.stringify({ alters: ["a", "b"], rebuilds: ["a"] }));
      expect(changedExistingFiles("HEAD", repository)).toEqual([
        "EXISTING_MIGRATION_CHANGED 0001_a.meta.json",
      ]);
      writeFileSync(meta, JSON.stringify({ alters: [] }));
      expect(changedExistingFiles("HEAD", repository)).toEqual([
        "EXISTING_MIGRATION_CHANGED 0001_a.meta.json",
      ]);
    } finally {
      rmSync(repository, { recursive: true, force: true });
    }
  });
});

describe("[I-261129-45rf] the release being replaced keeps working on the migrated database", () => {
  const nobody = () => [];
  const codes = (problems) => problems.map((problem) => problem.split(" ")[0]);
  const change = (sql) => entry("20261222000001", "change", sql);
  const problemsOf = (sql, retires, sourcesMentioning = nobody) =>
    olderReleaseProblems({
      base,
      added: [change(sql)],
      meta: { 20261222000001: { alters: ["ledger"], ...(retires ? { retires } : {}) } },
      sourcesMentioning,
    });

  it("accepts changes that only add", () => {
    expect(
      problemsOf("ALTER TABLE ledger ADD COLUMN note TEXT; CREATE TABLE extra (id INTEGER);"),
    ).toEqual([]);
  });

  it("refuses the real migration that dropped a table and a column in one go, and says how to split it", () => {
    const { legacy, stamped } = loadEntries();
    const position = stamped.findIndex(
      ({ name }) => name === "drop_sensitive_topic_and_memory_approvals",
    );
    const added = stamped.slice(position, position + 1);
    const real = { base: [...legacy, ...stamped.slice(0, position)], added };
    const problems = olderReleaseProblems({
      ...real,
      meta: loadMeta(added),
      sourcesMentioning: nobody,
    });
    expect(codes(problems)).toEqual(["OLDER_RELEASE_SHUT_OUT", "OLDER_RELEASE_SHUT_OUT"]);
    expect(problems.join("\n")).toContain("table memory_approval_requests is gone");
    expect(problems.join("\n")).toContain("column memory_records.sensitive_topic is gone");
    expect(problems[0]).toContain("two PRs");
    const retires = ["memory_approval_requests", "memory_records.sensitive_topic"];
    expect(
      olderReleaseProblems({
        ...real,
        meta: { [added[0].id]: { retires } },
        sourcesMentioning: nobody,
      }),
    ).toEqual([]);
  });

  it("refuses to retire what main still uses", () => {
    const names = [];
    const problems = problemsOf("DROP TABLE kinds;", ["kinds"], (asked) => {
      names.push(...asked);
      return [{ name: "apps/x/src/kinds.ts", text: "SELECT kind FROM kinds" }];
    });
    expect(names).toEqual(["kinds"]);
    expect(codes(problems)).toEqual(["RETIRED_STILL_USED"]);
    expect(problems[0]).toContain("apps/x/src/kinds.ts");
  });

  it("asks for the column or the unique key itself, not only for its table", () => {
    const sources = (text) => () => [{ name: "a.ts", text }];
    const drop = "ALTER TABLE ledger DROP COLUMN note;";
    const noted = {
      base: [entry("0001", "start", `${base[0].sql} ALTER TABLE ledger ADD COLUMN note TEXT;`)],
      added: [change(drop)],
      meta: { 20261222000001: { retires: ["ledger.note"] } },
    };
    expect(
      olderReleaseProblems({ ...noted, sourcesMentioning: sources("SELECT id FROM ledger") }),
    ).toEqual([]);
    expect(
      codes(
        olderReleaseProblems({ ...noted, sourcesMentioning: sources("SELECT note FROM ledger") }),
      ),
    ).toEqual(["RETIRED_STILL_USED"]);
    const keyed = {
      base: [
        entry(
          "0001",
          "start",
          "CREATE TABLE ledger (id INTEGER PRIMARY KEY, kind TEXT, day TEXT); CREATE UNIQUE INDEX one ON ledger (kind, day);",
        ),
      ],
      added: [change("DROP INDEX one;")],
      meta: { 20261222000001: { retires: ["ledger(day,kind)"] } },
    };
    expect(
      olderReleaseProblems({
        ...keyed,
        sourcesMentioning: sources("INSERT INTO ledger (kind, day) VALUES (?, ?)"),
      }),
    ).toEqual([]);
    expect(
      codes(
        olderReleaseProblems({
          ...keyed,
          sourcesMentioning: sources("INSERT INTO ledger ... ON CONFLICT(kind, day) DO NOTHING"),
        }),
      ),
    ).toEqual(["RETIRED_STILL_USED"]);
  });

  it("refuses names that are malformed or that stay", () => {
    expect(codes(problemsOf("DROP TABLE kinds;", ["Kinds;"]))).toEqual(["RETIRED_NAME_INVALID"]);
    expect(codes(problemsOf("CREATE TABLE extra (id INTEGER);", ["kinds", "never_there"]))).toEqual(
      ["RETIRED_BUT_KEPT", "RETIRED_BUT_KEPT"],
    );
  });

  it("does not mistake the list of applied migrations or the two table registries for a use", () => {
    const text = 'name: "kinds"';
    for (const file of [
      "src/migration-engine.ts",
      "src/migrations/0001_kinds.sql",
      "src/schema-catalog.ts",
      "dist/schema-catalog.js",
      "src/chat-deletion/chat-content-registry.ts",
      "dist/chat-deletion/chat-content-registry.js",
    ])
      expect(
        problemsOf("DROP TABLE kinds;", ["kinds"], () => [
          { name: `packages/persistence-sqlite/${file}`, text },
        ]),
      ).toEqual([]);
    expect(
      codes(
        problemsOf("DROP TABLE kinds;", ["kinds"], () => [
          { name: "packages/persistence-sqlite/src/schema-catalog.ts", text },
          { name: "packages/persistence-sqlite/src/data-export.ts", text: "SELECT * FROM kinds" },
        ]),
      ),
    ).toEqual(["RETIRED_STILL_USED"]);
    expect(
      codes(
        problemsOf("DROP TABLE kinds;", ["kinds"], () => [
          { name: "packages/persistence-sqlite/src/chat-deletion/chat-deletion-store.ts", text },
        ]),
      ),
    ).toEqual(["RETIRED_STILL_USED"]);
  });

  it("reads the sources of a release from its commit", () => {
    const found = releaseSourcesMentioning("HEAD", ["memory_records.id"]);
    expect(found.length).toBeGreaterThan(0);
    for (const { name, text } of found) {
      expect(name).toMatch(/^(apps|packages)\/[^/]+\/src\//u);
      expect(text).toContain("memory_records");
    }
    expect(releaseSourcesMentioning("HEAD", ["no_such_table_anywhere"])).toEqual([]);
    expect(releaseSourcesMentioning("HEAD", [])).toEqual([]);
  });
});
