import type { JudgmentAnswer, JudgmentAsk } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { ProductionSentAway, type ProductionSentAwayOptions } from "../src/production-sent-away.js";

const threadId = "thread" as never;

function judged(
  answer: () => Promise<JudgmentAnswer>,
  { settings = true }: { readonly settings?: boolean } = {},
) {
  const asked: (JudgmentAsk & { readonly data: unknown })[] = [];
  const failures: unknown[] = [];
  const said = ["名古屋热不热", "最高 31 度", "（内部）", "知道了", "那明天呢", "明天有雨"];
  const sentAway = new ProductionSentAway({
    ownerId: "owner",
    agentId: "agent",
    threads: {
      read: async () => ({ messageWatermark: said.length }),
      listMessages: async () =>
        said.map((text, at) => ({
          sequence: at + 1,
          status: "committed",
          internal: text.startsWith("（内部"),
          role: at % 2 === 0 ? "owner" : "agent",
          contentRef: text,
          dataClassification: "private",
        })),
    },
    payloads: { get: async (ref: string) => ref },
    protector: {
      unprotect: async ({ payload }: { payload: string }) => new TextEncoder().encode(payload),
    },
    judge: {
      settings: () =>
        settings ? { modelRef: "judge", minConfidence: 900, timeoutMs: 4_000 } : undefined,
      judge: async (ask: (typeof asked)[number]) => {
        asked.push(ask);
        return answer();
      },
    },
    onFailure: (error: unknown) => failures.push(error),
  } as unknown as ProductionSentAwayOptions);
  const ask = (text: string, signal = new AbortController().signal) =>
    sentAway.judge({ threadId, text }, signal);
  return { ask, asked, failures };
}

describe("叫它走，交给判断模型认", () => {
  it("[ADR-0439-D2] 有把握是叫它走才算，连着最近四句一起问", async () => {
    const { ask, asked } = judged(async () => ({ choice: "leaves", confidence: 950 }));
    expect(await ask("好吧退下")).toBe(true);
    expect(asked).toMatchObject([
      {
        kind: "sentAway",
        choices: ["leaves", "stays"],
        data: {
          said: "好吧退下",
          before: [
            { who: "himawari", text: "最高 31 度" },
            { who: "himawari", text: "知道了" },
            { who: "user", text: "那明天呢" },
            { who: "himawari", text: "明天有雨" },
          ],
        },
      },
    ]);
  });

  it("[ADR-0439-D2] 反向：说不是、没把握、没答上来、没配这道判断、话里像有密码，都不挂", async () => {
    expect(await judged(async () => ({ choice: "stays", confidence: 990 })).ask("嗯")).toBe(false);
    expect(await judged(async () => ({ choice: "leaves", confidence: 899 })).ask("行")).toBe(false);
    const broken = judged(async () => Promise.reject(new Error("JUDGE_TIMEOUT")));
    expect(await broken.ask("退下")).toBe(false);
    expect(broken.failures).toHaveLength(1);
    const unset = judged(async () => ({ choice: "leaves", confidence: 990 }), { settings: false });
    expect(await unset.ask("退下")).toBe(false);
    expect(unset.asked).toEqual([]);
    const secret = judged(async () => ({ choice: "leaves", confidence: 990 }));
    expect(await secret.ask("密码是 hunter2xyz，拜拜")).toBe(false);
    expect(secret.asked).toEqual([]);
  });

  it("[ADR-0439-D2] 你接着说了、那次不要了：不算没办成", async () => {
    const stopped = new AbortController();
    const { ask, failures } = judged(async () => {
      stopped.abort();
      throw new Error("aborted");
    });
    expect(await ask("退下", stopped.signal)).toBe(false);
    expect(failures).toEqual([]);
  });
});
