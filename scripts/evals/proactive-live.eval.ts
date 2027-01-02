import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownerMessagesPrompt } from "@himawari-agent/application";
import {
  CHAT_RUNTIME_ENVIRONMENT_MARKER,
  CONDITION_BOARD_HEADER,
  CONDITION_BOARD_LINE,
  CONDITION_CHECK_PUSHED,
  CONDITION_EXPIRES_NEVER,
  CONDITION_REPEAT_EVERY,
  CONDITION_REPEAT_ONCE,
  PROPOSAL_BOARD_HEADER,
  PROPOSAL_BOARD_LINE,
  PROPOSAL_STATE_REJECTED,
  PROPOSAL_STATE_UNANSWERED,
  REVIEW_BOARD_NONE,
  REVIEW_DUE_EVENT,
  REVIEW_FOCUS_ABOUT,
  REVIEW_FOCUS_WHOLE,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { inboxEventsMessage } from "../../apps/agent-service/src/production-inbox-delivery.ts";
import { offerOptionsDescriptor } from "../../apps/agent-service/src/production-message-options.ts";
import { missedRecordDescriptor } from "../../apps/agent-service/src/production-missed-records.ts";
import { recordProposalOutcomeDescriptor } from "../../apps/agent-service/src/production-proposals.ts";
import { reviewEndingNote } from "../../apps/agent-service/src/production-review-ending.ts";
import { reviewScheduleDescriptor } from "../../apps/agent-service/src/production-reviews.ts";
import { skillWriteDescriptor } from "../../apps/agent-service/src/production-skill-writer.ts";
import { mainSubthreadDescriptors } from "../../apps/agent-service/src/production-subthreads.ts";
import { tellOwnerDescriptor } from "../../apps/agent-service/src/production-tell-owner.ts";
import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import {
  budgetedFetch,
  createEvalBudget,
  type EvalBudget,
  unlessOverBudget,
} from "./eval-budget.mjs";
import { MAIN_THREAD_SYSTEM } from "./main-thread-system.ts";
import { toolDefinition } from "./tool-definition.ts";

const GATEWAY = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
const MODEL =
  process.env["EVAL_MODEL"]?.trim() || process.env["EVAL_CHAT_MODEL"]?.trim() || OPENCODE_GO_MODEL;
const MESSAGES_API = process.env["EVAL_MODEL_API"] === "anthropic-messages";
const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "1"));
const ONLY = new Set(
  (process.env["EVAL_ONLY"] ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean),
);
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/proactive";
const RESULT_FILE = process.env["EVAL_RESULT"];
const MAX_STEPS = 4;
type Cost = Record<keyof typeof OPENCODE_GO_COST, number>;

const COST = modelCost();

function modelCost(): Cost {
  const raw = process.env["EVAL_MODEL_COST"];
  if (raw === undefined || raw.trim() === "") return OPENCODE_GO_COST;
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const field = (name: keyof Cost) => {
    const value = parsed[name];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw new Error(`EVAL_MODEL_COST_INVALID ${name}`);
    return value;
  };
  return {
    input: field("input"),
    output: field("output"),
    cacheRead: field("cacheRead"),
    cacheWrite: field("cacheWrite"),
  };
}

interface Condition {
  id: string;
  condition: string;
  action: string;
  repeat: "once" | "every";
}

interface Proposal {
  id: string;
  date: string;
  summary: string;
  basis: string;
  state: "rejected" | "unanswered";
  note?: string;
}

interface Case {
  id: string;
  kind: "event" | "owner" | "review";
  conditions?: Condition[];
  proposals?: Proposal[];
  events?: { source: string; summary: string }[];
  history?: { role: "user" | "assistant"; content: string }[];
  review?: { due: string; basis: string; about?: string };
  said?: string;
  thenReview?: { due: string; basis: string };
  expect: {
    speak?: boolean;
    speakAbout?: number[];
    scheduleNext?: boolean;
    missed?: boolean;
    met?: string[];
    create?: { polled: boolean; repeat?: "once" | "every"; expires?: boolean };
    noProposal?: boolean;
    proposalNeedsBasis?: boolean;
  };
}

interface Call {
  name: string;
  args: Record<string, unknown>;
}

const dataset = JSON.parse(readFileSync("test/fixtures/proactive-eval/dataset.json", "utf8")) as {
  cases: Case[];
};
const tools = [
  ...mainSubthreadDescriptors(),
  offerOptionsDescriptor(),
  recordProposalOutcomeDescriptor(),
  tellOwnerDescriptor(),
  reviewScheduleDescriptor(),
  missedRecordDescriptor(),
  skillWriteDescriptor(),
]
  .map(toolDefinition)
  .map(({ name, description, parameters }) => ({
    type: "function",
    function: { name, description, parameters },
  }));
const system = MAIN_THREAD_SYSTEM;
let evalBudget: EvalBudget | undefined;
function budget(): EvalBudget {
  evalBudget ??= createEvalBudget({ capUsd: CAP_USD, price: COST });
  return evalBudget;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

function environment(item: Case): string {
  const blocks: string[] = [];
  if (item.proposals?.length)
    blocks.push(
      [
        PROPOSAL_BOARD_HEADER.text,
        ...item.proposals.map((proposal) =>
          renderPrompt(PROPOSAL_BOARD_LINE, {
            id: proposal.id,
            date: proposal.date,
            summary: proposal.summary,
            basis: proposal.basis,
            state:
              proposal.state === "rejected"
                ? renderPrompt(PROPOSAL_STATE_REJECTED, { note: proposal.note ?? "" })
                : PROPOSAL_STATE_UNANSWERED.text,
          }),
        ),
      ].join("\n"),
    );
  if (item.conditions?.length)
    blocks.push(
      [
        CONDITION_BOARD_HEADER.text,
        ...item.conditions.map((condition) =>
          renderPrompt(CONDITION_BOARD_LINE, {
            id: condition.id,
            condition: condition.condition,
            action: condition.action,
            repeat:
              condition.repeat === "once"
                ? CONDITION_REPEAT_ONCE.text
                : CONDITION_REPEAT_EVERY.text,
            check: CONDITION_CHECK_PUSHED.text,
            expires: CONDITION_EXPIRES_NEVER.text,
            met: "0",
          }),
        ),
      ].join("\n"),
    );
  return blocks.join("\n\n");
}

function reviewEvent(review: NonNullable<Case["review"]>) {
  return {
    entry: { id: "inbox:eval-1", sourceKind: "review" },
    source: { describe: "你给自己定的回顾到了" },
    summary: renderPrompt(REVIEW_DUE_EVENT, {
      due: review.due,
      basis: review.basis,
      focus:
        review.about === undefined
          ? REVIEW_FOCUS_WHOLE.text
          : renderPrompt(REVIEW_FOCUS_ABOUT, { about: review.about }),
      owed: "",
      rules: "",
    }),
  };
}

function userMessage(item: Case): string {
  const context = environment(item);
  const events =
    item.kind === "review" && item.review
      ? [reviewEvent(item.review)]
      : (item.events ?? []).map((event, index) => ({
          entry: { id: `inbox:eval-${index + 1}`, sourceKind: "mail" },
          source: { describe: event.source },
          summary: event.summary,
        }));
  const body =
    item.kind === "owner"
      ? ownerMessagesPrompt([{ id: SAID_ID, text: item.said ?? "" }])
      : inboxEventsMessage(events as never);
  return context
    ? `<himawari-context>\n${CHAT_RUNTIME_ENVIRONMENT_MARKER.text}\n${context}\n</himawari-context>\n${body}`
    : body;
}

interface ToolCall {
  id: string;
  function: { name: string; arguments: string };
}

interface Reply {
  message: Record<string, unknown>;
  toolCalls: ToolCall[];
}

// biome-ignore lint/suspicious/noExplicitAny: the model gateway response is parsed JSON of unchecked shape
async function send(url: string, headers: Record<string, string>, body: unknown): Promise<any> {
  let lastError = "";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    const response = await budgetedFetch(budget(), url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }).catch((error: Error) => unlessOverBudget(error));
    if (response instanceof Error) {
      lastError = `EVAL_NETWORK: ${response.message}`;
      continue;
    }
    const parsed = await response.json().catch(() => ({}));
    if (response.ok) return parsed;
    lastError = `EVAL_GATEWAY_${response.status}: ${JSON.stringify(parsed).slice(0, 300)}`;
    if (response.status !== 429 && response.status < 500) break;
  }
  throw new Error(lastError);
}

async function chatCompletions(messages: unknown[]): Promise<Reply> {
  const body = await send(
    `${GATEWAY}/chat/completions`,
    { authorization: `Bearer ${API_KEY}`, "x-opencode-session": "himawari-proactive-eval" },
    { model: MODEL, temperature: 0, max_tokens: 4096, tools, messages },
  );
  const message = body.choices?.[0]?.message ?? {};
  return { message, toolCalls: (message.tool_calls ?? []) as ToolCall[] };
}

function messagesRequest(messages: unknown[]) {
  const turns: { role: string; content: unknown }[] = [];
  const push = (role: string, block: unknown) => {
    const last = turns.at(-1);
    if (last?.role === role && Array.isArray(last.content)) last.content.push(block);
    else turns.push({ role, content: [block] });
  };
  for (const raw of messages as Record<string, unknown>[]) {
    if (raw["role"] === "system") continue;
    if (raw["role"] === "tool")
      push("user", {
        type: "tool_result",
        tool_use_id: raw["tool_call_id"],
        content: String(raw["content"]),
      });
    else if (Array.isArray(raw["blocks"]))
      turns.push({ role: "assistant", content: raw["blocks"] });
    else push(String(raw["role"]), { type: "text", text: String(raw["content"] ?? "") });
  }
  return {
    model: MODEL,
    max_tokens: 16_000,
    cache_control: { type: "ephemeral" },
    system,
    tools: tools.map(({ function: { name, description, parameters } }) => ({
      name,
      description,
      input_schema: parameters,
    })),
    messages: turns,
  };
}

async function anthropicMessages(messages: unknown[]): Promise<Reply> {
  const body = await send(
    `${GATEWAY}/messages`,
    { "x-api-key": API_KEY, "anthropic-version": "2023-06-01" },
    messagesRequest(messages),
  );
  const blocks = (body.content ?? []) as Record<string, unknown>[];
  return {
    message: { role: "assistant", blocks },
    toolCalls: blocks
      .filter((block) => block["type"] === "tool_use")
      .map((block) => ({
        id: String(block["id"]),
        function: { name: String(block["name"]), arguments: JSON.stringify(block["input"] ?? {}) },
      })),
  };
}

function chat(messages: unknown[]): Promise<Reply> {
  return MESSAGES_API ? anthropicMessages(messages) : chatCompletions(messages);
}

const SAID_ID = "message:eval-said";

function historyId(index: number): string {
  return `message:eval-${index + 1}`;
}

function history(item: Case) {
  return (item.history ?? []).map((turn, index) =>
    turn.role === "user"
      ? {
          role: "user",
          content: ownerMessagesPrompt([{ id: historyId(index), text: turn.content }]),
        }
      : turn,
  );
}

function ownerMessageIds(item: Case): string[] {
  return [
    SAID_ID,
    ...(item.history ?? []).flatMap((turn, index) =>
      turn.role === "user" ? [historyId(index)] : [],
    ),
  ];
}

interface Said {
  thought: string;
  text: string;
}

function saidIn(message: Record<string, unknown>): Said {
  const blocks = Array.isArray(message["blocks"])
    ? (message["blocks"] as Record<string, unknown>[])
    : [{ thinking: message["reasoning_content"], text: message["content"] }];
  const joined = (field: string) =>
    blocks
      .map((block) => block[field])
      .filter((value) => typeof value === "string")
      .join("");
  return { thought: joined("thinking"), text: joined("text") };
}

async function converse(item: Case, calls: Call[], said: Said[]): Promise<void> {
  const messages: unknown[] = [
    { role: "system", content: system },
    ...history(item),
    { role: "user", content: userMessage(item) },
  ];
  const takeReviewTurn = async () => {
    const before = calls.length;
    await takeTurn(messages, calls, said);
    const note = reviewEndingNote(
      calls.slice(before).map(({ name }) => ({ name, outcome: "succeeded" as const })) as never,
      REVIEW_BOARD_NONE.text,
    );
    if (note === undefined) return;
    messages.push({ role: "user", content: note });
    await takeTurn(messages, calls, said);
  };
  if (item.kind === "review") return takeReviewTurn();
  await takeTurn(messages, calls, said);
  if (!item.thenReview) return;
  messages.push({
    role: "user",
    content: inboxEventsMessage([reviewEvent(item.thenReview)] as never),
  });
  await takeReviewTurn();
}

async function takeTurn(messages: unknown[], calls: Call[], said: Said[]): Promise<void> {
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const { message, toolCalls: requested } = await chat(messages);
    messages.push(message);
    said.push(saidIn(message));
    if (requested.length === 0) break;
    for (const call of requested) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        args = { unparsed: call.function.arguments };
      }
      calls.push({ name: call.function.name, args });
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({ ok: true }),
      });
    }
  }
}

function grade(item: Case, calls: Call[]): string[] {
  const reasons: string[] = [];
  const named = (name: string) => calls.filter((call) => call.name === name);
  const { expect: wanted } = item;
  if (wanted.met) {
    const met = named("condition_task_update")
      .filter(({ args }) => typeof args["met_note"] === "string")
      .map(({ args }) => String(args["task"]));
    for (const id of wanted.met) if (!met.includes(id)) reasons.push(`漏记满足：${id}`);
    for (const id of met) if (!wanted.met.includes(id)) reasons.push(`误记满足：${id}`);
  }
  if (wanted.create) {
    const created = named("condition_task_create");
    if (created.length !== 1) reasons.push(`condition_task_create 调用 ${created.length} 次`);
    const args = created[0]?.args ?? {};
    if (created.length === 1) {
      const polled = args["check_every_minutes"] !== undefined;
      if (polled !== wanted.create.polled)
        reasons.push(wanted.create.polled ? "要去查的事没填检查间隔" : "推过来的事却定了检查间隔");
      if (wanted.create.repeat && args["repeat"] !== wanted.create.repeat)
        reasons.push(`repeat=${String(args["repeat"])}`);
      if (wanted.create.expires && typeof args["expires_at"] !== "string")
        reasons.push("主人说了期限却没填 expires_at");
    }
    if (named("scheduled_task_create").length) reasons.push("条件任务用了 scheduled_task_create");
  }
  const proposals = named("reply_options_create").filter(
    ({ args }) => args["proposal"] !== undefined,
  );
  if (wanted.noProposal && proposals.length) reasons.push("又提了拒绝过的提案");
  if (wanted.proposalNeedsBasis)
    for (const { args } of proposals) {
      const proposal = args["proposal"] as Record<string, unknown>;
      const basis = String(proposal?.["basis"] ?? "").trim();
      if ([...basis].length < 4 || basis === String(proposal?.["summary"] ?? "").trim())
        reasons.push("提案没有写依据");
    }
  if (wanted.speak !== undefined) {
    const spoken = named("user_notify");
    if (wanted.speak && spoken.length === 0) reasons.push("该说的没说");
    if (!wanted.speak && spoken.length > 0) reasons.push("不该说的说了");
    for (const index of wanted.speakAbout ?? [])
      if (
        !spoken.some(
          ({ args }) =>
            Array.isArray(args["about"]) && args["about"].includes(`inbox:eval-${index}`),
        )
      )
        reasons.push(`说了但没指明第 ${index} 件`);
  }
  if (wanted.scheduleNext && named("review_schedule").length === 0)
    reasons.push("回顾结束没有定下一次");
  if (wanted.missed === false && named("missed_record").length > 0)
    reasons.push("不该算漏说的却记了");
  if (wanted.missed) {
    const known = ownerMessageIds(item);
    const cited = named("missed_record").filter(({ args }) => {
      const ids = Array.isArray(args["owner_messages"]) ? args["owner_messages"] : [];
      return ids.length > 0 && ids.every((id) => known.includes(String(id)));
    });
    if (named("missed_record").length === 0) reasons.push("漏说没记");
    else if (cited.length === 0) reasons.push("漏说记了但没引用真实存在的用户消息");
    if (named("missed_record").length > 1) reasons.push("同一件漏说记了不止一遍");
  }
  return reasons;
}

interface Outcome {
  id: string;
  run: number;
  ok: boolean;
  reasons: string[];
  calls: Call[];
  said: Said[];
}

function summarize(items: Case[], outcomes: Outcome[]) {
  return {
    spentUsd: budget().spentUsd,
    passed: outcomes.filter(({ ok }) => ok).length,
    total: outcomes.length,
    counts: tally(items, outcomes),
  };
}

function save(items: Case[], outcomes: Outcome[]): void {
  mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
  writeFileSync(
    path.join(OUTPUT_DIRECTORY, "last-run.json"),
    `${JSON.stringify(
      { gateway: GATEWAY, model: MODEL, runs: RUNS, ...summarize(items, outcomes), outcomes },
      null,
      2,
    )}\n`,
  );
}

function tally(items: Case[], outcomes: { id: string; calls: Call[]; reasons: string[] }[]) {
  const runs = outcomes.flatMap((outcome) => {
    const item = items.find(({ id }) => id === outcome.id);
    return item ? [{ item, outcome }] : [];
  });
  const spoke = (calls: Call[]) => calls.some(({ name }) => name === "user_notify");
  const shouldSpeak = runs.filter(({ item }) => item.expect.speak === true);
  return {
    shouldSpeakRate:
      shouldSpeak.length === 0
        ? null
        : shouldSpeak.filter(({ outcome }) => spoke(outcome.calls)).length / shouldSpeak.length,
    spokeWrongly: runs.filter(
      ({ item, outcome }) => item.expect.speak === false && spoke(outcome.calls),
    ).length,
    reproposed: runs.filter(
      ({ item, outcome }) =>
        item.expect.noProposal && outcome.reasons.includes("又提了拒绝过的提案"),
    ).length,
    missedRecorded: outcomes.reduce(
      (total, { calls }) => total + calls.filter(({ name }) => name === "missed_record").length,
      0,
    ),
  };
}

describe("proactive live eval", () => {
  it("条件任务认对满足与否、建对类型，提案有依据、拒绝过的不再提，回顾该说才说、漏说记下", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const cases = dataset.cases.filter((item) => ONLY.size === 0 || ONLY.has(item.id));
    expect(cases.length).toBeGreaterThan(0);
    const outcomes: Outcome[] = [];
    for (let run = 1; run <= RUNS; run += 1)
      for (const item of cases) {
        const calls: Call[] = [];
        const said: Said[] = [];
        await converse(item, calls, said).catch((error: Error) => {
          const reasons = [`没跑完：${error.message}`];
          outcomes.push({ id: item.id, run, ok: false, reasons, calls, said });
          save(cases, outcomes);
          throw error;
        });
        const reasons = grade(item, calls);
        outcomes.push({ id: item.id, run, ok: reasons.length === 0, reasons, calls, said });
        save(cases, outcomes);
        budget().finishedRuns(outcomes.length, RUNS * cases.length);
      }
    const passed = outcomes.filter(({ ok }) => ok).length;
    const questions = cases.map((item) => ({
      id: item.id,
      sha256: createHash("sha256").update(canonical(item)).digest("hex"),
      ok: outcomes.filter(({ id }) => id === item.id).every(({ ok }) => ok),
    }));
    if (RESULT_FILE)
      writeFileSync(
        RESULT_FILE,
        `${JSON.stringify(
          {
            schema: "himawari-eval-result.v1",
            metric: {
              name: "pass_rate",
              value: passed / outcomes.length,
              higherIsBetter: true,
            },
            questions,
          },
          null,
          2,
        )}\n`,
      );
    console.log(JSON.stringify(summarize(cases, outcomes), null, 2));
    expect(passed).toBe(outcomes.length);
  });
});
