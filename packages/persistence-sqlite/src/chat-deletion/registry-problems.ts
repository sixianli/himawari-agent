import type Database from "better-sqlite3";
import type { ChatContentHandling, KeptReason } from "./chat-content-registry.js";

const INTERNAL_TABLE = /^sqlite_|_(?:config|data|docsize|idx|content)$/u;
const WITHOUT_TEXT = new Set<KeptReason>(["ids-and-numbers", "settings", "fixed-lists"]);

export function chatContentRegistryProblems(
  database: Database.Database,
  registry: Readonly<Record<string, ChatContentHandling>>,
): readonly string[] {
  const tables = (
    database
      .prepare(
        "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'virtual')",
      )
      .pluck()
      .all() as string[]
  )
    .filter((name) => !INTERNAL_TABLE.test(name))
    .sort();
  const known = new Set(tables);
  const problems: string[] = [];
  for (const table of Object.keys(registry).sort())
    if (!known.has(table)) problems.push(`${table}: registered but no longer in the database`);
  for (const table of tables) {
    const entry = registry[table];
    if (entry === undefined) {
      problems.push(`${table}: not registered`);
      continue;
    }
    const columns = new Set(
      (
        database.prepare("SELECT name FROM pragma_table_info(?)").pluck().all(table) as string[]
      ).map(String),
    );
    const keys = database.prepare("SELECT * FROM pragma_foreign_key_list(?)").all(table) as {
      table: string;
      from: string;
      on_delete: string;
    }[];
    if (entry.handling === "taken" || entry.handling === "cleared")
      for (const { column, holds, ownerFrom } of entry.found) {
        if (!columns.has(column)) problems.push(`${table}: has no column ${column}`);
        if (ownerFrom === undefined ? !columns.has("owner_id") : holds !== ownerFrom)
          problems.push(`${table}: ${column} does not say whose row it is`);
      }
    if (entry.handling === "cleared") {
      const cleared = Object.keys(entry.columns);
      for (const column of [...cleared, ...entry.stays])
        if (!columns.has(column)) problems.push(`${table}: has no column ${column}`);
      const listed = new Set([...cleared, ...entry.stays]);
      for (const column of columns)
        if (!listed.has(column))
          problems.push(`${table}: ${column} is neither cleared nor listed as staying`);
    }
    if (entry.handling === "dropped")
      for (const column of entry.payloads)
        if (!keys.some((key) => key.from === column && key.table === "payloads"))
          problems.push(`${table}: ${column} does not point at encrypted text`);
    if (
      entry.handling === "follows" &&
      !keys.some((key) => key.table === entry.parent && key.on_delete === "CASCADE")
    )
      problems.push(`${table}: does not cascade from ${entry.parent}`);
    if (entry.handling === "kept" && WITHOUT_TEXT.has(entry.because)) {
      const key = keys.find((candidate) => candidate.table === "payloads");
      if (key)
        problems.push(
          `${table}: ${key.from} points at encrypted text, so it cannot be kept as ${entry.because}`,
        );
    }
  }
  return problems;
}
