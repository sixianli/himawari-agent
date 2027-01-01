import { randomUUID } from "node:crypto";
import {
  chmod,
  chown,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import BetterSqlite3 from "better-sqlite3";

export const SQLITE_PERSISTENCE_ERROR_CODES = Object.freeze({
  STATE_ROOT_LOCKED: "SQLITE_STATE_ROOT_LOCKED",
  STATE_ROOT_LOCK_CORRUPT: "SQLITE_STATE_ROOT_LOCK_CORRUPT",
  STATE_ROOT_MOVED_AWAY: "SQLITE_STATE_ROOT_MOVED_AWAY",
  WORKER_EXITED: "SQLITE_WORKER_EXITED",
  WORKER_OPERATION_FAILED: "SQLITE_WORKER_OPERATION_FAILED",
  REPOSITORY_CLOSED: "SQLITE_REPOSITORY_CLOSED",
  REPOSITORY_STANDING_BY: "SQLITE_REPOSITORY_STANDING_BY",
} as const);

export type SqlitePersistenceErrorCode =
  (typeof SQLITE_PERSISTENCE_ERROR_CODES)[keyof typeof SQLITE_PERSISTENCE_ERROR_CODES];

export class SqlitePersistenceError extends Error {
  readonly code: SqlitePersistenceErrorCode;
  readonly details: Readonly<Record<string, string>>;

  constructor(
    code: SqlitePersistenceErrorCode,
    message: string,
    details: Readonly<Record<string, string>> = {},
  ) {
    super(message);
    this.name = "SqlitePersistenceError";
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

const OWNER_DIRECTORY = ".himawari-state-root.lock";
const SYSTEM_LOCK_FILE = ".himawari-writer.lock";
const MOVED_AWAY_FILE = ".himawari-moved-away";
const ATTEMPTS = 4;

type SystemLock = InstanceType<typeof BetterSqlite3>;

interface LockOwner {
  readonly schemaVersion: 1;
  readonly host: string;
  readonly pid: number;
  readonly token: string;
  readonly acquiredAt: string;
  readonly systemLock?: string;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function parseOwner(content: string): LockOwner {
  let candidate: Partial<LockOwner>;
  try {
    candidate = JSON.parse(content) as Partial<LockOwner>;
  } catch {
    throw new SqlitePersistenceError(
      SQLITE_PERSISTENCE_ERROR_CODES.STATE_ROOT_LOCK_CORRUPT,
      "The state-root lock owner record is not valid JSON",
    );
  }
  if (
    candidate.schemaVersion !== 1 ||
    typeof candidate.host !== "string" ||
    typeof candidate.pid !== "number" ||
    !Number.isInteger(candidate.pid) ||
    candidate.pid <= 0 ||
    typeof candidate.token !== "string" ||
    typeof candidate.acquiredAt !== "string"
  ) {
    throw new SqlitePersistenceError(
      SQLITE_PERSISTENCE_ERROR_CODES.STATE_ROOT_LOCK_CORRUPT,
      "The state-root lock owner record is invalid",
    );
  }
  return candidate as LockOwner;
}

function locked(message: string, details: Readonly<Record<string, string>> = {}) {
  return new SqlitePersistenceError(
    SQLITE_PERSISTENCE_ERROR_CODES.STATE_ROOT_LOCKED,
    message,
    details,
  );
}

async function holdSystemLock(stateRoot: string): Promise<SystemLock> {
  const file = path.join(stateRoot, SYSTEM_LOCK_FILE);
  const held = new BetterSqlite3(file, { timeout: 0 });
  try {
    await chmod(file, 0o600);
    if (process.getuid?.() === 0) {
      const { uid, gid } = await stat(stateRoot);
      await chown(file, uid, gid);
    }
    held.exec("BEGIN EXCLUSIVE");
    return held;
  } catch (error) {
    held.close();
    if ((error as { code?: unknown }).code !== "SQLITE_BUSY") throw error;
    throw locked("The state root is already held by a running process");
  }
}

async function refuseWhenMovedAway(stateRoot: string): Promise<void> {
  const mark = await lstat(path.join(stateRoot, MOVED_AWAY_FILE)).catch(() => undefined);
  if (mark)
    throw new SqlitePersistenceError(
      SQLITE_PERSISTENCE_ERROR_CODES.STATE_ROOT_MOVED_AWAY,
      `Himawari moved to another machine; only if it did not, remove ${MOVED_AWAY_FILE}`,
    );
}

async function readOwner(lockPath: string): Promise<LockOwner | undefined> {
  try {
    return parseOwner(await readFile(path.join(lockPath, "owner.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function takeAway(stateRoot: string, lockPath: string, token: string): Promise<void> {
  const leaving = path.join(stateRoot, `.himawari-released-lock-${token}`);
  try {
    await rename(lockPath, leaving);
    await rm(leaving, { recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function showOwner(stateRoot: string, lockPath: string): Promise<LockOwner> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const token = randomUUID();
    const candidatePath = path.join(stateRoot, `.himawari-lock-candidate-${process.pid}-${token}`);
    const owner: LockOwner = Object.freeze({
      schemaVersion: 1,
      host: hostname(),
      pid: process.pid,
      token,
      acquiredAt: new Date().toISOString(),
      systemLock: SYSTEM_LOCK_FILE,
    });
    await mkdir(candidatePath, { mode: 0o700 });
    try {
      await writeFile(path.join(candidatePath, "owner.json"), `${JSON.stringify(owner)}\n`, {
        mode: 0o600,
      });
      await rename(candidatePath, lockPath);
      return owner;
    } catch (error) {
      await rm(candidatePath, { recursive: true });
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "ENOTEMPTY") throw error;
    }
    const current = await readOwner(lockPath);
    if (!current) continue;
    if (!current.systemLock && (current.host !== hostname() || isProcessAlive(current.pid)))
      throw locked("The state root is already owned by a live process", {
        ownerPid: String(current.pid),
        ownerHost: current.host,
      });
    await takeAway(stateRoot, lockPath, current.token);
  }
  throw locked("The state-root lock changed repeatedly during acquisition");
}

export class StateRootLock {
  readonly stateRoot: string;
  readonly lockPath: string;
  private readonly owner: LockOwner;
  private readonly held: SystemLock;

  constructor(stateRoot: string, lockPath: string, owner: LockOwner, held: SystemLock) {
    this.stateRoot = stateRoot;
    this.lockPath = lockPath;
    this.owner = owner;
    this.held = held;
  }

  async markMovedAway(): Promise<void> {
    await writeFile(
      path.join(this.stateRoot, MOVED_AWAY_FILE),
      `${JSON.stringify({ movedAwayAt: new Date().toISOString() })}\n`,
      { mode: 0o600, flush: true },
    );
  }

  async release(): Promise<void> {
    if (!this.held.open) return;
    try {
      const current = await readOwner(this.lockPath);
      if (current?.token === this.owner.token)
        await takeAway(this.stateRoot, this.lockPath, this.owner.token);
    } finally {
      this.held.close();
    }
  }
}

export async function acquireStateRootLock(stateRootInput: string): Promise<StateRootLock> {
  const stateRoot = path.resolve(stateRootInput);
  await mkdir(stateRoot, { recursive: true, mode: 0o700 });
  const lockPath = path.join(stateRoot, OWNER_DIRECTORY);
  const held = await holdSystemLock(stateRoot);
  try {
    await refuseWhenMovedAway(stateRoot);
    return new StateRootLock(stateRoot, lockPath, await showOwner(stateRoot, lockPath), held);
  } catch (error) {
    held.close();
    throw error;
  }
}
