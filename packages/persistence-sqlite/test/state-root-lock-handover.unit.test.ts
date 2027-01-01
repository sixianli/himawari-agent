import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  acquireStateRootLock,
  SqlitePersistenceError,
  type StateRootLock,
} from "../src/state-root-lock.js";

async function inStateRoot(run: (stateRoot: string) => Promise<void>): Promise<void> {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-lock-handover-"));
  try {
    await run(stateRoot);
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
}

async function waitForLock(stateRoot: string): Promise<StateRootLock> {
  for (;;) {
    try {
      return await acquireStateRootLock(stateRoot);
    } catch (error) {
      if (!(error instanceof SqlitePersistenceError)) throw error;
    }
  }
}

it("[I-261229-5ik5] hands the state root from one owner to the next again and again and leaves nothing behind", async () => {
  await inStateRoot(async (stateRoot) => {
    let holder = await acquireStateRootLock(stateRoot);
    for (let handover = 0; handover < 300; handover += 1) {
      const next = waitForLock(stateRoot);
      await holder.release();
      holder = await next;
    }
    await holder.release();
    expect(await readdir(stateRoot)).toEqual([".himawari-writer.lock"]);
  });
}, 30_000);
