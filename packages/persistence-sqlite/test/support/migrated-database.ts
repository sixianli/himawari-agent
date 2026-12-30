import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { copyFile, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  applyMigrations,
  bundledSchemaFingerprint,
  loadBundledMigrations,
  openQualifiedDatabase,
  type SqliteDatabase,
  sqliteLibraryVersion,
} from "../../src/index.ts";
import { schemaCatalog } from "../../src/schema-catalog.ts";

const MIGRATION_ENGINE = new URL("../../src/migration-engine.ts", import.meta.url);

let template: Promise<string> | undefined;

function templateKey(): string {
  return createHash("sha256")
    .update(`${bundledSchemaFingerprint()}\n${sqliteLibraryVersion()}\n`)
    .update(readFileSync(MIGRATION_ENGINE))
    .digest("hex");
}

type Migrations = Awaited<ReturnType<typeof loadBundledMigrations>>;

export async function buildMigratedTemplate(
  databasePath: string,
  migrations: Migrations,
): Promise<void> {
  const directory = await mkdtemp(path.join(path.dirname(databasePath), "building-"));
  try {
    const draft = path.join(directory, "product.sqlite");
    const database = openQualifiedDatabase(draft);
    try {
      applyMigrations(database, migrations);
      database.pragma("wal_checkpoint(TRUNCATE)");
    } finally {
      database.close();
    }
    for (const name of await readdir(directory))
      if (name.endsWith("-wal") || name.endsWith("-shm"))
        throw new Error(`SQLITE_TEMPLATE_JOURNAL_RESIDUE: ${name}`);
    await rename(draft, databasePath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function sharedTemplate(): Promise<string> {
  const directory = path.join(
    tmpdir(),
    `himawari-sqlite-templates-${process.getuid?.() ?? "shared"}`,
  );
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const databasePath = path.join(directory, `${templateKey()}.sqlite`);
  if (!existsSync(databasePath))
    await buildMigratedTemplate(databasePath, await loadBundledMigrations());
  return databasePath;
}

export function migratedDatabaseTemplate(): Promise<string> {
  template ??= sharedTemplate();
  return template;
}

export async function copyMigratedDatabase(databasePath: string): Promise<void> {
  await copyFile(await migratedDatabaseTemplate(), databasePath);
}

export async function openMigratedDatabase(databasePath: string): Promise<SqliteDatabase> {
  if (!existsSync(databasePath)) await copyMigratedDatabase(databasePath);
  const database = openQualifiedDatabase(databasePath);
  try {
    applyMigrations(database, await loadBundledMigrations());
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

export const RETIRED_TABLES: readonly string[] = schemaCatalog
  .filter(({ lifecycle }) => /a later migration (?:drops|does) it$/u.test(lifecycle))
  .map(({ table }) => table);

export function dropRetiredTables(database: SqliteDatabase): void {
  const triggers = database
    .prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger'")
    .all() as { name: string; sql: string }[];
  for (const { name, sql } of triggers)
    if (RETIRED_TABLES.some((table) => new RegExp(`\\b${table}\\b`, "u").test(sql)))
      database.exec(`DROP TRIGGER ${name}`);
  database.pragma("foreign_keys = OFF");
  for (const table of RETIRED_TABLES) database.exec(`DROP TABLE ${table}`);
  database.pragma("foreign_keys = ON");
}
