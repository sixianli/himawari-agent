import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownerMessagesPrompt } from "@himawari-agent/application";
import {
  CHAT_IDENTITY,
  OPTION_DISMISS_LABEL,
  TOOL_RESULT_OFFER_OPTIONS_REJECTED,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { inboxEventsMessage } from "../../apps/agent-service/src/production-inbox-delivery.ts";
import { mailSendDescriptor } from "../../apps/agent-service/src/production-mail-send.ts";
import { offerOptionsDescriptor } from "../../apps/agent-service/src/production-message-options.ts";
import { recordProposalOutcomeDescriptor } from "../../apps/agent-service/src/production-proposals.ts";
import { tellOwnerDescriptor } from "../../apps/agent-service/src/production-tell-owner.ts";
import {
  budgetedFetch,
  createEvalBudget,
  type EvalPrice,
  unlessOverBudget,
} from "./eval-budget.mjs";

const BASE_URL = process.env["EVAL_BASE_URL"] ?? "https://api.anthropic.com/v1";
const MODEL = process.env["EVAL_MODEL"]?.trim() ?? "";
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "3"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/reply-options";
const ONLY = new Set((process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean));
const MAX_STEPS = 6;
const JUDGE = `你核对一组聊天按钮。用户只能点其中一个，点完整组收起。只看意思，不看用词。
按顺序回答三件事，只输出一个 JSON 对象：
declines：options 里有几个的意思是拒绝、跳过、都不要（decline 单独给出，不算在内），写数字。
overlaps：options 里有没有两个问的不是同一个问题（例如有的在挑用哪个，有的在挑先讲哪个），或者两个点了结果一样，写 true 或 false。同一个问题的不同答案不算重叠。
explains：options 里有没有哪个只是要求多讲一点、展开、看全文，写 true 或 false。`;

interface Case {
  readonly id: string;
  readonly said?: string;
  readonly event?: { readonly source: string; readonly summary: string };
  readonly history?: readonly { readonly role: string; readonly content: string }[];
  readonly options: "some" | "any" | "none";
  readonly action?: boolean;
}

type Flag = "declines" | "overlaps" | "explains";

interface JudgeCheck {
  readonly id: string;
  readonly options: readonly string[];
  readonly decline: string;
  readonly flags: readonly Flag[];
}

interface Block {
  readonly type: string;
  readonly id?: string;
  readonly name?: string;
  readonly text?: string;
  readonly input?: Record<string, unknown>;
}

interface Offered {
  readonly labels: readonly string[];
  readonly decline: string;
  readonly actions: number;
}

interface Outcome {
  readonly id: string;
  readonly run: number;
  readonly ok: boolean;
  readonly refusals: number;
  readonly offered: Offered | null;
  readonly said: string;
  readonly reasons: readonly string[];
}

type Budget = ReturnType<typeof createEvalBudget>;

const { cases, judgeChecks } = JSON.parse(
  readFileSync("test/fixtures/reply-options-eval/dataset.json", "utf8"),
) as { cases: readonly Case[]; judgeChecks: readonly JudgeCheck[] };

const offerTool = offerOptionsDescriptor();
const limit = (offerTool.parameters as { properties: { options: { maxItems: number } } }).properties
  .options.maxItems;
const tools = [
  offerTool,
  recordProposalOutcomeDescriptor(),
  tellOwnerDescriptor(),
  mailSendDescriptor(),
].map(({ name, description, parameters }) => ({ name, description, input_schema: parameters }));

function price(): EvalPrice {
  const parsed = JSON.parse(process.env["EVAL_MODEL_COST"] ?? "null") as EvalPrice | null;
  if (!parsed || Object.values(parsed).some((value) => !Number.isFinite(value) || value < 0))
    throw new Error("EVAL_MODEL_COST_INVALID");
  return parsed;
}

async function send(request: object, budget: Budget): Promise<readonly Block[]> {
  let lastError = "";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    const response = await budgetedFetch(budget, `${BASE_URL}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": API_KEY,
        "anthropic-version": "2023-06-01",
        "x-opencode-session": "himawari-reply-options-eval",
      },
      body: JSON.stringify({ model: MODEL, max_tokens: 8000, ...request }),
    }).catch((error: Error) => unlessOverBudget(error));
    if (response instanceof Error) {
      lastError = response.message;
      continue;
    }
    const body = await response.json().catch(() => ({}));
    if (response.ok) return (body.content ?? []) as Block[];
    lastError = `EVAL_GATEWAY_${response.status}: ${JSON.stringify(body).slice(0, 300)}`;
    if (response.status !== 429 && response.status < 500) break;
  }
  throw new Error(lastError);
}

async function flagsOf(
  options: readonly string[],
  decline: string,
  budget: Budget,
): Promise<readonly Flag[]> {
  const content = await send(
    {
      system: JUDGE,
      messages: [{ role: "user", content: JSON.stringify({ options, decline }) }],
    },
    budget,
  );
  const text = content.map((block) => (block.type === "text" ? block.text : "")).join("");
  const found = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
    declines: number;
    overlaps: boolean;
    explains: boolean;
  };
  if (typeof found.declines !== "number") throw new Error(`EVAL_JUDGE_INVALID ${text}`);
  return [
    ...(found.declines > 0 ? (["declines"] as const) : []),
    ...(found.overlaps ? (["overlaps"] as const) : []),
    ...(found.explains ? (["explains"] as const) : []),
  ];
}

function opening(item: Case): string {
  return item.event
    ? inboxEventsMessage([
        {
          entry: { id: "inbox:eval-1", sourceKind: "mail" },
          source: { describe: item.event.source },
          summary: item.event.summary,
        },
      ] as never)
    : ownerMessagesPrompt([{ id: "message:eval-said", text: item.said ?? "" }]);
}

function offeredBy(input: Record<string, unknown>): Offered | null {
  const listed = input["options"];
  if (!Array.isArray(listed) || listed.length === 0 || listed.length > limit) return null;
  const options = listed as { label?: string; action?: unknown }[];
  const written = input["decline"];
  const decline = typeof written === "string" ? written.trim() : OPTION_DISMISS_LABEL.text;
  const labels = options.map(({ label }) => String(label ?? "").trim());
  if (!decline || labels.some((label) => !label || label === decline)) return null;
  return { labels, decline, actions: options.filter(({ action }) => action).length };
}

async function runOnce(item: Case, run: number, budget: Budget): Promise<Outcome> {
  const messages: { role: string; content: unknown }[] = [
    ...(item.history ?? []),
    { role: "user", content: opening(item) },
  ];
  const said: string[] = [];
  let offered: Offered | null = null;
  let refusals = 0;
  for (let step = 0; ; step += 1) {
    if (step === MAX_STEPS) throw new Error(`${item.id} 走了 ${MAX_STEPS} 步还没答完`);
    const content = await send(
      { system: CHAT_IDENTITY.text, tools, messages, cache_control: { type: "ephemeral" } },
      budget,
    );
    messages.push({ role: "assistant", content });
    for (const { type, text } of content) if (type === "text" && text) said.push(text);
    const requested = content.filter(({ type }) => type === "tool_use");
    if (requested.length === 0) break;
    messages.push({
      role: "user",
      content: requested.map(({ id, name, input }) => {
        if (name !== offerTool.name)
          return { type: "tool_result", tool_use_id: id, content: '{"ok":true}' };
        const accepted = offeredBy(input ?? {});
        if (accepted) offered = accepted;
        else refusals += 1;
        return {
          type: "tool_result",
          tool_use_id: id,
          content: accepted ? '{"offered":true}' : TOOL_RESULT_OFFER_OPTIONS_REJECTED.text,
          ...(accepted ? {} : { is_error: true }),
        };
      }),
    });
  }
  const set = offered as Offered | null;
  const reasons: string[] = [];
  if (item.options === "none" && set) reasons.push("不该给选项却给了");
  if (item.options === "some" && !set) reasons.push("该给选项却没给");
  if (item.action && set && set.actions === 0) reasons.push("能写好的动作没有带上");
  if (item.options !== "none" && set)
    reasons.push(...(await flagsOf(set.labels, set.decline, budget)));
  return {
    id: item.id,
    run,
    ok: reasons.length === 0,
    refusals,
    offered: set,
    said: said.join("\n"),
    reasons,
  };
}

describe("reply options live eval", () => {
  it("最多 3 个加一个拒绝、意思不重叠；开放问题和道谢不给", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const chosen = cases.filter(({ id }) => ONLY.size === 0 || ONLY.has(id));
    expect(chosen.length).toBeGreaterThan(0);
    const budget = createEvalBudget({ capUsd: CAP_USD, price: price() });
    const judged = await Promise.all(
      judgeChecks.map(async ({ id, options, decline, flags }) => ({
        id,
        expected: [...flags].sort(),
        found: [...(await flagsOf(options, decline, budget))].sort(),
      })),
    );
    const outcomes: Outcome[] = [];
    const save = () => {
      const told = {
        model: MODEL,
        spentUsd: budget.spentUsd,
        passed: outcomes.filter(({ ok }) => ok).length,
        total: outcomes.length,
        refusals: outcomes.reduce((total, { refusals }) => total + refusals, 0),
      };
      mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
      writeFileSync(
        path.join(OUTPUT_DIRECTORY, "last-run.json"),
        `${JSON.stringify({ ...told, judged, outcomes }, null, 2)}\n`,
      );
      return told;
    };
    save();
    for (let run = 1; run <= RUNS; run += 1) {
      outcomes.push(...(await Promise.all(chosen.map((item) => runOnce(item, run, budget)))));
      save();
      budget.finishedRuns(outcomes.length, RUNS * chosen.length);
    }
    console.log(JSON.stringify({ ...save(), judged }, null, 2));
    for (const { id, run, offered, reasons, refusals } of outcomes)
      console.log(
        `${id} 第 ${run} 次：${offered ? [...offered.labels, offered.decline].join(" / ") : "没有选项"}；退回 ${refusals} 次；${reasons.join("、") || "过"}`,
      );
    expect(judged.filter(({ expected, found }) => String(expected) !== String(found))).toEqual([]);
    expect(outcomes.filter(({ ok }) => !ok).map(({ id }) => id)).toEqual([]);
  });
});
