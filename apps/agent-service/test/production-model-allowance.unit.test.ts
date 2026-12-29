import { describe, expect, it } from "vitest";
import {
  busiestSpend,
  ModelAllowance,
  type ModelSpend,
} from "../src/production-model-allowance.js";

const NOW = "2026-12-29T00:00:00.000Z";
const HOUR = 3_600_000;
const at = (hours: number) => new Date(Date.parse(NOW) + hours * HOUR).toISOString();
const card = (provider: string, ...windows: object[]) => ({ provider, windows });

const allowance = (
  quotas: unknown,
  elsewhere: readonly ModelSpend[] = [],
  failures: unknown[] = [],
) => {
  const made = new ModelAllowance({
    quotas: async () => {
      if (quotas instanceof Error) throw quotas;
      return { object: "list", data: quotas };
    },
    elsewhere: async () => elsewhere,
    now: () => NOW,
    onFailure: (error) => failures.push(error),
  });
  made.answered({ provider: "opencode-go" });
  return made;
};

describe("给主对话留额度", () => {
  it("[ADR-0414-D10] 剩下的够用户平常用再加项目用：不停；只够用户平常用：停到这份额度恢复", async () => {
    const usual = [{ at: Date.parse(NOW) - 30 * HOUR, micros: 3_000_000 }];
    const holds = { cost: 10 };
    const left = (remaining: number) =>
      allowance([card("opencode-go", { remaining, resetsAt: at(4), holds })], usual).backAt();
    expect(await left(31)).toBeNull();
    expect(await left(30)).toBe(at(4));
  });

  it("几份额度里有一份不够就停到它恢复；都不够停到最晚的；已经过了恢复时间的当作满的", async () => {
    const back = (...remaining: number[]) =>
      allowance([
        card(
          "opencode-go",
          { remaining: remaining[0], resetsAt: at(3) },
          { used: 100 - (remaining[1] as number), resetsAt: at(70) },
          { remaining: 0, resetsAt: at(-1) },
        ),
      ]).backAt();
    expect(await back(80, 80)).toBeNull();
    expect(await back(5, 80)).toBe(at(3));
    expect(await back(5, 5)).toBe(at(70));
  });

  it("有两个账号：还有一个够用就不停；都不够停到先恢复的那个", async () => {
    const back = (one: number, other: number) =>
      allowance([
        card("opencode-go", { remaining: one, resetsAt: at(3) }),
        card("opencode-go", { remaining: other, resetsAt: at(2) }),
      ]).backAt();
    expect(await back(0, 90)).toBeNull();
    expect(await back(0, 0)).toBe(at(2));
  });

  it("反向：别家的额度用完、读不到额度、还不知道是谁在答，都不停项目", async () => {
    const empty = card("claude", { remaining: 0, resetsAt: at(3) });
    expect(await allowance([empty]).backAt()).toBeNull();
    const failures: unknown[] = [];
    expect(await allowance(new Error("DOWN"), [], failures).backAt()).toBeNull();
    expect(failures).toHaveLength(1);
    expect(await allowance({ error: "held" }).backAt()).toBeNull();
    const unheard = new ModelAllowance({
      quotas: async () => ({ data: [card("opencode-go", { remaining: 0, resetsAt: at(3) })] }),
      elsewhere: async () => [],
      now: () => NOW,
      onFailure: () => undefined,
    });
    expect(await unheard.backAt()).toBeNull();
  });

  it("平常用量取最近七天里同样长的一段中用得最多的；比七天长的按天数放大", () => {
    const spends = [0, 1, 2, 50].map((hour) => ({ at: hour * HOUR, micros: 10 }));
    expect(busiestSpend(spends, 2 * HOUR)).toBe(20);
    expect(busiestSpend(spends, 3 * HOUR)).toBe(30);
    expect(busiestSpend(spends, 14 * 24 * HOUR)).toBe(80);
    expect(busiestSpend([], HOUR)).toBe(0);
  });
});
