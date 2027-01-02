import { migratedColumns, withoutComments } from "./analyze.mjs";

const NAME = '"?([a-z_][a-z0-9_]*)"?';

function topLevel(text, separator) {
  const parts = [""];
  let depth = 0;
  for (const [token] of text.matchAll(/'(?:[^']|'')*'|"[^"]*"|[\s\S]/g)) {
    if (token === "(") depth += 1;
    if (token === ")") depth -= 1;
    if (token === separator && depth === 0) parts.push("");
    else parts[parts.length - 1] += token;
  }
  return parts.map((part) => part.replace(/\s+/g, " ").trim()).filter(Boolean);
}

function statements(sql) {
  const joined = [];
  let trigger = null;
  for (const part of topLevel(withoutComments(sql), ";")) {
    if (trigger === null && /^CREATE (?:TEMP(?:ORARY)? )?TRIGGER\b/i.test(part)) trigger = part;
    else if (trigger === null) joined.push(part);
    else if (/^END$/i.test(part)) trigger = null;
  }
  return joined;
}

function wholeCopy(statement) {
  const saved = new RegExp(
    `^CREATE TEMP(?:ORARY)? TABLE ${NAME} AS SELECT rowid AS saved_rowid, ?\\* FROM ${NAME}$`,
    "i",
  ).exec(statement);
  if (saved) return { into: saved[1], from: saved[2], columns: null };
  const moved = new RegExp(
    `^INSERT INTO ${NAME} ?\\(([^()]*)\\) ?SELECT ([^()]*?) FROM ${NAME}$`,
    "i",
  ).exec(statement);
  if (!moved) return null;
  const [written, read] = [moved[2], moved[3]].map((list) => topLevel(list, ","));
  if (written[0] !== "rowid" || !["rowid", "saved_rowid"].includes(read[0])) return null;
  if (written.slice(1).join() !== read.slice(1).join()) return null;
  return { into: moved[1], from: moved[4], columns: written.slice(1) };
}

function target(statement) {
  const named = new RegExp(
    `^(?:ALTER TABLE|DROP TABLE(?: IF EXISTS)?|UPDATE(?: OR [A-Z]+)?|DELETE FROM|(?:INSERT|REPLACE)(?: OR [A-Z]+)? INTO) ${NAME}`,
    "i",
  ).exec(statement);
  return named?.[1];
}

function onlyAddedColumns(statement, added) {
  const assigned = /^UPDATE \S+ SET (.*)$/i.exec(statement)?.[1];
  if (!assigned) return false;
  const names = topLevel(assigned, ",").map(
    (part) => /^"?([a-z_][a-z0-9_]*)"? ?=/i.exec(part)?.[1],
  );
  return names.every((name) => added.has(name));
}

function problemsOf(entry, tables, columnsAround) {
  const problems = [];
  const copies = new Map();
  const gone = new Set();
  const added = new Map(tables.map((table) => [table, new Set()]));
  const refuse = (table, statement) =>
    problems.push(
      `HISTORY_ROWS_TOUCHED ${entry.file} ${table}: ${statement.slice(0, 120)} -- the deploy compares every row of this table before and after the migration; add or drop columns, fill only columns this file adds, or rebuild it with every rowid kept (see 20270102014711_service_start_details_optional.sql)`,
    );
  const restored = (table, columns, statement) => {
    const { before, after } = columnsAround(table);
    const lost = before.filter((name) => after.includes(name) && !columns?.includes(name));
    if (columns !== null && lost.length > 0) refuse(table, `${statement} leaves out ${lost}`);
    gone.delete(table);
  };
  for (const statement of statements(entry.sql)) {
    const table = target(statement);
    const copy = wholeCopy(statement);
    if (copy && tables.includes(copy.from)) {
      copies.set(copy.into, { of: copy.from, columns: copy.columns });
      continue;
    }
    if (copy && gone.has(copy.into) && copies.get(copy.from)?.of === copy.into) {
      restored(copy.into, copy.columns, statement);
      continue;
    }
    const renamed = new RegExp(`^ALTER TABLE ${NAME} RENAME TO ${NAME}$`, "i").exec(statement);
    if (renamed && gone.has(renamed[2]) && copies.get(renamed[1])?.of === renamed[2]) {
      restored(renamed[2], copies.get(renamed[1]).columns, statement);
      continue;
    }
    if (copies.has(table) && !/^DROP TABLE/i.test(statement)) copies.delete(table);
    if (!tables.includes(table)) continue;
    const column = new RegExp(`^ALTER TABLE \\S+ (ADD|DROP)(?: COLUMN)? ${NAME}`, "i").exec(
      statement,
    );
    if (column) {
      if (/^add$/i.test(column[1])) added.get(table).add(column[2]);
    } else if (
      /^DROP TABLE/i.test(statement) &&
      [...copies.values()].some(({ of }) => of === table)
    )
      gone.add(table);
    else if (!onlyAddedColumns(statement, added.get(table))) refuse(table, statement);
  }
  for (const table of gone) refuse(table, "its rows are not put back");
  return problems;
}

export function historyRowProblems({ base, added, tables }) {
  return added.flatMap((entry, index) =>
    problemsOf(entry, tables, (table) =>
      migratedColumns([...base, ...added.slice(0, index)], entry, table),
    ),
  );
}
