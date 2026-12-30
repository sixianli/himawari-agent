import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProductionDeviceActionFiles } from "../src/production-device-action-files.js";

const KEPT_MS = 60_000;
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "device-action-files-"));
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(directory, { recursive: true, force: true });
});

function files(now: () => number) {
  return new ProductionDeviceActionFiles({
    directory,
    action: async () => ({ deviceId: "phone", state: "delivered" }) as never,
    handedOver: async () => undefined,
    keptMilliseconds: () => KEPT_MS,
    now,
  });
}

const sheet = {
  scope: { ownerId: "owner" },
  deviceId: "phone",
  actionId: "dact_1",
  part: "sheet",
  name: "sheet.jpg",
  bytes: 3,
  sha256: "0".repeat(64),
} as unknown as Parameters<ProductionDeviceActionFiles["begin"]>[0];

it("没人取走的小图到期自己清掉，不等下一次传图；[reverse] 没到期的留着", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let ahead = 0;
  await files(() => Date.now() + ahead).begin(sheet);
  expect(await readdir(directory)).not.toEqual([]);
  vi.advanceTimersByTime(KEPT_MS);
  expect(await readdir(directory)).not.toEqual([]);
  ahead = KEPT_MS * 2;
  vi.advanceTimersByTime(KEPT_MS);
  vi.useRealTimers();
  await vi.waitFor(async () => expect(await readdir(directory)).toEqual([]));
});

it("服务启动时清掉上次留下的过期小图", async () => {
  const left = path.join(directory, `${"a".repeat(40)}.part`);
  await writeFile(left, "left behind");
  await utimes(left, new Date(0), new Date(0));
  files(Date.now).clearAbandoned();
  await vi.waitFor(async () => expect(await readdir(directory)).toEqual([]));
});
