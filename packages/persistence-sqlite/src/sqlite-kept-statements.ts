import type Database from "better-sqlite3";

const STATEMENTS_KEPT = 500;

type Statement = Database.Statement<unknown[], unknown>;
type Shape = "rows" | "firstColumn";

export function keepStatements(database: Database.Database, limit = STATEMENTS_KEPT): void {
  const prepare = database.prepare.bind(database) as (sql: string) => Statement;
  const kept = new Map<string, Statement>();

  const statementFor = (sql: string, shape: Shape): Statement => {
    const key = `${shape}:${sql}`;
    const found = kept.get(key);
    if (found && !found.busy) {
      kept.delete(key);
      kept.set(key, found);
      return found;
    }
    const statement = prepare(sql);
    if (shape === "firstColumn") statement.pluck();
    const { raw, expand, safeIntegers, bind } = statement;
    const ofItsOwn =
      <TArguments extends unknown[]>(
        change: (this: Statement, ...input: TArguments) => Statement,
      ) =>
      (...input: TArguments): Statement =>
        change.apply(prepare(sql), input);
    Object.assign(statement, {
      pluck: (wanted = true) => statementFor(sql, wanted ? "firstColumn" : "rows"),
      raw: ofItsOwn(raw),
      expand: ofItsOwn(expand),
      safeIntegers: ofItsOwn(safeIntegers),
      bind: ofItsOwn(bind),
    });
    kept.delete(key);
    kept.set(key, statement);
    for (const oldest of kept.keys()) {
      if (kept.size <= limit) break;
      kept.delete(oldest);
    }
    return statement;
  };

  database.prepare = ((sql: string) => statementFor(sql, "rows")) as Database.Database["prepare"];
}
