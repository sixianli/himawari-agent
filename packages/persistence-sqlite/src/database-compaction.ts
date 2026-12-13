import { statfsSync } from "node:fs";
import path from "node:path";
import { openQualifiedDatabase } from "./migration-engine.js";

const AUTO_VACUUM_MODES = ["none", "full", "incremental"] as const;
const SPACE_FACTOR = 2.2;
const FREE_SHARE_WORTH_REWRITING = 0.25;

export interface DatabasePages {
  readonly pageSize: number;
  readonly pageCount: number;
  readonly freePages: number;
  readonly autoVacuum: (typeof AUTO_VACUUM_MODES)[number];
  readonly fileBytes: number;
  readonly liveBytes: number;
}

export interface DatabaseCompactionResult {
  readonly compacted: boolean;
  readonly reason:
    | "switch-to-incremental"
    | "free-pages"
    | "not-needed"
    | "disk-space"
    | "rowids-would-change";
  readonly renumberedTables: readonly string[];
  readonly before: DatabasePages;
  readonly after: DatabasePages;
  readonly requiredFreeBytes: number;
  readonly availableBytes: number;
  readonly durationMs: number;
}

function pages(database: ReturnType<typeof openQualifiedDatabase>): DatabasePages {
  const number = (pragma: string) => Number(database.pragma(pragma, { simple: true }));
  const pageSize = number("page_size");
  const pageCount = number("page_count");
  const freePages = number("freelist_count");
  const autoVacuum = AUTO_VACUUM_MODES[number("auto_vacuum")];
  if (!autoVacuum) throw new Error("DATABASE_AUTO_VACUUM_UNKNOWN");
  return {
    pageSize,
    pageCount,
    freePages,
    autoVacuum,
    fileBytes: pageSize * pageCount,
    liveBytes: pageSize * (pageCount - freePages),
  };
}

function freeBytesOf(directory: string): number {
  const disk = statfsSync(directory);
  return disk.bavail * disk.bsize;
}

function tablesVacuumRenumbers(database: ReturnType<typeof openQualifiedDatabase>): string[] {
  const tables = database
    .prepare(
      `SELECT name FROM sqlite_schema
      WHERE type = 'table' AND rootpage > 0 AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
      ORDER BY name`,
    )
    .pluck()
    .all() as string[];
  return tables.filter((table) => {
    const list = database.prepare("SELECT * FROM pragma_table_list WHERE name = ?").get(table) as
      | { wr: number }
      | undefined;
    if (!list || list.wr === 1) return false;
    const indexes = Number(
      database.prepare("SELECT count(*) FROM pragma_index_list(?)").pluck().get(table),
    );
    const keys = database
      .prepare("SELECT type FROM pragma_table_info(?) WHERE pk > 0")
      .pluck()
      .all(table) as string[];
    const integerKey = keys.length === 1 && keys[0]?.toUpperCase() === "INTEGER";
    if (indexes > 0 || integerKey) return false;
    return (
      database.prepare(`SELECT 1 FROM "${table.replaceAll('"', '""')}" LIMIT 1`).get() !== undefined
    );
  });
}

export function compactProductDatabase(
  databasePath: string,
  options: { readonly freeBytes?: (directory: string) => number } = {},
): DatabaseCompactionResult {
  const startedAt = performance.now();
  const database = openQualifiedDatabase(databasePath);
  try {
    const before = pages(database);
    const reason =
      before.autoVacuum !== "incremental"
        ? "switch-to-incremental"
        : before.freePages >= before.pageCount * FREE_SHARE_WORTH_REWRITING
          ? "free-pages"
          : "not-needed";
    const availableBytes = (options.freeBytes ?? freeBytesOf)(
      path.dirname(path.resolve(databasePath)),
    );
    const requiredFreeBytes = Math.ceil(before.liveBytes * SPACE_FACTOR);
    const renumberedTables = tablesVacuumRenumbers(database);
    const finish = (compacted: boolean, why: DatabaseCompactionResult["reason"]) =>
      Object.freeze({
        compacted,
        reason: why,
        renumberedTables,
        before,
        after: pages(database),
        requiredFreeBytes,
        availableBytes,
        durationMs: Math.round(performance.now() - startedAt),
      });
    if (reason === "not-needed") return finish(false, reason);
    if (renumberedTables.length > 0) return finish(false, "rowids-would-change");
    if (availableBytes < requiredFreeBytes) return finish(false, "disk-space");
    database.pragma("auto_vacuum = INCREMENTAL");
    database.exec("VACUUM");
    database.pragma("wal_checkpoint(TRUNCATE)");
    if (database.pragma("quick_check", { simple: true }) !== "ok")
      throw new Error("DATABASE_COMPACTION_INTEGRITY_FAILED");
    return finish(true, reason);
  } finally {
    database.close();
  }
}
