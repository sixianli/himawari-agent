import type BetterSqlite3 from "better-sqlite3";

type Database = InstanceType<typeof BetterSqlite3>;

interface ColumnShape {
  readonly tableName: string;
  readonly columnName: string;
  readonly type: string;
  readonly required: number;
  readonly defaultValue: string | null;
  readonly primaryKey: number;
  readonly hidden: number;
}

interface UniqueKeyRow {
  readonly tableName: string;
  readonly columnNames: string;
  readonly sql: string | null;
}

interface UniqueKeyShape {
  readonly tableName: string;
  readonly columnNames: readonly string[];
}

export interface SchemaShape {
  readonly tables: ReadonlyMap<string, ReadonlyMap<string, ColumnShape>>;
  readonly uniqueKeys: ReadonlyMap<string, UniqueKeyShape>;
}

export interface SourceText {
  readonly name: string;
  readonly text: string;
}

const NAME = "[a-z][a-z0-9_]*";
const RETIRED_NAME = new RegExp(
  `^(?<table>${NAME})(?:\\.(?<column>${NAME})|\\((?<key>${NAME}(?:,${NAME})*)\\))?$`,
  "u",
);

export function isRetiredName(value: unknown): value is string {
  return typeof value === "string" && RETIRED_NAME.test(value);
}

function sortedNames(names: readonly string[]): string {
  return [...names].sort().join(",");
}

export function readSchemaShape(database: Database): SchemaShape {
  const columns = database
    .prepare(
      `SELECT tables.name AS tableName, columns.name AS columnName, upper(columns.type) AS type, columns."notnull" AS required,
        columns.dflt_value AS defaultValue, columns.pk AS primaryKey, columns.hidden AS hidden
       FROM sqlite_schema AS tables JOIN pragma_table_xinfo(tables.name) AS columns
       WHERE tables.type = 'table' AND tables.name NOT LIKE 'sqlite_%'`,
    )
    .all() as ColumnShape[];
  const tables = new Map<string, Map<string, ColumnShape>>();
  for (const column of columns) {
    const table = tables.get(column.tableName) ?? new Map<string, ColumnShape>();
    table.set(column.columnName, column);
    tables.set(column.tableName, table);
  }
  const uniqueKeys = database
    .prepare(
      `WITH definitions AS MATERIALIZED (SELECT name, sql FROM sqlite_schema WHERE type = 'index')
       SELECT tables.name AS tableName,
        (SELECT group_concat(name) FROM (SELECT name FROM pragma_index_info(indexes.name) ORDER BY name)) AS columnNames,
        definitions.sql AS sql
       FROM sqlite_schema AS tables JOIN pragma_index_list(tables.name) AS indexes
       LEFT JOIN definitions ON definitions.name = indexes.name
       WHERE tables.type = 'table' AND tables.name NOT LIKE 'sqlite_%' AND indexes."unique" = 1`,
    )
    .all() as UniqueKeyRow[];
  return {
    tables,
    uniqueKeys: new Map(
      uniqueKeys.map(({ tableName, columnNames, sql }) => {
        const condition = sql
          ?.replace(/\s+/gu, " ")
          .split(/ WHERE /iu)
          .slice(1)
          .join(" WHERE ");
        return [
          `${tableName}(${columnNames}) ${condition ?? ""}`.trim(),
          { tableName, columnNames: (columnNames ?? "").split(",") },
        ];
      }),
    ),
  };
}

function mustBeWritten(column: ColumnShape): boolean {
  return column.required === 1 && column.defaultValue === null && column.hidden === 0;
}

export function olderReleaseBreaks(
  before: SchemaShape,
  after: SchemaShape,
  retires: readonly string[] = [],
): readonly string[] {
  const retired = new Set(
    retires.map((name) => {
      const parts = RETIRED_NAME.exec(name)?.groups;
      return parts?.["key"] ? `${parts["table"]}(${sortedNames(parts["key"].split(","))})` : name;
    }),
  );
  const breaks: string[] = [];
  for (const [uniqueKey, { tableName, columnNames }] of before.uniqueKeys)
    if (
      !after.uniqueKeys.has(uniqueKey) &&
      after.tables.has(tableName) &&
      !retired.has(`${tableName}(${sortedNames(columnNames)})`) &&
      !columnNames.some((column) => retired.has(`${tableName}.${column}`))
    )
      breaks.push(`unique key ${uniqueKey} is gone`);
  for (const [tableName, oldColumns] of before.tables) {
    const newColumns = after.tables.get(tableName);
    if (!newColumns) {
      if (!retired.has(tableName)) breaks.push(`table ${tableName} is gone`);
      continue;
    }
    for (const [columnName, old] of oldColumns) {
      const name = `${tableName}.${columnName}`;
      const next = newColumns.get(columnName);
      if (!next) {
        if (!retired.has(name)) breaks.push(`column ${name} is gone`);
      } else if (
        next.type !== old.type ||
        next.primaryKey !== old.primaryKey ||
        next.hidden !== old.hidden
      )
        breaks.push(`column ${name} is a different column`);
      else if (next.required > old.required || (mustBeWritten(next) && !mustBeWritten(old)))
        breaks.push(`column ${name} must now be written`);
    }
    for (const [columnName, next] of newColumns)
      if (!oldColumns.has(columnName) && (next.primaryKey > 0 || mustBeWritten(next)))
        breaks.push(`new column ${tableName}.${columnName} must be written`);
  }
  return breaks;
}

export function retiredButStillThere(
  before: SchemaShape,
  after: SchemaShape,
  retires: readonly string[],
): readonly string[] {
  const keys = (shape: SchemaShape) =>
    new Set(
      [...shape.uniqueKeys.values()].map(
        ({ tableName, columnNames }) => `${tableName}(${sortedNames(columnNames)})`,
      ),
    );
  const present = (shape: SchemaShape, name: string) => {
    const parts = RETIRED_NAME.exec(name)?.groups;
    const table = parts?.["table"] ?? "";
    if (parts?.["key"]) return keys(shape).has(`${table}(${sortedNames(parts["key"].split(","))})`);
    if (parts?.["column"]) return shape.tables.get(table)?.has(parts["column"]) === true;
    return shape.tables.has(table);
  };
  return retires.filter((name) => !present(before, name) || present(after, name));
}

const DESCRIBES_THE_SCHEMA =
  /persistence-sqlite\/(?:src|dist)\/(?:migrations\/|migration-engine\.|schema-catalog\.|chat-deletion\/chat-content-registry\.)/u;

function mentions(text: string, name: string): boolean {
  return new RegExp(`\\b${name}\\b`, "u").test(text);
}

function conflictTargets(text: string): ReadonlySet<string> {
  return new Set(
    [...text.matchAll(/\bON\s+CONFLICT\s*\(([^)]*)\)/giu)].map((match) =>
      sortedNames((match[1] as string).split(",").map((column) => column.trim())),
    ),
  );
}

export function retiredNamesInUse(
  retires: readonly string[],
  sources: Iterable<SourceText>,
): readonly { readonly retired: string; readonly source: string }[] {
  const names = retires.map((retired) => ({
    retired,
    ...(RETIRED_NAME.exec(retired)?.groups as {
      readonly table: string;
      readonly column?: string;
      readonly key?: string;
    }),
  }));
  const found: { retired: string; source: string }[] = [];
  if (names.length === 0) return found;
  for (const { name: source, text } of sources) {
    if (DESCRIBES_THE_SCHEMA.test(source)) continue;
    for (const { retired, table, column, key } of names) {
      if (!mentions(text, table)) continue;
      if (column && !mentions(text, column)) continue;
      if (key && !conflictTargets(text).has(sortedNames(key.split(",")))) continue;
      found.push({ retired, source });
    }
  }
  return found;
}
