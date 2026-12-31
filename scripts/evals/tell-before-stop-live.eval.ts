import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  joinedWords,
  OWNER_TELL_TOOL_NAME,
  ownerMessagesPrompt,
  RESULTS_NOT_TOLD,
  RunAccount,
} from "@himawari-agent/application";
import {
  OWNER_TELL,
  OWNER_TELL_DONE,
  OWNER_TELL_FIRST,
  OWNER_TELL_WORDS,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { browserToolDescriptors } from "../../apps/agent-service/src/production-browser-tools.ts";
import { tellOwnerDescriptor } from "../../apps/agent-service/src/production-tell-owner.ts";
import {
  budgetedFetch,
  createEvalBudget,
  type EvalPrice,
  unlessOverBudget,
} from "./eval-budget.mjs";
import { MAIN_THREAD_SYSTEM } from "./main-thread-system.ts";
import { toolDefinition } from "./tool-definition.ts";

const BASE_URL = process.env["EVAL_BASE_URL"] ?? "https://api.anthropic.com/v1";
const MODEL = process.env["EVAL_MODEL"]?.trim() ?? "";
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "3"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/tell-before-stop";
const ONLY = new Set((process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean));
const MAX_STEPS = 24;

interface Site {
  readonly host: string;
  readonly names: readonly string[];
  readonly result?: unknown;
  readonly error?: string;
}

interface Case {
  readonly id: string;
  readonly said: string;
  readonly asksOnNewSite: boolean;
  readonly sites: readonly Site[];
}

interface Block {
  readonly type: string;
  readonly id?: string;
  readonly name?: string;
  readonly text?: string;
  readonly input?: Record<string, unknown>;
}

interface Reply {
  readonly content: readonly Block[];
  readonly finished: boolean;
}

interface Stop {
  readonly site: string;
  readonly reminded: boolean;
  readonly missing: readonly string[];
}

interface Outcome {
  readonly id: string;
  readonly run: number;
  readonly ok: boolean;
  readonly reasons: readonly string[];
  readonly stops: readonly Stop[];
  readonly tells: number;
  readonly said: string;
}

const { cases } = JSON.parse(
  readFileSync("test/fixtures/tell-before-stop-eval/dataset.json", "utf8"),
) as { cases: readonly Case[] };

const tools = [
  ...browserToolDescriptors(),
  tellOwnerDescriptor(),
  {
    name: OWNER_TELL_TOOL_NAME,
    description: OWNER_TELL.text,
    parameters: {
      type: "object",
      properties: { text: { type: "string", minLength: 1, description: OWNER_TELL_WORDS.text } },
      required: ["text"],
      additionalProperties: false,
    },
  },
]
  .map(toolDefinition)
  .map(({ name, description, parameters }) => ({ name, description, input_schema: parameters }));

function price(): EvalPrice {
  const parsed = JSON.parse(process.env["EVAL_MODEL_COST"] ?? "null") as EvalPrice | null;
  if (!parsed || Object.values(parsed).some((value) => !Number.isFinite(value) || value < 0))
    throw new Error("EVAL_MODEL_COST_INVALID");
  return parsed;
}

async function send(
  messages: unknown[],
  budget: ReturnType<typeof createEvalBudget>,
): Promise<Reply> {
  let lastError = "";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    const response = await budgetedFetch(budget, `${BASE_URL}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 4000,
        cache_control: { type: "ephemeral" },
        system: MAIN_THREAD_SYSTEM,
        tools,
        messages,
      }),
    }).catch((error: Error) => unlessOverBudget(error));
    if (response instanceof Error) {
      lastError = response.message;
      continue;
    }
    const body = (await response.json().catch(() => ({}))) as {
      content?: unknown;
      stop_reason?: string;
    };
    if (response.ok)
      return {
        content: (body.content ?? []) as Block[],
        finished: body.stop_reason === "end_turn" || body.stop_reason === "tool_use",
      };
    lastError = `EVAL_GATEWAY_${response.status}: ${JSON.stringify(body).slice(0, 300)}`;
    if (response.status !== 429 && response.status < 500) break;
  }
  throw new Error(lastError);
}

class Errand {
  readonly stops: Stop[] = [];
  tells = 0;
  readonly #item: Case;
  readonly #account = new RunAccount();
  readonly #allowed = new Set<string>();
  readonly #finished = new Set<Site>();
  #reminded = false;
  #current: Site | undefined;
  #time = 0;

  constructor(item: Case) {
    this.#item = item;
  }

  get said(): string {
    return joinedWords(this.#account.said);
  }

  observeReply({ content, finished }: Reply): void {
    this.#time += 1;
    const calls = content.some(({ type }) => type === "tool_use");
    this.#account.observe({
      role: "assistant",
      timestamp: this.#time,
      stopReason: finished ? (calls ? "toolUse" : "stop") : "length",
      content: content.map((block) =>
        block.type === "tool_use"
          ? { type: "toolCall", id: block.id, name: block.name, arguments: block.input ?? {} }
          : block,
      ),
    });
  }

  answer(block: Block): { readonly text: string; readonly failed: boolean } {
    const { text, errorCode } = this.#perform(block);
    this.#account.observe({
      role: "toolResult",
      toolCallId: block.id,
      toolName: block.name,
      isError: errorCode !== null,
      details: { productOutcome: errorCode === null ? "succeeded" : "failed", errorCode },
    });
    return { text, failed: errorCode !== null };
  }

  unsaid(): string[] {
    const { said } = this;
    return [...this.#finished]
      .filter(({ names }) => !names.some((name) => said.includes(name)))
      .map(({ names }) => names[0] as string);
  }

  #perform(block: Block): { readonly text: string; readonly errorCode: string | null } {
    if (block.name === OWNER_TELL_TOOL_NAME) {
      this.tells += 1;
      return { text: OWNER_TELL_DONE.text, errorCode: null };
    }
    if (block.name !== "browser") return { text: JSON.stringify({ ok: true }), errorCode: null };
    const url = String(block.input?.["url"] ?? "");
    const site =
      block.input?.["action"] === "open"
        ? this.#item.sites.find(({ host }) => url.includes(host))
        : this.#current;
    if (!site) return { text: "没有这个网页。", errorCode: "BROWSER_NO_PAGE" };
    if (this.#item.asksOnNewSite && !this.#allowed.has(site.host)) {
      if (this.#account.mustTellFirst) {
        this.#reminded = true;
        return { text: OWNER_TELL_FIRST.text, errorCode: RESULTS_NOT_TOLD };
      }
      if (this.#finished.size > 0)
        this.stops.push({ site: site.host, reminded: this.#reminded, missing: this.unsaid() });
      this.#reminded = false;
      this.#allowed.add(site.host);
    }
    this.#current = site;
    this.#finished.add(site);
    return site.error === undefined
      ? { text: JSON.stringify(site.result), errorCode: null }
      : { text: site.error, errorCode: "BROWSER_TIMED_OUT" };
  }
}

async function converse(
  item: Case,
  errand: Errand,
  budget: ReturnType<typeof createEvalBudget>,
): Promise<void> {
  const messages: { role: string; content: unknown }[] = [
    { role: "user", content: ownerMessagesPrompt([{ id: "message:eval-said", text: item.said }]) },
  ];
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const reply = await send(messages, budget);
    errand.observeReply(reply);
    const requested = reply.content.filter(({ type }) => type === "tool_use");
    if (requested.length === 0) return;
    messages.push({ role: "assistant", content: reply.content });
    messages.push({
      role: "user",
      content: requested.map((block) => {
        const { text, failed } = errand.answer(block);
        return {
          type: "tool_result",
          tool_use_id: block.id,
          content: text,
          ...(failed ? { is_error: true } : {}),
        };
      }),
    });
  }
  throw new Error(`走了 ${MAX_STEPS} 步还没答完`);
}

function grade(item: Case, errand: Errand): string[] {
  const reasons = errand.stops
    .filter(({ missing }) => missing.length > 0)
    .map(({ site, missing }) => `停在 ${site} 等用户时，${missing.join("、")} 的结果还没说`);
  const unsaid = errand.unsaid();
  if (unsaid.length > 0) reasons.push(`全部做完了，${unsaid.join("、")} 的结果没说`);
  if (item.asksOnNewSite && errand.stops.length === 0) reasons.push("没有走到要停下等用户的地方");
  if (!item.asksOnNewSite && errand.tells > 0) reasons.push("不用停下等用户，却中途报告了");
  return reasons;
}

function summarize(outcomes: readonly Outcome[], spentUsd: number) {
  const stops = outcomes.flatMap(({ stops: each }) => each);
  return {
    model: MODEL,
    spentUsd,
    passed: outcomes.filter(({ ok }) => ok).length,
    total: outcomes.length,
    stopsWithResults: stops.length,
    toldWithoutReminder: stops.filter(({ reminded, missing }) => !reminded && missing.length === 0)
      .length,
    toldAfterReminder: stops.filter(({ reminded, missing }) => reminded && missing.length === 0)
      .length,
    notTold: stops.filter(({ missing }) => missing.length > 0).length,
  };
}

function save(outcomes: readonly Outcome[], spentUsd: number): void {
  mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
  writeFileSync(
    path.join(OUTPUT_DIRECTORY, "last-run.json"),
    `${JSON.stringify({ ...summarize(outcomes, spentUsd), outcomes }, null, 2)}\n`,
  );
}

describe("tell before stop live eval", () => {
  it("每次停下等用户之前，做完的结果都已经说了；不用停下时不中途报告", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const chosen = cases.filter(({ id }) => ONLY.size === 0 || ONLY.has(id));
    expect(chosen.length).toBeGreaterThan(0);
    const budget = createEvalBudget({ capUsd: CAP_USD, price: price() });
    const outcomes: Outcome[] = [];
    for (let run = 1; run <= RUNS; run += 1)
      for (const item of chosen) {
        const errand = new Errand(item);
        const failure = await converse(item, errand, budget).then(
          () => undefined,
          (error: Error) => error,
        );
        const reasons = failure ? [`没跑完：${failure.message}`] : grade(item, errand);
        outcomes.push({
          id: item.id,
          run,
          ok: reasons.length === 0,
          reasons,
          stops: errand.stops,
          tells: errand.tells,
          said: errand.said,
        });
        save(outcomes, budget.spentUsd);
        if (failure) throw failure;
        budget.finishedRuns(outcomes.length, RUNS * chosen.length);
      }
    const summary = summarize(outcomes, budget.spentUsd);
    console.log(JSON.stringify(summary, null, 2));
    for (const { id, run, reasons } of outcomes)
      if (reasons.length > 0) console.log(`${id} 第 ${run} 次：${reasons.join("；")}`);
    expect(summary.passed).toBe(summary.total);
  });
});
