import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { expect, it } from "vitest";
import {
  acquireStateRootLock,
  SqlitePersistenceError,
  type StateRootLock,
} from "../src/state-root-lock.js";

const RELEASES = 300;

const WAITING_NEXT_OWNER = `
const { mkdirSync, renameSync, writeFileSync } = require("node:fs");
const { parentPort } = require("node:worker_threads");
parentPort.on("message", ({ candidate, lockPath }) => {
  mkdirSync(candidate);
  writeFileSync(candidate + "/owner.json", "{}");
  parentPort.postMessage("waiting");
  for (;;) {
    try {
      renameSync(candidate, lockPath);
      break;
    } catch (error) {
      if (error.code !== "EEXIST" && error.code !== "ENOTEMPTY") throw error;
    }
  }
  parentPort.postMessage("owns");
});
`;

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

it("[I-261229-5ik5] lets go of the state root in one step, so a next owner that never stops trying cannot make the release fail", async () => {
  await inStateRoot(async (stateRoot) => {
    const nextOwner = new Worker(WAITING_NEXT_OWNER, { eval: true });
    const failures: string[] = [];
    try {
      for (let release = 0; release < RELEASES; release += 1) {
        const holder = await acquireStateRootLock(stateRoot);
        const waiting = once(nextOwner, "message");
        nextOwner.postMessage({
          candidate: path.join(stateRoot, `next-${release}`),
          lockPath: holder.lockPath,
        });
        await waiting;
        const owns = once(nextOwner, "message");
        await holder.release().catch((error: NodeJS.ErrnoException) => {
          failures.push(error.code ?? error.message);
        });
        await owns;
        expect(await readdir(holder.lockPath)).toEqual(["owner.json"]);
        await rm(holder.lockPath, { recursive: true });
      }
    } finally {
      await nextOwner.terminate();
    }
    expect(failures).toEqual([]);
  });
}, 30_000);

it("[I-261229-5ik5] hands the state root from one owner to the next again and again and leaves nothing behind", async () => {
  await inStateRoot(async (stateRoot) => {
    let holder = await acquireStateRootLock(stateRoot);
    for (let handover = 0; handover < 20; handover += 1) {
      const next = waitForLock(stateRoot);
      await holder.release();
      holder = await next;
    }
    await holder.release();
    expect(await readdir(stateRoot)).toEqual([".himawari-writer.lock"]);
  });
}, 30_000);
