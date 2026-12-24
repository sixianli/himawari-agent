import { readFileSync } from "node:fs";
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

const PRODUCTION = "scripts/delivery-mode/instances/andy-production.json";
const ANTHROPIC = process.env["EVAL_BASE_URL"] ?? "https://api.anthropic.com/v1";
const STAND_IN = "http://127.0.0.1/v1";
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const CONTEXT_WINDOW = 200_000;
const MAXIMUM_OUTPUT_TOKENS = 32_768;
const THRESHOLDS = [0, 700, 800, 900, 950];

export interface JudgmentUnderTest {
  readonly judge: JudgmentPort;
  readonly settings: JudgmentSettings;
  readonly overBudget: () => boolean;
  readonly failWhenOverBudget: () => void;
  readonly described: () => Record<string, unknown>;
}

function settingsUnderTest(kind: JudgmentKind): JudgmentSettings {
  const { configTargets } = JSON.parse(readFileSync(PRODUCTION, "utf8")) as {
    readonly configTargets: { readonly judgments: JudgmentsConfiguration };
  };
  const production = configTargets.judgments[kind];
  const tried = JSON.parse(process.env["EVAL_JUDGMENT"] || "{}") as Partial<JudgmentSettings>;
  const model = process.env["EVAL_MODEL"];
  const settings: Partial<JudgmentSettings> = {
    ...production,
    ...tried,
    ...(model ? { modelRef: `magpie:claude-2/${model}` } : {}),
  };
  const { modelRef, reasonFirst, minConfidence, timeoutMs } = settings;
  if (
    modelRef === undefined ||
    reasonFirst === undefined ||
    minConfidence === undefined ||
    timeoutMs === undefined
  )
    throw new Error(`EVAL_JUDGMENT_NOT_CONFIGURED ${kind}`);
  return { modelRef, reasonFirst, minConfidence, timeoutMs };
}

interface Spending {
  readonly budget: EvalBudget;
  readonly price: EvalPrice;
  readonly waits: number[];
  over?: EvalBudgetExceeded;
}

interface AskedBody {
  thinking?: { type?: string };
  system?: string | readonly Readonly<Record<string, unknown>>[];
}

function payForTheQuestionOnce({ system }: AskedBody): NonNullable<AskedBody["system"]> {
  const blocks = typeof system === "string" ? [{ type: "text", text: system }] : (system ?? []);
  return blocks.map((block, index) =>
    index === blocks.length - 1 ? { ...block, cache_control: { type: "ephemeral" } } : block,
  );
}

function anthropicFetch(spending: Spending): typeof fetch {
  const { budget, price, waits } = spending;
  let thinkingOff = "disabled";
  return async (input, init) => {
    const send = async (off: string) => {
      const body = JSON.parse(String(init?.body)) as AskedBody;
      body.system = payForTheQuestionOnce(body);
      if (body.thinking?.type === "disabled") body.thinking = { type: off };
      const started = performance.now();
      const response = await budgetedFetch(
        budget,
        String(input).replace(STAND_IN, ANTHROPIC),
        { ...init, body: JSON.stringify(body) },
        { price },
      ).catch((error: Error) => {
        if (error instanceof EvalBudgetExceeded) spending.over = error;
        throw error;
      });
      if (response.ok) waits.push(Math.round(performance.now() - started));
      return response;
    };
    const tried = thinkingOff;
    const first = await send(tried);
    if (tried !== "disabled" || first.status !== 400) return first;
    if (!/thinking/u.test(await first.clone().text())) return first;
    thinkingOff = "between_tools";
    return send(thinkingOff);
  };
}

export function claudeJudge(
  kinds: readonly JudgmentKind[],
  budgetAt: (price: EvalPrice) => EvalBudget,
): JudgmentUnderTest {
  const judgments = Object.fromEntries(
    kinds.map((kind) => [kind, settingsUnderTest(kind)]),
  ) as JudgmentsConfiguration;
  const refs = new Set(Object.values(judgments).map(({ modelRef }) => modelRef));
  const [modelRef] = refs;
  if (refs.size !== 1 || modelRef === undefined) throw new Error("EVAL_ONE_MODEL_AT_A_TIME");
  const model = modelRef.slice(modelRef.lastIndexOf("/") + 1);
  const price = JSON.parse(process.env["EVAL_MODEL_COST"] ?? "null") as EvalPrice | null;
  if (price === null) throw new Error("EVAL_MODEL_COST_REQUIRED");
  const budget = budgetAt(price);
  const spending: Spending = { budget, price, waits: [] };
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
        nativeApi: "anthropic-messages",
        baseUrl: STAND_IN,
        reasoning: true,
        thinkingLevels: ["low", "medium", "high"],
        input: ["text"],
        cost: price,
        contextWindow: CONTEXT_WINDOW,
        maxTokens: MAXIMUM_OUTPUT_TOKENS,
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
      fetch: anthropicFetch(spending),
    }),
    described: () => {
      const sorted = spending.waits.toSorted((left, right) => left - right);
      return {
        ...settings,
        model,
        spentUsd: budget.spentUsd,
        medianMs: sorted[Math.floor(sorted.length * 0.5)] ?? null,
        p95Ms: sorted[Math.floor(sorted.length * 0.95)] ?? null,
        ...(spending.over ? { stoppedEarly: spending.over.message } : {}),
      };
    },
  };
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
