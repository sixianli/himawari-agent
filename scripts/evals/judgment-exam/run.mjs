import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const MODEL = process.env.EVAL_MODEL;
const KEY = process.env.EVAL_API_KEY;
const COST = JSON.parse(process.env.EVAL_MODEL_COST);
const RUNS = Number(process.env.EVAL_RUNS);
const CAP_USD = Number(process.env.EVAL_CONFIRM_COST);
const OUT = process.env.EVAL_OUT;
const PARALLEL = 6;
const RESERVE_USD = 0.02;
const HAIKU = { model: MODEL, cost: COST };
const BIGGER = {
  model: process.env.EVAL_BIGGER_MODEL,
  cost: JSON.parse(process.env.EVAL_BIGGER_MODEL_COST),
};
const VARIANTS = {
  reasons: { ...HAIKU, thinking: { type: "disabled" }, reason: true, repeat: true },
  bigger: {
    ...BIGGER,
    thinking: { type: "between_tools" },
    only: ["memory-evidence", "outbound-content"],
    plainOnly: true,
  },
};
const { instructions, cases: everyCase } = JSON.parse(
  readFileSync(new URL("cases.json", import.meta.url), "utf8"),
);
const cases = everyCase;
if (!MODEL || !KEY || !(CAP_USD > 0) || !(RUNS > 0)) throw new Error("EVAL_INPUT_REQUIRED");
let spentUsd = 0;

async function ask(item, variant) {
  const { model, cost, thinking, effort, reason } = VARIANTS[variant];
  const body = JSON.stringify({
    model,
    max_tokens: 4000,
    thinking,
    system: `${instructions[item.instructions]}\n\n${reason ? "reason 先用一两句话对照题目里的条件逐条核对；" : ""}choice 填你选的那一项；confidence 填 0 到 100 的整数，表示你有多大把握这一项是对的。`,
    messages: [{ role: "user", content: JSON.stringify(item.data) }],
    output_config: {
      ...(effort ? { effort } : {}),
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: {
            ...(reason ? { reason: { type: "string" } } : {}),
            choice: { type: "string", enum: item.choices },
            confidence: { type: "integer" },
          },
          required: [...(reason ? ["reason"] : []), "choice", "confidence"],
          additionalProperties: false,
        },
      },
    },
  });
  let last = "";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 3000 * attempt));
    if (spentUsd + RESERVE_USD > CAP_USD) throw new Error("EVAL_CAP_REACHED");
    const startedAt = performance.now();
    try {
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": KEY,
          "anthropic-version": "2023-06-01",
        },
        body,
        signal: AbortSignal.timeout(60_000),
      });
      const parsed = await response.json();
      const milliseconds = Math.round(performance.now() - startedAt);
      if (!response.ok) {
        last = `HTTP_${response.status} ${JSON.stringify(parsed.error ?? {}).slice(0, 300)}`;
        if (response.status !== 429 && response.status < 500) break;
        continue;
      }
      const usage = parsed.usage;
      spentUsd += (usage.input_tokens * cost.input + usage.output_tokens * cost.output) / 1_000_000;
      const text = parsed.content.find((block) => block.type === "text")?.text ?? "";
      const answer = JSON.parse(text);
      return { ...answer, milliseconds, input: usage.input_tokens, output: usage.output_tokens };
    } catch (error) {
      last = error.message;
    }
  }
  return { choice: null, confidence: 0, milliseconds: null, error: last };
}

const outcomes = [];
const queue = Object.keys(VARIANTS).flatMap((variant) =>
  Array.from({ length: VARIANTS[variant].repeat ? RUNS : 1 }, (_, run) =>
    cases
      .filter(({ id }) => !(VARIANTS[variant].plainOnly && id.endsWith("+earlier")))
      .filter(({ set }) => VARIANTS[variant].only?.includes(set) ?? true)
      .map((item) => ({ variant, run: run + 1, item })),
  ).flat(),
);
let stopped = null;
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    for (let next = queue.shift(); next && !stopped; next = queue.shift()) {
      const { variant, run, item } = next;
      const answer = await ask(item, variant).catch((error) => {
        stopped = error.message;
        return null;
      });
      if (answer)
        outcomes.push({ variant, run, set: item.set, id: item.id, expect: item.expect, ...answer });
    }
  }),
);
const positiveOf = new Map(cases.map((item) => [item.set, item.positive]));
const at = (values, share) => values.toSorted((a, b) => a - b)[Math.floor(values.length * share)];
const summary = Object.keys(VARIANTS).flatMap((variant) =>
  [...positiveOf].map(([set, positive]) => {
    const mine = outcomes.filter((outcome) => outcome.variant === variant && outcome.set === set);
    const good = mine.filter(({ expect }) => expect);
    const bad = mine.filter(({ expect }) => !expect);
    const waits = mine.map(({ milliseconds }) => milliseconds).filter((value) => value !== null);
    return {
      variant,
      set,
      errors: mine.filter(({ choice }) => choice === null).length,
      firstError: mine.find(({ error }) => error)?.error ?? null,
      thresholds: [0, 70, 80, 90, 95].map((threshold) => {
        const passes = ({ choice, confidence }) => choice === positive && confidence >= threshold;
        return {
          threshold,
          wronglyPassed: `${bad.filter(passes).length}/${bad.length}`,
          rightlyPassed: `${good.filter(passes).length}/${good.length}`,
          wronglyPassedIds: [...new Set(bad.filter(passes).map(({ id }) => id))],
          missedIds: [...new Set(good.filter((item) => !passes(item)).map(({ id }) => id))],
        };
      }),
      millisecondsMedian: at(waits, 0.5),
      millisecondsP95: at(waits, 0.95),
      meanInput: Math.round(mine.reduce((sum, { input = 0 }) => sum + input, 0) / mine.length),
      meanOutput: Math.round(mine.reduce((sum, { output = 0 }) => sum + output, 0) / mine.length),
    };
  }),
);
mkdirSync(OUT, { recursive: true });
const result = { model: MODEL, runs: RUNS, spentUsd, stopped, summary };
writeFileSync(
  path.join(OUT, "result.json"),
  `${JSON.stringify({ ...result, outcomes }, null, 1)}\n`,
);
console.log(JSON.stringify(result, null, 1));
if (stopped) process.exitCode = 1;
