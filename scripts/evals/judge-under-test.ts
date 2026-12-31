import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type JudgmentKind,
  type JudgmentPort,
  type JudgmentSettings,
  type JudgmentsConfiguration,
  ModelEgress,
} from "@himawari-agent/application";
import { ConfiguredPiModelBindingPort, PiJudge } from "@himawari-agent/runtime-pi";
import {
  budgetedFetch,
  type EvalBudget,
  EvalBudgetExceeded,
  type EvalPrice,
} from "./eval-budget.mjs";
import { notingAsks } from "./exam-asks.mjs";

const PRODUCTION = "scripts/delivery-mode/instances/andy-production.json";
const PLAN = "https://opencode.ai/inference/go/systemone/v1";
const TRIED_AT = process.env["EVAL_JUDGE_BASE_URL"] ?? PLAN;
const STAND_IN = "http://127.0.0.1/v1";
const API_KEY = process.env["EVAL_JUDGE_API_KEY"]?.trim() || "proxy-injected";
const CONTEXT_WINDOW = 200_000;
const MOST_ANSWER_TOKENS = 4_096;
const BETWEEN_REQUESTS_MS = 200;
const REFUSAL_CHARACTERS = 300;
const QUOTA_REFUSAL = 429;
const THRESHOLDS = [0, 700, 800, 900, 950];

export interface JudgmentUnderTest {
  readonly judge: JudgmentPort;
  readonly settings: JudgmentSettings;
  readonly overBudget: () => boolean;
  readonly refused: () => readonly string[];
  readonly failWhenOverBudget: () => void;
  readonly described: () => Record<string, unknown>;
}

function settingsUnderTest(kind: JudgmentKind, asInProduction: boolean): JudgmentSettings {
  const { configTargets } = JSON.parse(readFileSync(PRODUCTION, "utf8")) as {
    readonly configTargets: { readonly judgments: JudgmentsConfiguration };
  };
  const production = configTargets.judgments[kind];
  const tried = asInProduction
    ? {}
    : (JSON.parse(process.env["EVAL_JUDGMENT"] || "{}") as Partial<JudgmentSettings>);
  const model = asInProduction ? undefined : process.env["EVAL_JUDGE_MODEL"];
  const { modelRef, minConfidence, timeoutMs } = {
    ...production,
    ...tried,
    ...(model ? { modelRef: `magpie:jev/${model}` } : {}),
  };
  if (modelRef === undefined || minConfidence === undefined || timeoutMs === undefined)
    throw new Error(`EVAL_JUDGMENT_NOT_CONFIGURED ${kind}`);
  return { modelRef, minConfidence, timeoutMs };
}

interface Spending {
  readonly plan: string;
  readonly budget: EvalBudget;
  readonly price: EvalPrice;
  readonly waits: number[];
  readonly unanswered: string[];
  readonly refused: string[];
  nextAt: number;
  over?: EvalBudgetExceeded;
}

function planFetch(spending: Spending): typeof fetch {
  const { budget, price, waits, unanswered } = spending;
  return async (input, init) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    body.model = body.model.slice(body.model.lastIndexOf("/") + 1);
    const now = performance.now();
    const started = Math.max(now, spending.nextAt);
    spending.nextAt = started + (notingAsks() ? 0 : BETWEEN_REQUESTS_MS);
    await sleep(started - now);
    const response = await budgetedFetch(
      budget,
      String(input).replace(STAND_IN, spending.plan),
      { ...init, body: JSON.stringify(body) },
      { price, maxOutputTokens: MOST_ANSWER_TOKENS },
    ).catch((error: Error) => {
      if (error instanceof EvalBudgetExceeded) spending.over = error;
      throw error;
    });
    if (response.ok) waits.push(Math.round(performance.now() - started));
    else
      unanswered.push(
        `${response.status} ${(await response.clone().text()).slice(0, REFUSAL_CHARACTERS)}`,
      );
    return response;
  };
}

export function judgeUnderTest(
  kinds: readonly JudgmentKind[],
  budgetAt: (price: EvalPrice) => EvalBudget,
  inProduction?: { readonly price: EvalPrice },
): JudgmentUnderTest {
  const judgments = Object.fromEntries(
    kinds.map((kind) => [kind, settingsUnderTest(kind, inProduction !== undefined)]),
  ) as JudgmentsConfiguration;
  const refs = new Set(Object.values(judgments).map(({ modelRef }) => modelRef));
  const [modelRef] = refs;
  if (refs.size !== 1 || modelRef === undefined) throw new Error("EVAL_ONE_MODEL_AT_A_TIME");
  const model = modelRef.slice(modelRef.lastIndexOf("/") + 1);
  const price =
    inProduction?.price ??
    (JSON.parse(process.env["EVAL_JUDGE_MODEL_COST"] ?? "null") as EvalPrice | null);
  if (price === null) throw new Error("EVAL_JUDGE_MODEL_COST_REQUIRED");
  const budget = budgetAt(price);
  const spending: Spending = {
    plan: inProduction ? PLAN : TRIED_AT,
    budget,
    price,
    waits: [],
    unanswered: [],
    refused: [],
    nextAt: 0,
  };
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [
      {
        ref: modelRef,
        routingClass: "primary",
        priority: 1,
        provider: "magpie",
        model,
        version: "v1",
        name: model,
        api: "openai-completions",
        baseUrl: STAND_IN,
        reasoning: false,
        input: ["text"],
        cost: price,
        contextWindow: CONTEXT_WINDOW,
        maxTokens: MOST_ANSWER_TOKENS,
        capabilities: ["text"],
        disclosure: "external_remote",
        secretRequirement: {
          secretRef: "eval",
          secretVersion: "v1",
          purpose: "model-provider-auth",
        },
      },
    ],
    secretSource: { productionSuitable: true, resolve: async () => API_KEY },
  });
  const settings = judgments[kinds[0] as JudgmentKind] as JudgmentSettings;
  return {
    settings,
    overBudget: () => spending.over !== undefined,
    refused: () => spending.refused,
    failWhenOverBudget: () => {
      if (spending.over) throw spending.over;
    },
    judge: new PiJudge({
      models,
      egress: new ModelEgress({
        key: async () => new Uint8Array(32),
        sign: (key, message) => Uint8Array.from([...key, ...new TextEncoder().encode(message)]),
      }),
      judgments,
      fetch: planFetch(spending),
      onOutcome: (_kind, failure) => {
        if (!failure) return;
        spending.unanswered.push(failure.message);
        if (failure.httpStatus === QUOTA_REFUSAL) spending.refused.push(failure.message);
      },
    }),
    described: () => {
      const sorted = spending.waits.toSorted((left, right) => left - right);
      return {
        ...settings,
        model,
        spentUsd: budget.spentUsd,
        medianMs: sorted[Math.floor(sorted.length * 0.5)] ?? null,
        p95Ms: sorted[Math.floor(sorted.length * 0.95)] ?? null,
        unanswered: spending.unanswered,
        ...(spending.over ? { stoppedEarly: spending.over.message } : {}),
      };
    },
  };
}

export function failWhenRefused(refused: readonly string[]) {
  if (refused.length > 0)
    throw new Error(
      `EVAL_VOID_REFUSED 有 ${refused.length} 问因为限流或额度用完没答（${refused[0]}），这场作废，不留成绩`,
    );
}

export function passedAtEachThreshold<Outcome extends { readonly id: string }>(
  outcomes: readonly Outcome[],
  confidenceOfAPass: (outcome: Outcome) => number | null,
  shouldPass: (outcome: Outcome) => boolean,
) {
  const good = outcomes.filter(shouldPass);
  const bad = outcomes.filter((outcome) => !shouldPass(outcome));
  return THRESHOLDS.map((threshold) => {
    const passes = (outcome: Outcome) => {
      const confidence = confidenceOfAPass(outcome);
      return confidence !== null && confidence >= threshold;
    };
    const wronglyPassed = bad.filter(passes);
    return {
      threshold,
      wronglyPassed: `${wronglyPassed.length}/${bad.length}`,
      wronglyPassedIds: [...new Set(wronglyPassed.map(({ id }) => id))],
      rightlyPassed: `${good.filter(passes).length}/${good.length}`,
    };
  });
}
