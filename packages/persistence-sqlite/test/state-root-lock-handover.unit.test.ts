import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  acquireStateRootLock,
  SqlitePersistenceError,
  type StateRootLock,
} from "../src/state-root-lock.js";

const HANDOVERS = 2_000;

async function waitForLock(stateRoot: string): Promise<StateRootLock> {
  for (;;) {
    try {
      return await acquireStateRootLock(stateRoot);
    } catch (error) {
      if (!(error instanceof SqlitePersistenceError)) throw error;
    }
  }
}

it("[I-261229-5ik5] lets go of the state root in one step, so a next owner already waiting never makes the release fail or loses its own lock", async () => {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-lock-handover-"));
  try {
    let holder = await acquireStateRootLock(stateRoot);
    const failures: string[] = [];
    for (let handover = 0; handover < HANDOVERS; handover += 1) {
      const next = waitForLock(stateRoot);
      await holder.release().catch((error: NodeJS.ErrnoException) => {
        failures.push(error.code ?? error.message);
      });
      holder = await next;
    }
    await holder.release();
    expect(failures).toEqual([]);
    expect(await readdir(stateRoot)).toEqual([]);
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
