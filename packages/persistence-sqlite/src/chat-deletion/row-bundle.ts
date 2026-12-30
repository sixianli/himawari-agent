import type Database from "better-sqlite3";

export type StoredValue = string | number | null | { readonly blob: string };
export type StoredRow = Readonly<Record<string, StoredValue>>;

export interface BundledRows {
  readonly table: string;
  readonly rows: readonly StoredRow[];
}

export interface DetachedReference {
  readonly table: string;
  readonly key: StoredRow;
  readonly columns: StoredRow;
}

export interface RowBundle {
  readonly tables: readonly BundledRows[];
  readonly detached: readonly DetachedReference[];
}

export interface RowSelection {
  readonly table: string;
  readonly where: string;
  readonly parameters: readonly (string | number)[];
}

export class RowBundleError extends Error {
  readonly code: "ROW_BUNDLE_BLOCKED" | "ROW_BUNDLE_CONFLICT";
  constructor(code: RowBundleError["code"], message: string) {
    super(message);
    this.name = "RowBundleError";
    this.code = code;
  }
}

interface ForeignKey {
  readonly child: string;
  readonly parent: string;
  readonly from: readonly string[];
  readonly to: readonly string[];
  readonly onDelete: string;
}

interface TableShape {
  readonly name: string;
  readonly columns: readonly string[];
  readonly key: readonly string[];
  readonly numbered: boolean;
}

const INTERNAL_TABLE = /^sqlite_|_(?:config|data|docsize|idx|content)$/u;

function quoted(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function stored(value: unknown): StoredValue {
  if (Buffer.isBuffer(value)) return { blob: value.toString("base64") };
  if (value === null || typeof value === "string" || typeof value === "number") return value;
  throw new TypeError("Row bundle holds an unsupported SQLite value");
}

function bound(value: StoredValue): string | number | null | Buffer {
  return value !== null && typeof value === "object" ? Buffer.from(value.blob, "base64") : value;
}

interface SchemaShape {
  readonly version: number;
  readonly tables: ReadonlyMap<string, TableShape>;
  readonly children: ReadonlyMap<string, readonly ForeignKey[]>;
}

function readSchema(database: Database.Database, version: number): SchemaShape {
  const names = database
    .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'")
    .pluck()
    .all() as string[];
  const tables = new Map<string, TableShape>();
  for (const name of names.filter((candidate) => !INTERNAL_TABLE.test(candidate))) {
    const info = database.prepare(`PRAGMA table_info(${quoted(name)})`).all() as {
      name: string;
      type: string;
      pk: number;
    }[];
    const keyColumns = info.filter(({ pk }) => pk > 0).sort((left, right) => left.pk - right.pk);
    tables.set(name, {
      name,
      columns: info.map((column) => column.name),
      key: keyColumns.map((column) => column.name),
      numbered: keyColumns.length === 1 && keyColumns[0]?.type === "INTEGER",
    });
  }
  const children = new Map<string, ForeignKey[]>();
  for (const child of tables.keys()) {
    const parts = database.prepare(`PRAGMA foreign_key_list(${quoted(child)})`).all() as {
      id: number;
      seq: number;
      table: string;
      from: string;
      to: string | null;
      on_delete: string;
    }[];
    for (const id of new Set(parts.map((part) => part.id))) {
      const own = parts.filter((part) => part.id === id).sort((a, b) => a.seq - b.seq);
      const [first] = own;
      if (first === undefined) continue;
      const parentKey = tables.get(first.table)?.key ?? [];
      const key: ForeignKey = {
        child,
        parent: first.table,
        from: own.map((part) => part.from),
        to: own.map((part, index) => part.to ?? parentKey[index] ?? "rowid"),
        onDelete: first.on_delete,
      };
      children.set(first.table, [...(children.get(first.table) ?? []), key]);
    }
  }
  return { version, tables, children };
}

export class RowBundleStore {
  readonly #database: Database.Database;
  #lastSchema: SchemaShape | undefined;

  constructor(database: Database.Database) {
    this.#database = database;
  }

  get #schema(): SchemaShape {
    const version = this.#database.pragma("schema_version", { simple: true }) as number;
    if (this.#lastSchema?.version !== version)
      this.#lastSchema = readSchema(this.#database, version);
    return this.#lastSchema;
  }

  get tables(): ReadonlySet<string> {
    return new Set(this.#schema.tables.keys());
  }

  collect(selections: readonly RowSelection[]): RowBundle {
    const taken = new Map<string, Map<string, StoredRow>>();
    const detached = new Map<string, DetachedReference>();
    const pending = new Map<string, StoredRow[]>();
    const take = (table: string, rows: readonly StoredRow[]) => {
      const shape = this.#shape(table);
      const known = taken.get(table) ?? new Map<string, StoredRow>();
      taken.set(table, known);
      const added = rows.filter((row) => {
        const identity = this.#identity(shape, row);
        if (known.has(identity)) return false;
        known.set(identity, row);
        return true;
      });
      if (added.length > 0) pending.set(table, [...(pending.get(table) ?? []), ...added]);
    };
    for (const { table, where, parameters } of selections)
      take(table, this.#rows(table, where, parameters));
    const referenced: { readonly key: ForeignKey; readonly rows: readonly StoredRow[] }[] = [];
    for (const [table, parents] of pending) {
      pending.delete(table);
      for (const key of this.#schema.children.get(table) ?? []) {
        const rows = this.#rowsUnder(key, parents);
        if (rows.length === 0) continue;
        if (key.onDelete === "CASCADE") take(key.child, rows);
        else referenced.push({ key, rows });
      }
    }
    for (const { key, rows } of referenced) {
      const shape = this.#shape(key.child);
      for (const row of rows) {
        const identity = this.#identity(shape, row);
        if (taken.get(key.child)?.has(identity)) continue;
        if (key.onDelete !== "SET NULL")
          throw new RowBundleError(
            "ROW_BUNDLE_BLOCKED",
            `${key.child} still refers to ${key.parent}; register how it is deleted`,
          );
        const previous = detached.get(`${key.child}\u0000${identity}`);
        detached.set(`${key.child}\u0000${identity}`, {
          table: key.child,
          key: Object.fromEntries(shape.key.map((column) => [column, row[column] ?? null])),
          columns: {
            ...previous?.columns,
            ...Object.fromEntries(key.from.map((column) => [column, row[column] ?? null])),
          },
        });
      }
    }
    return {
      tables: this.#parentsFirst([...taken.keys()]).map((table) => ({
        table,
        rows: [...(taken.get(table)?.values() ?? [])],
      })),
      detached: [...detached.values()],
    };
  }

  pointingAt(
    table: string,
    column: string,
    values: readonly string[],
  ): readonly DetachedReference[] {
    const { key } = this.#shape(table);
    return this.#rows(table, `${quoted(column)} IN (SELECT value FROM json_each(?))`, [
      JSON.stringify(values),
    ]).map((row) => ({
      table,
      key: Object.fromEntries(key.map((name) => [name, row[name] ?? null])),
      columns: { [column]: row[column] ?? null },
    }));
  }

  remove(bundle: RowBundle): void {
    for (const { table, rows } of [...bundle.tables].reverse()) {
      const shape = this.#shape(table);
      const remove = this.#database.prepare(
        `DELETE FROM ${quoted(table)} WHERE ${shape.key.map((column) => `${quoted(column)} IS ?`).join(" AND ")}`,
      );
      for (const row of rows) remove.run(...shape.key.map((column) => bound(row[column] ?? null)));
    }
  }

  restore(deleted: RowBundle): void {
    this.#database.pragma("defer_foreign_keys = ON");
    const present = this.tables;
    const bundle: RowBundle = {
      tables: deleted.tables.filter(({ table }) => present.has(table)),
      detached: deleted.detached.filter(({ table }) => present.has(table)),
    };
    const renumbered = this.#renumbered(bundle);
    const prepared = new Map<string, Database.Statement>();
    const prepare = (sql: string) => {
      const statement = prepared.get(sql) ?? this.#database.prepare(sql);
      prepared.set(sql, statement);
      return statement;
    };
    for (const { table, rows } of bundle.tables) {
      const shape = this.#shape(table);
      for (const original of rows) {
        const row = this.#withNewNumbers(table, original, renumbered);
        const columns = Object.keys(row).filter((column) => shape.columns.includes(column));
        try {
          prepare(
            `INSERT INTO ${quoted(table)} (${columns.map(quoted).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
          ).run(...columns.map((column) => bound(row[column] ?? null)));
        } catch (error) {
          throw new RowBundleError(
            "ROW_BUNDLE_CONFLICT",
            `${table} cannot take its deleted row back: ${error instanceof Error ? error.message : "unknown"}`,
          );
        }
      }
    }
    for (const { table, key, columns: before } of bundle.detached) {
      const columns = this.#withNewNumbers(table, before, renumbered);
      const names = Object.keys(columns);
      prepare(
        `UPDATE ${quoted(table)} SET ${names.map((name) => `${quoted(name)} = ?`).join(", ")}
        WHERE ${Object.keys(key)
          .map((name) => `${quoted(name)} IS ?`)
          .join(" AND ")}`,
      ).run(...Object.values(columns).map(bound), ...Object.values(key).map(bound));
    }
  }

  #renumbered(bundle: RowBundle): ReadonlyMap<string, ReadonlyMap<StoredValue, number>> {
    const changed = new Map<string, Map<StoredValue, number>>();
    for (const { table, rows } of bundle.tables) {
      const shape = this.#shape(table);
      const [key] = shape.key;
      if (!shape.numbered || key === undefined) continue;
      const ids = rows.map((row) => Number(row[key]));
      const taken = this.#database
        .prepare(
          `SELECT ${quoted(key)} FROM ${quoted(table)}
          WHERE ${quoted(key)} IN (SELECT value FROM json_each(?))`,
        )
        .pluck()
        .all(JSON.stringify(ids)) as number[];
      if (taken.length === 0) continue;
      const highest = this.#database
        .prepare(`SELECT max(${quoted(key)}) FROM ${quoted(table)}`)
        .pluck()
        .get() as number;
      let next = Math.max(highest, ...ids);
      const numbers = new Map<StoredValue, number>();
      for (const id of taken) {
        next += 1;
        numbers.set(id, next);
      }
      changed.set(table, numbers);
    }
    return changed;
  }

  #withNewNumbers(
    table: string,
    row: StoredRow,
    renumbered: ReadonlyMap<string, ReadonlyMap<StoredValue, number>>,
  ): StoredRow {
    if (renumbered.size === 0) return row;
    const changed: Record<string, StoredValue> = { ...row };
    const [key] = this.#shape(table).key;
    if (key !== undefined && key in row)
      changed[key] = renumbered.get(table)?.get(row[key] ?? null) ?? row[key] ?? null;
    for (const [parent, numbers] of renumbered)
      for (const { child, from, to } of this.#schema.children.get(parent) ?? []) {
        const [column] = from;
        if (child !== table || column === undefined || from.length > 1) continue;
        if (to[0] !== this.#shape(parent).key[0] || !(column in row)) continue;
        changed[column] = numbers.get(row[column] ?? null) ?? row[column] ?? null;
      }
    return changed;
  }

  #shape(table: string): TableShape {
    const shape = this.#schema.tables.get(table);
    if (shape === undefined) throw new TypeError(`Unknown table ${table}`);
    if (shape.key.length === 0) throw new TypeError(`${table} has no primary key`);
    return shape;
  }

  #identity(shape: TableShape, row: StoredRow): string {
    return JSON.stringify(shape.key.map((column) => row[column] ?? null));
  }

  #rowsUnder(key: ForeignKey, parents: readonly StoredRow[]): readonly StoredRow[] {
    const wanted = parents
      .map((row) => key.to.map((column) => row[column] ?? null))
      .filter((values) => values.every((value) => value !== null));
    if (wanted.length === 0) return [];
    return this.#rows(
      key.child,
      `(${key.from.map(quoted).join(", ")}) IN (
        SELECT ${key.from.map((_, index) => `value ->> ${index}`).join(", ")} FROM json_each(?))`,
      [JSON.stringify(wanted)],
    );
  }

  #rows(table: string, where: string, parameters: readonly unknown[]): readonly StoredRow[] {
    return (
      this.#database
        .prepare(`SELECT * FROM ${quoted(table)} WHERE ${where}`)
        .all(...parameters) as Record<string, unknown>[]
    ).map((row) =>
      Object.fromEntries(Object.entries(row).map(([name, value]) => [name, stored(value)])),
    );
  }

  #parentsFirst(tables: readonly string[]): readonly string[] {
    const wanted = new Set(tables);
    const ordered: string[] = [];
    const visited = new Set<string>();
    const parents = new Map<string, Set<string>>();
    for (const [parent, keys] of this.#schema.children)
      for (const { child } of keys)
        if (child !== parent) parents.set(child, (parents.get(child) ?? new Set()).add(parent));
    const visit = (table: string) => {
      if (visited.has(table)) return;
      visited.add(table);
      for (const parent of parents.get(table) ?? []) visit(parent);
      if (wanted.has(table)) ordered.push(table);
    };
    for (const table of [...tables].sort()) visit(table);
    return ordered;
  }
}
