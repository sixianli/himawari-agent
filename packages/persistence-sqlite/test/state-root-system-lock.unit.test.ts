import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SqliteProductStateRepository } from "../src/product-state-repository.js";
import { SqliteExecutionContext } from "../src/sqlite-execution-context.js";
import { acquireStateRootLock, SQLITE_PERSISTENCE_ERROR_CODES } from "../src/state-root-lock.js";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const SOURCE = fileURLToPath(new URL("../src/state-root-lock.ts", import.meta.url));
const HOLDER = `
const { acquireStateRootLock } = await import(process.argv[1]);
try {
  await acquireStateRootLock(process.argv[2]);
  process.stdout.write("held");
} catch (error) {
  process.stdout.write(error.code);
}
setInterval(() => {}, 1000);
`;
const LOCKED = { code: SQLITE_PERSISTENCE_ERROR_CODES.STATE_ROOT_LOCKED };

let stateRoot: string;
let children: ChildProcess[];

async function anotherProcess(): Promise<{ child: ChildProcess; said: string }> {
  const child = spawn(
    process.execPath,
    ["--no-warnings", "--input-type=module", "-e", HOLDER, SOURCE, stateRoot],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  children.push(child);
  const [said] = await once(child.stdout as NodeJS.ReadableStream, "data");
  return { child, said: String(said) };
}

function nobodyElseHasTheDatabaseOpen(): boolean {
  const database = new Database(path.join(stateRoot, "product.sqlite"), { timeout: 0 });
  try {
    database.pragma("journal_mode = DELETE");
    return true;
  } catch {
    return false;
  } finally {
    database.close();
  }
}

async function kill(child: ChildProcess): Promise<void> {
  const gone = once(child, "exit");
  child.kill("SIGKILL");
  await gone;
}

async function leftByAVersionFromBefore(): Promise<void> {
  const directory = path.join(stateRoot, ".himawari-state-root.lock");
  await mkdir(directory);
  await writeFile(
    path.join(directory, "owner.json"),
    JSON.stringify({
      schemaVersion: 1,
      host: "the-name-before",
      pid: process.pid,
      token: "before",
    }),
  );
}

describe("[ADR-0448] the operating system holds the lock on the state root", () => {
  beforeEach(async () => {
    children = [];
    stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-system-lock-"));
  });

  afterEach(async () => {
    await Promise.all(
      children
        .filter((child) => child.exitCode === null && child.signalCode === null)
        .map((child) => kill(child)),
    );
    await rm(stateRoot, { recursive: true, force: true });
  });

  it("lets the next process in as soon as the one before it was killed", async () => {
    const { child, said } = await anotherProcess();
    expect(said).toBe("held");
    await expect(acquireStateRootLock(stateRoot)).rejects.toMatchObject(LOCKED);
    await kill(child);
    await (await acquireStateRootLock(stateRoot)).release();
  });

  it("starts although a version from before left word of a running process on a machine by another name", async () => {
    await leftByAVersionFromBefore();
    await (await acquireStateRootLock(stateRoot)).release();
  });

  it("keeps everyone out while the holder is paused", async () => {
    const { child } = await anotherProcess();
    child.kill("SIGSTOP");
    await expect(acquireStateRootLock(stateRoot)).rejects.toMatchObject(LOCKED);
  });

  it("gives the state root to one of several processes that start together", async () => {
    const started = await Promise.all(Array.from({ length: 4 }, () => anotherProcess()));
    expect(started.map(({ said }) => said).sort()).toEqual([
      SQLITE_PERSISTENCE_ERROR_CODES.STATE_ROOT_LOCKED,
      SQLITE_PERSISTENCE_ERROR_CODES.STATE_ROOT_LOCKED,
      SQLITE_PERSISTENCE_ERROR_CODES.STATE_ROOT_LOCKED,
      "held",
    ]);
  });

  it("does not open the lock again when the same process asks for it twice", async () => {
    const holder = await acquireStateRootLock(stateRoot);
    await expect(acquireStateRootLock(stateRoot)).rejects.toMatchObject(LOCKED);
    expect((await anotherProcess()).said).toBe(SQLITE_PERSISTENCE_ERROR_CODES.STATE_ROOT_LOCKED);
    await holder.release();
  });

  it("lets go of the state root only after every connection to the database is closed, even when one refuses to close", async () => {
    await copyMigratedDatabase(path.join(stateRoot, "product.sqlite"));
    const repository = await SqliteProductStateRepository.open({ stateRoot });
    expect(nobodyElseHasTheDatabaseOpen()).toBe(false);
    const request = SqliteExecutionContext.prototype.request;
    let refusals = 0;
    const asked = vi
      .spyOn(SqliteExecutionContext.prototype, "request")
      .mockImplementation(function (this: SqliteExecutionContext, operation, payload) {
        if (operation === "close" && refusals++ === 0)
          return Promise.reject(new Error("CLOSE_REFUSED"));
        return request.call(this, operation, payload) as never;
      });
    try {
      await expect(repository.close()).rejects.toThrow("CLOSE_REFUSED");
    } finally {
      asked.mockRestore();
    }
    expect(nobodyElseHasTheDatabaseOpen()).toBe(true);
    await (await acquireStateRootLock(stateRoot)).release();
  });
});
