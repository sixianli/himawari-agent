import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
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

async function markOwner(change: Record<string, unknown>): Promise<void> {
  const directory = path.join(stateRoot, ".himawari-state-root.lock");
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, "owner.json");
  const before = await readFile(file, "utf8").catch(() => "{}");
  await writeFile(file, JSON.stringify({ ...JSON.parse(before), ...change }));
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

  it("starts after a kill even when another program now has the same process number", async () => {
    await kill((await anotherProcess()).child);
    await markOwner({ pid: process.pid });
    await (await acquireStateRootLock(stateRoot)).release();
  });

  it("starts after a kill even when the machine was renamed", async () => {
    await kill((await anotherProcess()).child);
    await markOwner({ host: "the-name-before" });
    await (await acquireStateRootLock(stateRoot)).release();
  });

  it("keeps everyone out while the holder is paused", async () => {
    const { child } = await anotherProcess();
    child.kill("SIGSTOP");
    await markOwner({ pid: 2 ** 22 + 1 });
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

  it("waits for a release from before this lock that is still running, and is seen by it", async () => {
    const before = {
      schemaVersion: 1,
      host: hostname(),
      pid: process.pid,
      token: "before",
      acquiredAt: "2027-01-01T00:00:00.000Z",
    };
    await markOwner(before);
    await expect(acquireStateRootLock(stateRoot)).rejects.toMatchObject(LOCKED);
    await rm(path.join(stateRoot, ".himawari-state-root.lock"), { recursive: true });
    const holder = await acquireStateRootLock(stateRoot);
    const seen = JSON.parse(await readFile(path.join(holder.lockPath, "owner.json"), "utf8"));
    expect(seen).toMatchObject({ schemaVersion: 1, host: hostname(), pid: process.pid });
    await holder.release();
    expect(await readdir(stateRoot)).toEqual([".himawari-writer.lock"]);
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

  it("takes over from a release from before this lock that no longer runs", async () => {
    const gone = spawn(process.execPath, ["-e", ""]);
    await once(gone, "exit");
    await markOwner({
      schemaVersion: 1,
      host: hostname(),
      pid: gone.pid,
      token: "before",
      acquiredAt: "2027-01-01T00:00:00.000Z",
    });
    await (await acquireStateRootLock(stateRoot)).release();
  });
});
