import { ApplicationPortError, type PortErrorCode } from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, beforeEach, vi } from "vitest";
import { SqliteDurableOperations } from "../../packages/persistence-sqlite/src/sqlite-durable-operations.ts";
import {
  SqliteExecutionContext,
  type SqliteOperationName,
} from "../../packages/persistence-sqlite/src/sqlite-execution-context.ts";

type StartedContext = { context: SqliteExecutionContext; closed: boolean; path: string };

function tracked(started: StartedContext[], context: SqliteExecutionContext, path: string) {
  const entry = { context, closed: false, path };
  started.push(entry);
  const close = context.close.bind(context);
  context.close = async () => {
    entry.closed = true;
    await close();
  };
  return context;
}

function takeWriteLockAtTransactionStart(database: ReturnType<typeof openQualifiedDatabase>) {
  const begin = database.transaction.bind(database);
  database.transaction = ((run: Parameters<typeof begin>[0]) =>
    begin(run).immediate) as typeof database.transaction;
}

export function useSqliteContractExecution(execution: "worker" | "direct") {
  const startWorker = SqliteExecutionContext.start.bind(SqliteExecutionContext);
  const started: StartedContext[] = [];
  beforeEach((context) => {
    context.onTestFinished(async () => {
      const open = started.splice(0).filter((entry) => !entry.closed);
      const closing = await Promise.allSettled(open.map((entry) => entry.context.close()));
      if (open.length === 0) return;
      const paths = [...new Set(open.map((entry) => entry.path))].join(", ");
      const closeErrors = closing.flatMap((result) =>
        result.status === "rejected" ? [String(result.reason)] : [],
      );
      throw new Error(
        `SQLITE_CONTEXT_NOT_CLOSED ${open.length} SQLite execution context(s) were still open after the test and its afterEach hooks (${paths}); close every repository or store the test opened before its temporary directory is removed${closeErrors.length > 0 ? `; closing them afterwards failed: ${closeErrors.join("; ")}` : ""}`,
      );
    });
    if (execution !== "direct") {
      vi.spyOn(SqliteExecutionContext, "start").mockImplementation(async (configuration) =>
        tracked(started, await startWorker(configuration), configuration.databasePath),
      );
      return;
    }
    vi.spyOn(SqliteExecutionContext, "start").mockImplementation(async (configuration) => {
      if (configuration.qualification || configuration.minimumFreeBytes !== 0) {
        throw new Error("Direct SQL contracts do not model Worker or disk qualifications");
      }
      const database = openQualifiedDatabase(configuration.databasePath);
      takeWriteLockAtTransactionStart(database);
      let worker: Promise<SqliteExecutionContext> | undefined;
      const inWorker = new Set<Promise<undefined>>();
      const workerOwned = new Set([
        "readScopedState",
        "read",
        "listPending",
        "markPublished",
        "findCommandResult",
        "findCommandCommit",
        "commit",
        "authority.claim",
        "authority.current",
        "authority.renew",
        "authority.release",
        "deployment.read",
        "deployment.save",
        "deployment.assertCurrent",
        "status",
        "checkpoint",
      ]);
      const operations = new SqliteDurableOperations(
        database,
        (code, message, details) => {
          throw new ApplicationPortError(code as PortErrorCode, message, details);
        },
        () => undefined,
        "javascript",
        configuration.proactiveSources,
      );
      return tracked(
        started,
        {
          async request(operation: string, payload: unknown) {
            if (workerOwned.has(operation)) {
              worker ??= startWorker(configuration);
              const answer = worker.then((context) =>
                context.request(operation as SqliteOperationName, payload as never),
              );
              const settled = answer.then(
                () => undefined,
                () => undefined,
              );
              inWorker.add(settled);
              void settled.then(() => inWorker.delete(settled));
              return answer;
            }
            while (inWorker.size > 0) await Promise.all(inWorker);
            if (operation === "recovery.run") {
              const input = payload as {
                scope: Parameters<SqliteDurableOperations["recoverStartupWithAuthority"]>[0];
                now: string;
              };
              return operations.recoverStartupWithAuthority(input.scope, input.now);
            }
            return operations.execute(operation, payload);
          },
          async close() {
            try {
              database.close();
            } finally {
              await (await worker)?.close();
            }
          },
        } as unknown as SqliteExecutionContext,
        configuration.databasePath,
      );
    });
  });
  afterEach(() => vi.restoreAllMocks());
}
