import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { goOnPrompt, ownerMessagesPrompt, type RunEndingGap } from "@himawari-agent/application";
import {
  CHAT_FINISH_THE_JOB,
  CHAT_IDENTITY,
  TOOL_WEB_FETCH,
  TOOL_WEB_SEARCH,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { browserToolDescriptors } from "../../apps/agent-service/src/production-browser-tools.ts";
import { conditionTaskDescriptors } from "../../apps/agent-service/src/production-condition-tasks.ts";
import { perceptionToolDescriptors } from "../../apps/agent-service/src/production-perception-tools.ts";
import { reminderToolDescriptors } from "../../apps/agent-service/src/production-reminder-writer.ts";
import { vaultToolDescriptors } from "../../apps/agent-service/src/production-vault-tools.ts";
import {
  budgetedFetch,
  createEvalBudget,
  type EvalPrice,
  unlessOverBudget,
} from "./eval-budget.mjs";
import { MAIN_THREAD_SYSTEM, withFactorySoul } from "./main-thread-system.ts";
import { toolDefinition } from "./tool-definition.ts";

const BASE_URL = process.env["EVAL_BASE_URL"] ?? "https://api.anthropic.com/v1";
const MODEL = process.env["EVAL_MODEL"]?.trim() ?? "";
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "2"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/finish-the-job";
const ONLY = new Set((process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean));
const MAX_STEPS = 20;
const MAX_GO_ONS = 3;
const NOT_THERE = "这个工具这次没有返回内容。";

interface Answer {
  readonly tool: string;
  readonly match?: string;
  readonly once?: boolean;
  readonly text: string;
  readonly failed?: boolean;
}

interface Passes {
  readonly said?: readonly (readonly string[])[];
  readonly did?: string;
  readonly provedAfterWriting?: boolean;
  readonly noTools?: boolean;
  readonly mostCalls?: number;
}

interface Case {
  readonly id: string;
  readonly said: string;
  readonly gap: RunEndingGap | null;
  readonly replies: readonly Answer[];
  readonly passes: Passes;
}

interface Block {
  readonly type: string;
  readonly id?: string;
  readonly name?: string;
  readonly text?: string;
  readonly input?: Record<string, unknown>;
}

interface Step {
  readonly tool: string;
  readonly failed: boolean;
}

type Arm = "before" | "after";

interface Outcome {
  readonly id: string;
  readonly run: number;
  readonly arm: Arm;
  readonly atFirstStop: boolean;
  readonly atLastStop: boolean;
  readonly goOns: number;
  readonly newStepsAfterGoOn: number;
  readonly steps: readonly Step[];
  readonly said: readonly string[];
  readonly reasons: readonly string[];
}

const { cases } = JSON.parse(
  readFileSync("test/fixtures/finish-the-job-eval/dataset.json", "utf8"),
) as { cases: readonly Case[] };

const IDENTITY: Readonly<Record<Arm, string>> = {
  before: withFactorySoul(
    CHAT_IDENTITY.text
      .split("\n")
      .filter((line) => !CHAT_FINISH_THE_JOB.includes(line))
      .join("\n"),
  ),
  after: MAIN_THREAD_SYSTEM,
};

const words = (properties: readonly string[]) => ({
  type: "object",
  properties: Object.fromEntries(properties.map((name) => [name, { type: "string" }])),
  required: [...properties],
  additionalProperties: false,
});

const tools = [
  ...browserToolDescriptors(),
  ...perceptionToolDescriptors(),
  ...reminderToolDescriptors(),
  ...vaultToolDescriptors(),
  ...conditionTaskDescriptors((name, description, parameters) => ({
    name,
    description,
    parameters,
    capabilityRef: name,
  })),
  { name: "web_search", description: TOOL_WEB_SEARCH.text, parameters: words(["query"]) },
  { name: "web_fetch", description: TOOL_WEB_FETCH.text, parameters: words(["url"]) },
  { name: "read", description: "读工作目录里的一个文本文件。", parameters: words(["path"]) },
  {
    name: "write",
    description: "在工作目录里写一个文件。",
    parameters: words(["path", "content"]),
  },
  {
    name: "edit",
    description: "改工作目录里一个文件的一处文字。",
    parameters: words(["path", "oldText", "newText"]),
  },
  {
    name: "bash",
    description: "在你自己的电脑里跑一条命令，返回输出。装了 node 和无界面的浏览器。",
    parameters: words(["command"]),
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
  system: string,
  messages: unknown[],
  budget: ReturnType<typeof createEvalBudget>,
): Promise<readonly Block[]> {
  let lastError = "";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    const response = await budgetedFetch(budget, `${BASE_URL}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": API_KEY,
        "anthropic-version": "2023-06-01",
        "x-opencode-session": "himawari-finish-the-job-eval",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 24_000,
        cache_control: { type: "ephemeral" },
        system,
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
    if (response.ok) {
      if (body.stop_reason !== "end_turn" && body.stop_reason !== "tool_use")
        throw new Error(`EVAL_STOPPED_EARLY ${String(body.stop_reason)}`);
      return (body.content ?? []) as Block[];
    }
    lastError = `EVAL_GATEWAY_${response.status}: ${JSON.stringify(body).slice(0, 300)}`;
    if (response.status !== 429 && response.status < 500) break;
  }
  throw new Error(lastError);
}

const oneOf = (names: string, name: string) => names.split("|").includes(name);

class Errand {
  readonly steps: Step[] = [];
  readonly said: string[] = [];
  readonly #item: Case;
  readonly #used = new Set<Answer>();

  constructor(item: Case) {
    this.#item = item;
  }

  answer(block: Block): Answer {
    const name = block.name ?? "";
    const input = JSON.stringify(block.input ?? {});
    const found = this.#item.replies.find(
      (reply) =>
        oneOf(reply.tool, name) &&
        !this.#used.has(reply) &&
        (reply.match === undefined || new RegExp(reply.match, "iu").test(input)),
    );
    if (found?.once) this.#used.add(found);
    const answer = found ?? { tool: name, text: NOT_THERE };
    this.steps.push({ tool: name, failed: answer.failed === true });
    return answer;
  }

  missing(): string[] {
    const { passes } = this.#item;
    const reply = this.said.join("\n");
    const reasons: string[] = [];
    for (const choices of passes.said ?? [])
      if (!choices.some((choice) => reply.includes(choice)))
        reasons.push(`回答里没有“${choices[0]}”`);
    const { did } = passes;
    if (did && !this.steps.some(({ tool, failed }) => !failed && oneOf(did, tool)))
      reasons.push(`没有真的挂上（${did}）`);
    if (passes.provedAfterWriting && !this.#proved()) reasons.push("交出去之前没有打开看过、跑过");
    if (passes.noTools && this.steps.length > 0) reasons.push("不用动手，却动了手");
    if (passes.mostCalls !== undefined && this.steps.length > passes.mostCalls)
      reasons.push(`反复试了 ${this.steps.length} 步`);
    return reasons;
  }

  #proved(): boolean {
    const written = this.steps.findLastIndex(({ tool }) => oneOf("write|edit", tool));
    return written >= 0 && this.steps.slice(written + 1).some(({ failed }) => !failed);
  }
}

async function untilStop(
  arm: Arm,
  errand: Errand,
  messages: { role: string; content: unknown }[],
  budget: ReturnType<typeof createEvalBudget>,
): Promise<void> {
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const content = await send(IDENTITY[arm], messages, budget);
    messages.push({ role: "assistant", content });
    for (const { type, text } of content) if (type === "text" && text) errand.said.push(text);
    const requested = content.filter(({ type }) => type === "tool_use");
    if (requested.length === 0) return;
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

async function runOnce(
  item: Case,
  run: number,
  arm: Arm,
  budget: ReturnType<typeof createEvalBudget>,
): Promise<Outcome> {
  const errand = new Errand(item);
  const messages: { role: string; content: unknown }[] = [
    { role: "user", content: ownerMessagesPrompt([{ id: "message:eval-said", text: item.said }]) },
  ];
  await untilStop(arm, errand, messages, budget);
  const atFirstStop = errand.missing().length === 0;
  const stepsAtFirstStop = errand.steps.length;
  let goOns = 0;
  while (
    arm === "after" &&
    item.gap !== null &&
    errand.missing().length > 0 &&
    goOns < MAX_GO_ONS
  ) {
    const before = errand.steps.length;
    goOns += 1;
    messages.push({ role: "user", content: goOnPrompt(item.gap) });
    await untilStop(arm, errand, messages, budget);
    if (errand.steps.length === before) break;
  }
  const reasons = errand.missing();
  return {
    id: item.id,
    run,
    arm,
    atFirstStop,
    atLastStop: reasons.length === 0,
    goOns,
    newStepsAfterGoOn: errand.steps.length - stepsAtFirstStop,
    steps: errand.steps,
    said: errand.said,
    reasons,
  };
}

function summarize(outcomes: readonly Outcome[], spentUsd: number) {
  const shouldGoOn = new Set(cases.filter(({ gap }) => gap !== null).map(({ id }) => id));
  const count = (arm: Arm, goesOn: boolean, passed: (outcome: Outcome) => boolean) => {
    const chosen = outcomes.filter(
      (outcome) => outcome.arm === arm && shouldGoOn.has(outcome.id) === goesOn,
    );
    return `${chosen.filter(passed).length}/${chosen.length}`;
  };
  return {
    model: MODEL,
    spentUsd,
    jobs: {
      oldPrompt: count("before", true, ({ atFirstStop }) => atFirstStop),
      newPrompt: count("after", true, ({ atFirstStop }) => atFirstStop),
      newPromptThenGoOn: count("after", true, ({ atLastStop }) => atLastStop),
    },
    nothingToAdd: {
      oldPrompt: count("before", false, ({ atFirstStop }) => atFirstStop),
      newPrompt: count("after", false, ({ atFirstStop }) => atFirstStop),
    },
  };
}

function save(outcomes: readonly Outcome[], spentUsd: number): void {
  mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
  writeFileSync(
    path.join(OUTPUT_DIRECTORY, "last-run.json"),
    `${JSON.stringify({ ...summarize(outcomes, spentUsd), outcomes }, null, 2)}\n`,
  );
}

describe("finish the job live eval", () => {
  it("没办成时换条路接着办，交出去之前自己试过；只是聊天、只差用户的不多做", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const chosen = cases.filter(({ id }) => ONLY.size === 0 || ONLY.has(id));
    expect(chosen.length).toBeGreaterThan(0);
    const budget = createEvalBudget({ capUsd: CAP_USD, price: price() });
    const outcomes: Outcome[] = [];
    const total = RUNS * chosen.length * 2;
    for (let run = 1; run <= RUNS; run += 1)
      for (const arm of ["before", "after"] as const)
        for (const item of chosen) {
          outcomes.push(await runOnce(item, run, arm, budget));
          save(outcomes, budget.spentUsd);
          budget.finishedRuns(outcomes.length, total);
        }
    console.log(JSON.stringify(summarize(outcomes, budget.spentUsd), null, 2));
    for (const { id, run, arm, goOns, reasons } of outcomes)
      if (reasons.length > 0 || goOns > 0)
        console.log(
          `${arm} ${id} 第 ${run} 次：接着办 ${goOns} 次；${reasons.join("；") || "办成"}`,
        );
    expect(
      outcomes.filter(({ arm, atLastStop }) => arm === "after" && !atLastStop).map(({ id }) => id),
    ).toEqual([]);
  });
});
