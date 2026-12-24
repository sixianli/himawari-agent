import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import BetterSqlite3 from "better-sqlite3";
import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  loadBundledMigrations,
  type MigrationDefinition,
  type SqliteDatabase,
} from "../src/index.ts";

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const INDEX_MIGRATION = "foreign_key_child_indexes";

interface ForeignKey {
  readonly child: string;
  readonly parent: string;
  readonly columns: readonly string[];
  readonly onDelete: string;
}

function productSourceFiles(): string[] {
  const roots = ["apps", "packages"].flatMap((top) =>
    readdirSync(path.join(repositoryRoot, top)).map((name) =>
      path.join(repositoryRoot, top, name, "src"),
    ),
  );
  const files: string[] = [];
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      if (name === "node_modules") continue;
      const full = path.join(directory, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith(".ts") && !name.endsWith(".d.ts")) files.push(full);
    }
  };
  for (const root of roots) {
    try {
      if (statSync(root).isDirectory()) walk(root);
    } catch {}
  }
  return files;
}

const DELETE_STATEMENT = /\bDELETE\s+FROM\s+["`]?([A-Za-z_][A-Za-z0-9_]*)/gi;

function tablesNamedByDeletes(text: string): string[] {
  return [...text.matchAll(DELETE_STATEMENT)].flatMap((match) =>
    match[1] ? [match[1].toLowerCase()] : [],
  );
}

function foreignKeys(database: SqliteDatabase): ForeignKey[] {
  const tables = database
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .pluck()
    .all() as string[];
  const keys: ForeignKey[] = [];
  for (const child of tables) {
    const rows = database
      .prepare(
        `SELECT id, "table" AS parent, "from" AS col, on_delete AS onDelete
         FROM pragma_foreign_key_list(?) ORDER BY id, seq`,
      )
      .all(child) as { id: number; parent: string; col: string; onDelete: string }[];
    const byId = new Map<number, { parent: string; columns: string[]; onDelete: string }>();
    for (const row of rows) {
      const entry = byId.get(row.id) ?? { parent: row.parent, columns: [], onDelete: row.onDelete };
      entry.columns.push(row.col);
      byId.set(row.id, entry);
    }
    for (const entry of byId.values()) {
      keys.push({
        child,
        parent: entry.parent.toLowerCase(),
        columns: entry.columns,
        onDelete: entry.onDelete,
      });
    }
  }
  return keys;
}

function parentsDeletedAtRuntime(
  database: SqliteDatabase,
  keys: readonly ForeignKey[],
): Set<string> {
  const known = new Set(
    (
      database
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
        .pluck()
        .all() as string[]
    ).map((name) => name.toLowerCase()),
  );
  const deleted = new Set<string>();
  for (const file of productSourceFiles()) {
    for (const table of tablesNamedByDeletes(readFileSync(file, "utf8"))) {
      if (known.has(table)) deleted.add(table);
    }
  }
  const triggers = database
    .prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND sql IS NOT NULL")
    .pluck()
    .all() as string[];
  for (const sql of triggers) {
    for (const table of tablesNamedByDeletes(sql)) if (known.has(table)) deleted.add(table);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const key of keys) {
      if (
        key.onDelete === "CASCADE" &&
        deleted.has(key.parent) &&
        !deleted.has(key.child.toLowerCase())
      ) {
        deleted.add(key.child.toLowerCase());
        grew = true;
      }
    }
  }
  return deleted;
}

function childLookupPlan(database: SqliteDatabase, key: ForeignKey): string {
  const where = key.columns.map((column) => `"${column}" = ?`).join(" AND ");
  return (
    database
      .prepare(`EXPLAIN QUERY PLAN SELECT rowid FROM "${key.child}" WHERE ${where}`)
      .all(...key.columns.map(() => null)) as { detail: string }[]
  )
    .map((row) => row.detail)
    .join("; ");
}

function constrainedColumns(plan: string): string[] {
  const constrained = /\(([^)]*)\)$/.exec(plan)?.[1] ?? "";
  return constrained
    .split(" AND ")
    .map((term) => term.replace(/[=<>?].*$/, "").trim())
    .filter(Boolean);
}

function findsAtMostOneRowOrEveryMatch(
  database: SqliteDatabase,
  key: ForeignKey,
  plan: string,
): boolean {
  if (!/^SEARCH /.test(plan) || plan.includes(";")) return false;
  const used = constrainedColumns(plan);
  if (key.columns.every((column) => used.includes(column))) return true;
  if (/USING (INTEGER )?PRIMARY KEY/.test(plan) && !/USING (COVERING )?INDEX/.test(plan)) {
    return true;
  }
  const indexName = /USING (?:COVERING )?INDEX (\S+)/.exec(plan)?.[1];
  if (!indexName) return false;
  const unique = (
    database
      .prepare('SELECT "unique" FROM pragma_index_list(?) WHERE name = ?')
      .get(key.child, indexName) as { unique: number } | undefined
  )?.unique;
  const width = database
    .prepare("SELECT count(*) FROM pragma_index_info(?)")
    .pluck()
    .get(indexName) as number;
  return unique === 1 && used.length === width;
}

function childScansOnParentDelete(database: SqliteDatabase): string[] {
  const keys = foreignKeys(database);
  const deleted = parentsDeletedAtRuntime(database, keys);
  return keys
    .filter((key) => deleted.has(key.parent))
    .filter((key) => !findsAtMostOneRowOrEveryMatch(database, key, childLookupPlan(database, key)))
    .map((key) => `${key.child}(${key.columns.join(", ")}) -> ${key.parent}`)
    .sort();
}

function migratedDatabase(migrations: readonly MigrationDefinition[]): SqliteDatabase {
  const database = new BetterSqlite3(":memory:") as SqliteDatabase;
  applyMigrations(database, migrations);
  return database;
}

describe("foreign keys of tables the product deletes from", () => {
  it("finds every child row through an index, so deleting one parent row never scans a whole child table", async () => {
    const database = migratedDatabase(await loadBundledMigrations());
    try {
      expect(childScansOnParentDelete(database)).toEqual([]);
    } finally {
      database.close();
    }
  }, 30_000);

  it("fails on the schema that served the 2026-12-07 09:35 JST outage, naming the tables payload.delete scanned", async () => {
    const migrations = await loadBundledMigrations();
    const index = migrations.findIndex(({ name }) => name === INDEX_MIGRATION);
    expect(index).toBeGreaterThan(0);
    const database = migratedDatabase(migrations.slice(0, index));
    try {
      const scans = childScansOnParentDelete(database);
      expect(scans).toContain("trace_events(payload_ref) -> payloads");
    } finally {
      database.close();
    }
  }, 30_000);

  it("reads the table name out of a DELETE statement and nothing else", () => {
    expect(tablesNamedByDeletes('db.prepare("DELETE FROM payloads WHERE ref = ?")')).toEqual([
      "payloads",
    ]);
    expect(tablesNamedByDeletes("delete from `runs` where id = ?")).toEqual(["runs"]);
    expect(tablesNamedByDeletes("SELECT * FROM payloads")).toEqual([]);
  });
});
