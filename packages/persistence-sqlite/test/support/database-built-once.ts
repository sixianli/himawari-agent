import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll } from "vitest";
import { openQualifiedDatabase, type SqliteDatabase } from "../../src/index.ts";
import { copyMigratedDatabase } from "./migrated-database.ts";

export interface DatabaseWorkspace {
  readonly directory: string;
  readonly database: SqliteDatabase;
}

export interface DatabaseCopy<T> extends DatabaseWorkspace {
  readonly built: T;
}

async function workspace(name: string): Promise<string> {
  return await mkdtemp(path.join(tmpdir(), `himawari-${name}-`));
}

function databaseFile(directory: string): string {
  return path.join(directory, "product.sqlite");
}

type Build<T> = (template: DatabaseWorkspace) => Promise<T>;
type OpenCopy<T> = () => Promise<DatabaseCopy<T>>;

function builtOnce<T>(
  name: string,
  startFrom: (databasePath: string) => Promise<void>,
  build: Build<T>,
): OpenCopy<T> {
  const copies: string[] = [];
  let template: { readonly directory: string; readonly built: T } | undefined;

  beforeAll(async () => {
    const directory = await workspace(`${name}-template`);
    await startFrom(databaseFile(directory));
    const database = openQualifiedDatabase(databaseFile(directory));
    try {
      template = { directory, built: await build({ directory, database }) };
      database.pragma("wal_checkpoint(TRUNCATE)");
    } finally {
      database.close();
    }
  }, 30_000);
  afterEach(async () => {
    await Promise.all(copies.splice(0).map((directory) => rm(directory, { recursive: true })));
  });
  afterAll(async () => {
    if (template) await rm(template.directory, { recursive: true });
  });

  return async () => {
    if (!template) throw new Error(`DATABASE_TEMPLATE_NOT_BUILT: ${name}`);
    const directory = await workspace(name);
    copies.push(directory);
    await copyFile(databaseFile(template.directory), databaseFile(directory));
    return {
      directory,
      database: openQualifiedDatabase(databaseFile(directory)),
      built: template.built,
    };
  };
}

export function databaseBuiltOnce<T>(name: string, build: Build<T>): OpenCopy<T> {
  return builtOnce(name, async () => undefined, build);
}

export function migratedDatabaseBuiltOnce<T>(name: string, seed: Build<T>): OpenCopy<T> {
  return builtOnce(name, copyMigratedDatabase, seed);
}
