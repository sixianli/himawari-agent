import { describe, expect, it } from "vitest";
import {
  BackgroundRoom,
  type BackgroundRoomNotice,
  type RunAtWork,
  retryAfterMs,
} from "../src/production-background-room.js";

const HOUR_MS = 3_600_000;

function run(name: string): RunAtWork {
  return { ownerId: "owner-1", runId: name, threadId: `thread-${name}` };
}

function setup(machine?: (runs: readonly RunAtWork[]) => number | Error) {
  const clock = { nowMs: Date.parse("2026-12-23T15:00:00.000Z") };
  const notices: BackgroundRoomNotice[] = [];
  const failures: unknown[] = [];
  const asked: string[][] = [];
  let changes = 0;
  const room = new BackgroundRoom({
    nowMs: () => clock.nowMs,
    peakWindowMs: HOUR_MS,
    ...(machine
      ? {
          roomForMore: async (runs: readonly RunAtWork[]) => {
            asked.push(runs.map(({ runId }) => runId));
            const answer = machine(runs);
            if (answer instanceof Error) throw answer;
            return answer;
          },
        }
      : {}),
    onChanged: () => {
      changes += 1;
    },
    onNotice: (notice) => notices.push(notice),
    onFailure: (error) => failures.push(error),
  });
  const answered = async (input: { readonly background: number; readonly waiting: number }) => {
    const before = room.more(input);
    await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    return { before, after: room.more(input) };
  };
  return { room, clock, notices, failures, asked, answered, changes: () => changes };
}

function start(room: BackgroundRoom, count: number): void {
  for (let index = 0; index < count; index += 1) room.entered(run(`run-${index}`));
}

const TOO_MANY = { status: 429, retryAfter: null, refusal: null };
const ANSWERED = { status: 200, retryAfter: null, refusal: null };

describe("同时做几件按机器空着的内存现算", () => {
  it("内存还能开 8 台时，等着的 7 件一起做，留一台给主对话", async () => {
    const { room, answered, changes, asked } = setup(() => 8);
    expect(await answered({ background: 0, waiting: 9 })).toEqual({ before: 1, after: 7 });
    expect(changes()).toBe(1);
    start(room, 7);
    expect(room.more({ background: 7, waiting: 2 })).toBe(0);
    expect(asked).toEqual([[]]);
  });

  it("只有一件等着、手上又没有别的，立刻做，不用问机器", () => {
    const { room, asked } = setup(() => 0);
    expect(room.more({ background: 0, waiting: 1 })).toBe(1);
    expect(asked).toEqual([]);
  });

  it("反向：内存一台也开不了时，手上有活就不再加，手上没活也至少做一件", async () => {
    const { room, answered, notices } = setup(() => 0);
    start(room, 1);
    expect(room.more({ background: 1, waiting: 2 })).toBe(0);
    expect(room.shortage()).toBeNull();
    expect(await answered({ background: 1, waiting: 2 })).toEqual({ before: 0, after: 0 });
    expect(room.shortage()).toBe("memory");
    expect(notices).toEqual([
      { reason: "memory", waiting: 2, background: 1, atWork: 1, starting: 0 },
    ]);
    expect(room.more({ background: 0, waiting: 2 })).toBe(1);
  });

  it("有一件做完了或者读数过了 5 秒，就重新问", async () => {
    const { room, clock, answered, asked } = setup((runs) => 3 - runs.length);
    start(room, 2);
    expect(await answered({ background: 2, waiting: 1 })).toEqual({ before: 0, after: 0 });
    room.left(run("run-1"));
    expect(await answered({ background: 1, waiting: 1 })).toEqual({ before: 0, after: 1 });
    clock.nowMs += 4_999;
    expect(room.more({ background: 1, waiting: 1 })).toBe(1);
    expect(asked).toHaveLength(2);
    clock.nowMs += 1;
    await answered({ background: 1, waiting: 1 });
    expect(asked).toEqual([["run-0", "run-1"], ["run-0"], ["run-0"]]);
  });

  it("没配电脑时不受内存限制", () => {
    const { room } = setup();
    expect(room.more({ background: 5, waiting: 40 })).toBeGreaterThanOrEqual(40);
  });

  it("问不到电脑服务时一次只做一件，失败只记一次，恢复后照常", async () => {
    let down = true;
    const { room, clock, answered, notices, failures } = setup(() =>
      down ? new Error("COMPUTER_UNAVAILABLE") : 6,
    );
    start(room, 1);
    expect((await answered({ background: 1, waiting: 3 })).after).toBe(0);
    clock.nowMs += 5_000;
    expect((await answered({ background: 1, waiting: 3 })).after).toBe(0);
    expect(failures).toHaveLength(1);
    down = false;
    clock.nowMs += 5_000;
    expect((await answered({ background: 1, waiting: 3 })).after).toBe(5);
    expect(notices.map(({ reason }) => reason)).toEqual(["computers_unavailable", null]);
  });
});

describe("同时做几件按模型额度现算", () => {
  it("没被模型方拒绝过就不限；说太多了就减到一半，做成一次加一点", () => {
    const { room, notices } = setup();
    start(room, 8);
    room.modelAnswered(TOO_MANY);
    room.modelAnswered(TOO_MANY);
    expect(room.more({ background: 8, waiting: 1 })).toBe(0);
    expect(notices).toEqual([
      { reason: "model", waiting: 1, background: 8, atWork: 8, starting: 0 },
    ]);
    for (let index = 7; index >= 2; index -= 1) room.left(run(`run-${index}`));
    expect(room.more({ background: 2, waiting: 5 })).toBe(1);
    for (let requests = 0; requests < 8; requests += 1) room.modelAnswered(ANSWERED);
    expect(room.more({ background: 2, waiting: 5 })).toBe(1);
    start(room, 6);
    for (let requests = 0; requests < 40; requests += 1) room.modelAnswered(ANSWERED);
    expect(room.more({ background: 6, waiting: 5 })).toBeGreaterThanOrEqual(2);
  });

  it("模型方说了等多久，就等到那时再加；手上没活时仍做一件", () => {
    const { room, clock } = setup();
    start(room, 1);
    for (let index = 1; index < 8; index += 1) room.entered(run(`run-${index}`));
    room.modelAnswered({ ...TOO_MANY, retryAfter: "30" });
    for (let index = 7; index >= 1; index -= 1) room.left(run(`run-${index}`));
    expect(room.more({ background: 1, waiting: 4 })).toBe(0);
    expect(room.more({ background: 0, waiting: 4 })).toBe(1);
    clock.nowMs += 30_000;
    expect(room.more({ background: 1, waiting: 4 })).toBe(2);
  });

  it("反向：别的错误不算额度不够", () => {
    const { room } = setup();
    start(room, 4);
    for (const status of [400, 401, 403, 500, 503])
      room.modelAnswered({ status, retryAfter: "60", refusal: null });
    expect(room.more({ background: 4, waiting: 9 })).toBeGreaterThanOrEqual(9);
  });

  it("反向：额度用完、换别的模型接着做时，不照它写的时间让后台一直等", () => {
    const { room } = setup();
    start(room, 4);
    room.modelAnswered({
      status: 429,
      retryAfter: "86400",
      refusal: { reason: "quota_exceeded" },
    });
    expect(room.more({ background: 4, waiting: 9 })).toBeGreaterThanOrEqual(9);
  });

  it("读得懂三种等待时间的写法，读不懂的当没说", () => {
    const now = Date.parse("2026-12-23T15:00:00.000Z");
    expect(retryAfterMs("7", now)).toBe(7_000);
    expect(retryAfterMs("1500ms", now)).toBe(1_500);
    expect(retryAfterMs("Wed, 23 Dec 2026 15:00:20 GMT", now)).toBe(20_000);
    expect(retryAfterMs("Wed, 23 Dec 2026 14:00:00 GMT", now)).toBe(0);
    expect(retryAfterMs("soon", now)).toBe(0);
    expect(retryAfterMs(null, now)).toBe(0);
  });
});

describe("一段时间里最多同时做过几件", () => {
  it("做完了也记得，过了那段时间才忘", () => {
    const { room, clock } = setup();
    start(room, 6);
    for (let index = 5; index >= 0; index -= 1) room.left(run(`run-${index}`));
    expect(room.mostAtOnce()).toBe(6);
    clock.nowMs += HOUR_MS - 1;
    room.entered(run("late"));
    expect(room.mostAtOnce()).toBe(6);
    clock.nowMs += 1;
    expect(room.mostAtOnce()).toBe(1);
  });
});
