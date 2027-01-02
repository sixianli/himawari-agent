import { chmod, chown, lstat, mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import BetterSqlite3 from "better-sqlite3";

export const SQLITE_PERSISTENCE_ERROR_CODES = Object.freeze({
  STATE_ROOT_LOCKED: "SQLITE_STATE_ROOT_LOCKED",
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

const SYSTEM_LOCK_FILE = ".himawari-writer.lock";
const MOVED_AWAY_FILE = ".himawari-moved-away";

type SystemLock = InstanceType<typeof BetterSqlite3>;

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
    throw new SqlitePersistenceError(
      SQLITE_PERSISTENCE_ERROR_CODES.STATE_ROOT_LOCKED,
      "The state root is already held by a running process",
    );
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

export class StateRootLock {
  readonly stateRoot: string;
  private readonly held: SystemLock;

  constructor(stateRoot: string, held: SystemLock) {
    this.stateRoot = stateRoot;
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
    if (this.held.open) this.held.close();
  }
}

export async function acquireStateRootLock(stateRootInput: string): Promise<StateRootLock> {
  const stateRoot = path.resolve(stateRootInput);
  await mkdir(stateRoot, { recursive: true, mode: 0o700 });
  const held = await holdSystemLock(stateRoot);
  try {
    await refuseWhenMovedAway(stateRoot);
    return new StateRootLock(stateRoot, held);
  } catch (error) {
    held.close();
    throw error;
  }
}
