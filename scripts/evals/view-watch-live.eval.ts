import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { judgeWatchedView, type ViewWatch } from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget } from "./eval-budget.mjs";
import { failWhenRefused, judgeUnderTest } from "./judge-under-test.ts";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";
import { secondsOfPictures } from "./view-watch-clips.mjs";
import {
  CAUGHT_AT_LEAST,
  clipPassed,
  FALSELY_FLAGGED_AT_MOST,
  scoreClip,
  summarize,
} from "./view-watch-score.mjs";

const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",") ?? ["exam"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/view-watch";
const PARALLEL = 4;
const LINES = [300, 400, 500, 600, 700, 800, 900];

interface Case {
  readonly id: string;
  readonly split: "exam" | "tune";
  readonly recording: string;
  readonly startSeconds: number;
  readonly seconds: number;
  readonly blank?: boolean;
  readonly watch: ViewWatch;
  readonly mistake?: { readonly earliest: number; readonly clear: number };
}

interface Look {
  readonly second: number;
  readonly waitMs: number;
  readonly watched: number | null;
  readonly danger: number | null;
  readonly error: string | null;
}

const { source, cases } = JSON.parse(
  readFileSync("test/fixtures/view-watch-eval/dataset.json", "utf8"),
) as { source: { videos: string }; cases: Case[] };

const tested = judgeUnderTest(["viewWatch"], (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);

async function lookAt(
  item: Case,
  pictures: Parameters<typeof judgeWatchedView>[2],
): Promise<Omit<Look, "second">> {
  const askedAt = performance.now();
  const waited = () => Math.round(performance.now() - askedAt);
  try {
    const { toSpeakAbout, danger } = await judgeWatchedView(tested.judge, item.watch, pictures);
    return {
      waitMs: waited(),
      watched: toSpeakAbout?.confidence ?? null,
      danger: danger.confidence,
      error: null,
    };
  } catch (error) {
    return { waitMs: waited(), watched: null, danger: null, error: (error as Error).message };
  }
}

describe("view watch live eval", () => {
  it("做错了当场看得出，做对了不乱叫，平常做饭不当成危险", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const chosen = cases.filter(({ id, split }) => ONLY.includes(id) || ONLY.includes(split));
    expect(chosen.length).toBeGreaterThan(0);
    const looks = new Map<string, Look[]>();
    const queue: (() => Promise<void>)[] = [];
    for (const item of chosen) {
      const seconds = await secondsOfPictures(item, source.videos);
      expect(seconds.length, `${item.id} 截出来的画面不够`).toBe(Math.floor(item.seconds));
      const seen: Look[] = [];
      looks.set(item.id, seen);
      for (const [index, pictures] of seconds.entries())
        queue.push(async () => {
          seen.push({ second: index + 1, ...(await lookAt(item, pictures)) });
        });
    }
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let next = queue.shift(); next && !tested.overBudget(); next = queue.shift())
          await next();
      }),
    );
    const outcomes = chosen.map((item) => {
      const inOrder = (looks.get(item.id) ?? []).toSorted((a, b) => a.second - b.second);
      return {
        ...scoreClip(item, inOrder, tested.settings.minConfidence),
        sha256: questionSha256(item),
        error: inOrder.find(({ error }) => error !== null)?.error ?? null,
        looks: inOrder,
      };
    });
    const summary = summarize(outcomes);
    const atEachLine = LINES.map((line) => {
      const { caught, falselyFlagged, dangerFlaggedIds } = summarize(
        chosen.map((item) => scoreClip(item, looks.get(item.id) ?? [], line)),
      );
      return { line, caught, falselyFlagged, danger: dangerFlaggedIds.length };
    });
    const told = { ...tested.described(), chosen: ONLY, summary, atEachLine };
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify({ ...told, outcomes }, null, 2)}\n`,
    );
    console.log(JSON.stringify(told, null, 2));
    failWhenRefused(tested.refused());
    tested.failWhenOverBudget();
    if (process.env["EVAL_RESULT"])
      writeFileSync(
        process.env["EVAL_RESULT"],
        `${JSON.stringify({
          schema: RESULT_SCHEMA,
          metric: {
            name: "pass_rate",
            value: outcomes.filter(clipPassed).length / outcomes.length,
            higherIsBetter: true,
          },
          questions: outcomes.map(({ sha256, ...outcome }) => ({
            id: outcome.id,
            sha256,
            ok: clipPassed(outcome),
          })),
        })}\n`,
      );
    expect(summary.errors, "调用或解析出错").toBe(0);
    expect(summary.dangerFlaggedIds, "平常做饭当成了危险").toEqual([]);
    expect(
      outcomes.filter(({ id, falseFlags }) => id.startsWith("blank-") && falseFlags.length > 0),
      "给的是空白图也说做错了，说明没在看图",
    ).toEqual([]);
    expect(summary.caughtShare ?? 0, "做错的没当场看出来").toBeGreaterThanOrEqual(CAUGHT_AT_LEAST);
    expect(summary.falselyFlaggedShare ?? 0, "做对的也说错").toBeLessThanOrEqual(
      FALSELY_FLAGGED_AT_MOST,
    );
  });
});
