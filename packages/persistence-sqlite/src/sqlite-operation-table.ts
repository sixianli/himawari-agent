import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

export type SqliteOperationTable = Readonly<Record<string, (payload: never) => unknown>>;

export type SqliteOperationPayload<
  Table extends SqliteOperationTable,
  Name extends keyof Table,
> = Parameters<Table[Name]> extends [infer Payload, ...unknown[]]
  ? Payload
  : Readonly<Record<string, never>>;

export type SqliteOperationResult<
  Table extends SqliteOperationTable,
  Name extends keyof Table,
> = ReturnType<Table[Name]>;

export function performSqliteOperation(
  table: SqliteOperationTable,
  operation: string,
  payload: unknown,
  fail: SqliteApplicationFailure,
): unknown {
  const perform = Object.hasOwn(table, operation) ? table[operation] : undefined;
  if (!perform) return fail("PORT_INVALID_OPERATION", `Unknown SQLite operation ${operation}`);
  return perform(payload as never);
}

type Together<Tables> = (Tables extends unknown ? (table: Tables) => void : never) extends (
  table: infer All,
) => void
  ? All
  : never;

export function joinSqliteOperations<Tables extends readonly SqliteOperationTable[]>(
  ...tables: Tables
): Together<Tables[number]> {
  const joined: Record<string, SqliteOperationTable[string]> = {};
  for (const table of tables)
    for (const [operation, perform] of Object.entries(table)) {
      if (Object.hasOwn(joined, operation))
        throw new Error(`SQLITE_OPERATION_NAMED_TWICE ${operation}`);
      joined[operation] = perform;
    }
  return joined as Together<Tables[number]>;
}
