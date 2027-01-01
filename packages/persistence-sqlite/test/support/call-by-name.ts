import {
  performSqliteOperation,
  type SqliteOperationTable,
} from "../../src/sqlite-operation-table.ts";

export function callByName({ operations }: { readonly operations: SqliteOperationTable }) {
  return {
    execute: (operation: string, payload: unknown): unknown =>
      performSqliteOperation(operations, operation, payload, (code, message) => {
        throw Object.assign(new Error(message), { code });
      }),
  };
}
