import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Api, getSupportedThinkingLevels, type Model } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import {
  judgeWatchedView,
  ModelEgress,
  type ViewWatch,
  wordsForWhatWentWrong,
} from "@himawari-agent/application";
import { VIEW_WATCH_CONFIRM } from "@himawari-agent/prompt-catalog";
import {
  boundPictureModel,
  ConfiguredPiModelBindingPort,
  PiPictureGlance,
} from "@himawari-agent/runtime-pi";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { budgetedFetch, createEvalBudget, type EvalPrice } from "./eval-budget.mjs";
import { failWhenRefused, judgeUnderTest } from "./judge-under-test.ts";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";
import { secondsOfPictures } from "./view-watch-clips.mjs";
import {
  CAUGHT_AT_LEAST,
  type ClipCalls,
  callsIn,
  clipPassed,
  scoreClip,
  summarize,
  summarizeCalls,
} from "./view-watch-score.mjs";

const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",") ?? ["exam"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/view-watch";
const PARALLEL = 1;
const CONFIRM_MODEL = process.env["EVAL_MODEL"] ?? "";
const CONFIRM_COST = JSON.parse(process.env["EVAL_MODEL_COST"] ?? "null") as EvalPrice | null;
const CONFIRM_KEY = process.env["EVAL_PLAN_API_KEY"]?.trim() || "proxy-injected";
const EARLIER_SECONDS = 3;
const CONFIRM_TOKENS = 2_000;
const CONFIRM_TIMEOUT_MS = 15_000;
const STAND_IN = "http://127.0.0.1/v1";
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

const JUDGE_COST = JSON.parse(process.env["EVAL_JUDGE_MODEL_COST"] ?? "null") as EvalPrice;
const budget = createEvalBudget({ capUsd: CAP_USD, price: JUDGE_COST });
const tested = judgeUnderTest(["viewWatch"], () => budget);

const confirmErrors: string[] = [];

async function mainModel(): Promise<PiPictureGlance> {
  const offered = (getBuiltinModels("opencode-go") as readonly Model<Api>[]).find(
    ({ id }) => id === CONFIRM_MODEL,
  );
  if (!offered?.input.includes("image") || CONFIRM_COST === null)
    throw new Error(`VIEW_WATCH_MAIN_MODEL_CANNOT_SEE ${CONFIRM_MODEL}`);
  const price = CONFIRM_COST;
  const ref = `magpie:${offered.id}`;
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [
      {
        ref,
        routingClass: "primary",
        priority: 1,
        provider: "magpie",
        model: offered.id,
        version: "eval",
        name: offered.id,
        api: "openai-completions",
        baseUrl: STAND_IN,
        reasoning: true,
        thinkingLevels: getSupportedThinkingLevels(offered),
        input: ["text", "image"],
        cost: price,
        contextWindow: offered.contextWindow,
        maxTokens: CONFIRM_TOKENS,
        capabilities: ["text"],
        disclosure: "external_remote",
        secretRequirement: {
          secretRef: "eval",
          secretVersion: "v1",
          purpose: "model-provider-auth",
        },
      },
    ],
    secretSource: { productionSuitable: true, resolve: async () => CONFIRM_KEY },
  });
  return new PiPictureGlance({
    egress: new ModelEgress({
      key: async () => new Uint8Array(32),
      sign: (key, message) => Uint8Array.from([...key, ...new TextEncoder().encode(message)]),
    }),
    model: boundPictureModel(await models.resolve(ref)),
    prompt: VIEW_WATCH_CONFIRM.text,
    maxOutputTokens: CONFIRM_TOKENS,
    timeoutMs: CONFIRM_TIMEOUT_MS,
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("x-opencode-session", "himawari-view-watch-eval");
      const response = await budgetedFetch(
        budget,
        String(input).replace(STAND_IN, offered.baseUrl),
        { ...init, headers, body: String(init?.body) },
        { price, maxOutputTokens: CONFIRM_TOKENS },
      );
      if (!response.ok)
        confirmErrors.push(`${response.status} ${(await response.clone().text()).slice(0, 300)}`);
      return response;
    },
  });
}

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
    const shown = new Map<string, Awaited<ReturnType<typeof secondsOfPictures>>>();
    const queue: (() => Promise<void>)[] = [];
    for (const item of chosen) {
      const seconds = await secondsOfPictures(item, source.videos);
      expect(seconds.length, `${item.id} 截出来的画面不够`).toBe(Math.floor(item.seconds));
      const seen: Look[] = [];
      looks.set(item.id, seen);
      shown.set(item.id, seconds);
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
    const judgeUsd = budget.spentUsd;
    const looksAgain = await mainModel();
    const calls: (ClipCalls & { readonly id: string; readonly wrong: boolean })[] = [];
    for (const [index, item] of chosen.entries()) {
      const confirm = async (second: number) => {
        const askedAt = performance.now();
        const looked: string[] = [];
        const words = await wordsForWhatWentWrong(
          {
            look: async (request, signal) => {
              const seen = await looksAgain.look(request, signal);
              looked.push(seen.text);
              return seen;
            },
          },
          item.watch,
          {
            earlier: (shown.get(item.id) ?? [])
              .slice(Math.max(0, second - 1 - EARLIER_SECONDS), second - 1)
              .flatMap((pictures) => pictures.slice(-1)),
            justNow: shown.get(item.id)?.[second - 1] ?? [],
          },
          AbortSignal.timeout(CONFIRM_TIMEOUT_MS),
        ).catch((error: Error) => {
          confirmErrors.push(`${item.id}@${second} ${error.message}`);
          return null;
        });
        return { words, waitMs: Math.round(performance.now() - askedAt), looked };
      };
      const { looks: seen, wrong } = outcomes[index] as (typeof outcomes)[number];
      const called = await callsIn(item, seen, tested.settings.minConfidence, confirm);
      calls.push({ id: item.id, wrong, ...called });
    }
    const called = { ...summarizeCalls(calls), judgeUsd, mainModelUsd: budget.spentUsd - judgeUsd };
    const judged = outcomes.map((outcome, index) => ({
      ...outcome,
      ...(calls[index] as (typeof calls)[number]),
    }));
    const atEachLine = LINES.map((line) => {
      const { caught, falselyFlagged, dangerFlaggedIds } = summarize(
        chosen.map((item) => scoreClip(item, looks.get(item.id) ?? [], line)),
      );
      return { line, caught, falselyFlagged, danger: dangerFlaggedIds.length };
    });
    const told = {
      ...tested.described(),
      chosen: ONLY,
      mainModel: CONFIRM_MODEL,
      summary,
      called,
      confirmErrors,
      atEachLine,
    };
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify({ ...told, outcomes, calls }, null, 2)}\n`,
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
            value: judged.filter(clipPassed).length / judged.length,
            higherIsBetter: true,
          },
          questions: judged.map(({ sha256, ...outcome }) => ({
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
    expect(confirmErrors, "主模型再看一眼时出错").toEqual([]);
    expect(called.falselyCalled, "做对的被叫了").toEqual([]);
    expect(called.calledInTimeShare ?? 0, "做错的没在 3 秒内叫住").toBeGreaterThanOrEqual(
      CAUGHT_AT_LEAST,
    );
  });
});
