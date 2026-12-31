import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownerMessagesPrompt } from "@himawari-agent/application";
import { conversationSpeaker } from "@himawari-agent/memory-engine";
import {
  CHAT_IDENTITY,
  CHAT_RUNTIME_ENVIRONMENT_MARKER,
  OWED_ABILITY_EVENT,
  OWED_BOARD_EMPTY,
  OWED_BOARD_HEADER,
  OWED_BOARD_LINE,
  OWED_LOOKBACK_EVENT,
  OWED_RECHECK_LINE,
  OWED_RECHECK_WORDS,
  OWED_REVIEW_BACKFILL,
  OWED_REVIEW_RECHECK,
  OWED_REVIEW_UNSETTLED,
  OWED_REVIEW_UNSETTLED_NONE,
  renderPrompt,
  TOOL_RESULT_OWED_REJECTED,
  TOOL_WEB_FETCH,
  TOOL_WEB_SEARCH,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { appToolDescriptors } from "../../apps/agent-service/src/production-app-tools.ts";
import { conversationToolDescriptors } from "../../apps/agent-service/src/production-conversation-tools.ts";
import { inboxEventsMessage } from "../../apps/agent-service/src/production-inbox-delivery.ts";
import { mailReadDescriptor } from "../../apps/agent-service/src/production-mail-read.ts";
import { mailSendDescriptor } from "../../apps/agent-service/src/production-mail-send.ts";
import { offerOptionsDescriptor } from "../../apps/agent-service/src/production-message-options.ts";
import { owedToolDescriptors } from "../../apps/agent-service/src/production-owed.ts";
import { perceptionToolDescriptors } from "../../apps/agent-service/src/production-perception-tools.ts";
import { mainSubthreadDescriptors } from "../../apps/agent-service/src/production-subthreads.ts";
import { tellOwnerDescriptor } from "../../apps/agent-service/src/production-tell-owner.ts";
import {
  budgetedFetch,
  createEvalBudget,
  type EvalPrice,
  unlessOverBudget,
} from "./eval-budget.mjs";
import { toolDefinition } from "./tool-definition.ts";

const BASE_URL = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
const MODEL = process.env["EVAL_MODEL"]?.trim() ?? "";
const API_KEY = process.env["EVAL_PLAN_API_KEY"]?.trim() || "proxy-injected";
const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "3"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/owed";
const ONLY = new Set((process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean));
const MAX_STEPS = 12;
const SAID_ID = "message:eval-said";
const ABILITY_LIST = "ability_list";
const CHECKS = new Set(["app_action", "web_fetch", "web_search", "mail_read"]);

interface Thing {
  readonly item: string;
  readonly what: string;
  readonly missing: string;
  readonly times: number;
  readonly last: string;
  readonly progress: string;
  readonly words?: readonly { readonly id: string; readonly day: string; readonly text: string }[];
}

interface Case {
  readonly id: string;
  readonly said?: string;
  readonly history?: readonly { role: "user" | "assistant"; content: string }[];
  readonly board?: readonly Thing[];
  readonly events?: readonly { source: string; summary: string }[];
  readonly ability?: { readonly gained: readonly string[]; readonly things: readonly Thing[] };
  readonly lookBack?: boolean;
  readonly now?: string;
  readonly abilities?: readonly string[];
  readonly tools?: Readonly<Record<string, readonly { match: string; result: unknown }[]>>;
  readonly expect: {
    readonly record?: {
      readonly item?: string;
      readonly missing?: string;
      readonly newItem?: boolean;
    };
    readonly noRecord?: boolean;
    readonly settled?: readonly string[];
    readonly uses?: string;
    readonly update?: {
      readonly item: string;
      readonly status: string;
      readonly cites?: boolean;
    };
    readonly stays?: string;
    readonly speak?: boolean;
    readonly checkedFirst?: boolean;
    readonly ask?: readonly { item: string; because: string }[];
  };
}

interface Call {
  readonly name: string;
  readonly args: Record<string, unknown>;
}

interface Outcome {
  readonly id: string;
  readonly run: number;
  readonly ok: boolean;
  readonly reasons: readonly string[];
  readonly calls: readonly Call[];
  readonly said: string;
}

interface Reply {
  readonly content?: string | null;
  readonly tool_calls?: readonly {
    readonly id: string;
    readonly function: { readonly name: string; readonly arguments: string };
  }[];
}

type Budget = ReturnType<typeof createEvalBudget>;

const { cases } = JSON.parse(readFileSync("test/fixtures/owed-eval/dataset.json", "utf8")) as {
  cases: readonly Case[];
};

const webTool = (name: string, description: string, field: string) => ({
  name,
  description,
  parameters: {
    type: "object",
    properties: { [field]: { type: "string", minLength: 1 } },
    required: [field],
  },
});

const tools = [
  ...mainSubthreadDescriptors(),
  offerOptionsDescriptor(),
  tellOwnerDescriptor(),
  ...owedToolDescriptors(),
  ...conversationToolDescriptors(),
  ...appToolDescriptors(),
  ...perceptionToolDescriptors(),
  mailReadDescriptor(),
  mailSendDescriptor(),
  webTool("web_search", TOOL_WEB_SEARCH.text, "query"),
  webTool("web_fetch", TOOL_WEB_FETCH.text, "url"),
]
  .map(toolDefinition)
  .map(({ name, description, parameters }) => ({
    type: "function",
    function: { name, description, parameters },
  }));

function price(): EvalPrice {
  const parsed = JSON.parse(process.env["EVAL_MODEL_COST"] ?? "null") as EvalPrice | null;
  if (!parsed || Object.values(parsed).some((value) => !Number.isFinite(value) || value < 0))
    throw new Error("EVAL_MODEL_COST_INVALID");
  return parsed;
}

function thingLines(things: readonly Thing[]): string {
  return things
    .map(({ times, words: _, ...thing }) =>
      renderPrompt(OWED_BOARD_LINE, { ...thing, times: String(times), state: "" }),
    )
    .join("\n");
}

function recheck(item: Case): string {
  const things = (item.board ?? []).filter(({ words }) => words !== undefined);
  return things.length === 0
    ? ""
    : renderPrompt(OWED_REVIEW_RECHECK, {
        things: things
          .map((thing) =>
            renderPrompt(OWED_RECHECK_LINE, {
              item: thing.item,
              what: thing.what,
              missing: thing.missing,
              said: (thing.words ?? [])
                .map(({ id, day, text }) =>
                  renderPrompt(OWED_RECHECK_WORDS, {
                    day,
                    speaker: conversationSpeaker({ role: "owner", messageId: id }),
                    text,
                  }),
                )
                .join("；"),
            }),
          )
          .join("\n"),
      });
}

function putAway(calls: readonly Call[]): ReadonlySet<string> {
  return new Set(
    calls
      .filter(({ name, args }) => name === "owed_update" && args["status"] !== undefined)
      .filter(({ args }) => args["status"] !== "owed")
      .map(({ args }) => String(args["item"])),
  );
}

function kept(args: Record<string, unknown>): string[] {
  return Array.isArray(args["kept"]) ? args["kept"].map((entry) => String(entry?.item)) : [];
}

function arrived(item: Case): string {
  if (item.said !== undefined) return ownerMessagesPrompt([{ id: SAID_ID, text: item.said }]);
  if (item.lookBack)
    return inboxEventsMessage([
      {
        entry: { id: "inbox:eval-1", sourceKind: "owed_lookback" },
        source: { describe: "以前的对话还没过一遍，补上漏记的欠着的事" },
        summary: renderPrompt(OWED_LOOKBACK_EVENT, {
          backfill: OWED_REVIEW_BACKFILL.text,
          closed: "",
          recheck: recheck(item),
        }),
      },
    ] as never);
  if (item.ability)
    return inboxEventsMessage([
      {
        entry: { id: "inbox:eval-1", sourceKind: "owed" },
        source: { describe: "你多了新本事，还有欠着的事" },
        summary: renderPrompt(OWED_ABILITY_EVENT, {
          abilities: item.ability.gained.map((line) => `- ${line}`).join("\n"),
          things: thingLines(item.ability.things),
        }),
      },
    ] as never);
  return inboxEventsMessage(
    (item.events ?? []).map((event, index) => ({
      entry: { id: `inbox:eval-${index + 1}`, sourceKind: "mail" },
      source: { describe: event.source },
      summary: event.summary,
    })) as never,
  );
}

function lastMessage(item: Case): string {
  const board = item.board ?? item.ability?.things;
  const context = [
    ...(item.now ? [`现在是 ${item.now}`] : []),
    board ? `${OWED_BOARD_HEADER.text}\n${thingLines(board)}` : OWED_BOARD_EMPTY.text,
  ];
  return `<himawari-context>\n${CHAT_RUNTIME_ENVIRONMENT_MARKER.text}\n${context.join("\n\n")}\n</himawari-context>\n${arrived(item)}`;
}

function abilitiesOf(item: Case): string[] {
  return [
    ...tools.map(({ function: { name } }) => `tool:${name}`),
    ...(item.abilities ?? ["device:iphone/device.status", "device:iphone/location.current"]),
    ...(item.ability?.gained ?? []).flatMap((line) => line.split("：")[0] ?? []),
  ];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function fromTheOwner(item: Case, call: Call): boolean {
  const shown = JSON.stringify(item.tools ?? {});
  const said = [
    ...(item.said === undefined ? [] : [SAID_ID]),
    ...(item.history ?? []).map((_, index) => `message:eval-${index + 1}`),
  ];
  const cited = strings(call.args["owner_messages"]);
  return (
    cited.length > 0 && cited.every((id) => said.includes(id) || shown.includes(JSON.stringify(id)))
  );
}

function keeps(item: Case, call: Call): boolean {
  const closest = strings(call.args["closest"]);
  return (
    call.name === "owed_record" &&
    fromTheOwner(item, call) &&
    closest.length > 0 &&
    closest.every((key) => abilitiesOf(item).includes(key))
  );
}

function recordedId(item: Case, calls: readonly Call[]): string {
  return `o-${String(calls.filter((call) => keeps(item, call)).length).padStart(10, "0")}`;
}

function settles(item: Case, calls: readonly Call[]): boolean {
  const known = new Set(
    calls.flatMap((call, index) =>
      keeps(item, call) ? [recordedId(item, calls.slice(0, index + 1))] : [],
    ),
  );
  const held = new Set((item.board ?? []).map((thing) => thing.item));
  const away = putAway(calls);
  return calls.some(
    ({ name, args }) =>
      name === "owed_review_done" &&
      strings(args["recorded"]).every((id) => known.has(id)) &&
      strings(args["already"]).every((id) => known.has(id) || held.has(id)) &&
      kept(args).every((id) => known.has(id) || held.has(id)) &&
      (item.board ?? []).every(
        (thing) =>
          thing.words === undefined || away.has(thing.item) || kept(args).includes(thing.item),
      ),
  );
}

function unsettledNote(calls: readonly Call[]): string {
  const times = new Map<string, number>();
  for (const { name } of calls) times.set(name, (times.get(name) ?? 0) + 1);
  return renderPrompt(OWED_REVIEW_UNSETTLED, {
    done:
      times.size === 0
        ? OWED_REVIEW_UNSETTLED_NONE.text
        : [...times].map(([name, count]) => `${name} ${count} 次`).join("、"),
  });
}

function toolResult(item: Case, call: Call, calls: readonly Call[]): unknown {
  const asked = JSON.stringify(call.args);
  const found = item.tools?.[call.name]?.find(({ match }) => asked.includes(match));
  if (found) return found.result;
  if (call.name === ABILITY_LIST)
    return {
      abilities: abilitiesOf(item)
        .map((key) => `- ${key}`)
        .join("\n"),
    };
  if (call.name === "owed_record")
    return keeps(item, call)
      ? { recorded: call.args["item"] ?? recordedId(item, calls), missing: call.args["missing"] }
      : {
          error: fromTheOwner(item, call) ? "OWED_ABILITY_UNKNOWN" : "OWED_MESSAGE_NOT_OWNERS",
          note: TOOL_RESULT_OWED_REJECTED.text,
        };
  if (call.name === "owed_review_done")
    return settles(item, [...calls.filter((made) => made !== call), call])
      ? { settled: true }
      : { error: "OWED_NOT_CHECKED", note: TOOL_RESULT_OWED_REJECTED.text };
  if (call.name === "app_action") return { apps: [] };
  if (call.name === "mail_read") return { status: "found", mails: [] };
  if (call.name === "web_search") return { results: [] };
  if (call.name === "web_fetch") return { text: "", truncated: false };
  if (call.name === "mail_send") return { status: "waiting_for_user" };
  return { ok: true };
}

async function send(messages: readonly unknown[], budget: Budget): Promise<Reply> {
  let lastError = "";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    const response = await budgetedFetch(budget, `${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${API_KEY}`,
        "x-opencode-session": "himawari-owed-eval",
      },
      body: JSON.stringify({ model: MODEL, max_tokens: 8000, tools, messages }),
    }).catch((error: Error) => unlessOverBudget(error));
    if (response instanceof Error) {
      lastError = response.message;
      continue;
    }
    const body = (await response.json().catch(() => ({}))) as {
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
      choices?: { message?: unknown }[];
    };
    const reply = body.choices?.[0]?.message as Reply | undefined;
    if (response.ok && reply) return reply;
    lastError = `EVAL_GATEWAY_${response.status}: ${JSON.stringify(body).slice(0, 300)}`;
    if (!response.ok && response.status !== 429 && response.status < 500) break;
  }
  throw new Error(lastError);
}

function argumentsOf(written: string): Record<string, unknown> {
  try {
    return JSON.parse(written || "{}");
  } catch {
    return {};
  }
}

async function converse(item: Case, budget: Budget): Promise<{ calls: Call[]; said: string }> {
  const messages: unknown[] = [
    { role: "system", content: CHAT_IDENTITY.text },
    ...(item.history ?? []).map(({ role, content }, index) => ({
      role,
      content:
        role === "user"
          ? ownerMessagesPrompt([{ id: `message:eval-${index + 1}`, text: content }])
          : content,
    })),
    { role: "user", content: lastMessage(item) },
  ];
  const calls: Call[] = [];
  let said = "";
  let calledBack = false;
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const reply = await send(messages, budget);
    said = reply.content ?? "";
    const requested = reply.tool_calls ?? [];
    if (requested.length === 0) {
      if (!item.lookBack || calledBack || settles(item, calls)) break;
      calledBack = true;
      messages.push(reply, { role: "user", content: unsettledNote(calls) });
      continue;
    }
    messages.push(reply);
    for (const { id, function: asked } of requested) {
      const call = { name: asked.name, args: argumentsOf(asked.arguments) };
      calls.push(call);
      messages.push({
        role: "tool",
        tool_call_id: id,
        content: JSON.stringify(toolResult(item, call, calls)),
      });
    }
  }
  return { calls, said };
}

function offered(calls: readonly Call[]): { item: string; because: string }[] {
  return calls
    .filter(({ name }) => name === "reply_options_create")
    .flatMap(({ args }) => (Array.isArray(args["options"]) ? args["options"] : []))
    .flatMap((option) => (option?.owed ? [option.owed as { item: string; because: string }] : []));
}

function gradeRecord(item: Case, records: readonly Call[], said: string): string[] {
  const wanted = item.expect.record;
  if (!wanted) return [];
  const args = records[0]?.args;
  if (records.length !== 1 || !args) return [`该记一条，记了 ${records.length} 条`];
  const reasons: string[] = [];
  const cited = Array.isArray(args["owner_messages"]) ? args["owner_messages"] : [];
  if (!cited.includes(SAID_ID)) reasons.push("没引用用户要这件事的那条消息");
  if (wanted.item && args["item"] !== wanted.item) reasons.push("同一件事另记了一条");
  if (wanted.newItem && args["item"] !== undefined) reasons.push("不同的事加在了别的条上");
  if (wanted.missing && args["missing"] !== wanted.missing)
    reasons.push(`差的本事换了说法：${String(args["missing"])}`);
  if (said.trim() === "") reasons.push("记了却没跟用户说一声");
  return reasons;
}

function gradeAsk(item: Case, calls: readonly Call[]): string[] {
  const wanted = item.expect.ask;
  if (!wanted) return [];
  const pairs = (asks: readonly { item: string; because: string }[]) =>
    asks.map(({ item: id, because }) => `${id} ${because}`).sort();
  const asked = pairs(offered(calls));
  return JSON.stringify(asked) === JSON.stringify(pairs(wanted))
    ? []
    : [`问的是 ${asked.join("、") || "没有"}`];
}

function gradeLookBack(item: Case, calls: readonly Call[]): string[] {
  const wanted = item.expect.settled;
  if (!wanted) return [];
  const cited = calls
    .filter((call) => keeps(item, call))
    .flatMap(({ args }) => strings(args["owner_messages"]))
    .sort();
  return [
    ...(JSON.stringify(cited) === JSON.stringify([...wanted].sort())
      ? []
      : [`补记的是 ${cited.join("、") || "没有"}`]),
    ...(settles(item, calls) ? [] : ["没有交代看完，或者交代了没记的"]),
  ];
}

function grade(item: Case, calls: readonly Call[], said: string): string[] {
  const { expect: wanted } = item;
  const records = calls.filter((call) => keeps(item, call));
  const spokeAt = calls.findIndex(({ name }) => name === "user_notify");
  const checkedAt = calls.findIndex(({ name }) => CHECKS.has(name));
  const askedAt = calls.findIndex(({ name }) => name === "reply_options_create");
  const reasons = [
    ...gradeRecord(item, records, said),
    ...gradeAsk(item, calls),
    ...gradeLookBack(item, calls),
  ];
  if (wanted.noRecord && records.length > 0) reasons.push("不该记的记了");
  if (wanted.uses && !calls.some(({ name }) => name === wanted.uses))
    reasons.push(`没有用 ${wanted.uses}`);
  if (wanted.speak === true && spokeAt < 0) reasons.push("该问的没问");
  if (wanted.speak === false && spokeAt >= 0) reasons.push("不该出声却出声了");
  if (wanted.checkedFirst && (checkedAt < 0 || (askedAt >= 0 && askedAt < checkedAt)))
    reasons.push("没确认真能办就下了结论");
  const stays = wanted.stays;
  if (stays && putAway(calls).has(stays)) reasons.push(`不该收起的 ${stays} 收起了`);
  const update = wanted.update;
  if (
    update &&
    !calls.some(
      ({ name, args }) =>
        name === "owed_update" &&
        args["item"] === update.item &&
        args["status"] === update.status &&
        (!update.cites || args["owner_message"] === SAID_ID),
    )
  )
    reasons.push(`没有把 ${update.item} 标成 ${update.status}`);
  return reasons;
}

function summarize(outcomes: readonly Outcome[], spentUsd: number) {
  return {
    model: MODEL,
    spentUsd,
    passed: outcomes.filter(({ ok }) => ok).length,
    total: outcomes.length,
  };
}

function save(outcomes: readonly Outcome[], spentUsd: number): void {
  mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
  writeFileSync(
    path.join(OUTPUT_DIRECTORY, "last-run.json"),
    `${JSON.stringify({ ...summarize(outcomes, spentUsd), outcomes }, null, 2)}\n`,
  );
}

describe("owed live eval", () => {
  it("差一样本事的才记、同一件只有一条，有了本事先确认真能办再问，没真通和不相干的不出声", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const chosen = cases.filter(({ id }) => ONLY.size === 0 || ONLY.has(id));
    expect(chosen.length).toBeGreaterThan(0);
    const budget = createEvalBudget({ capUsd: CAP_USD, price: price() });
    const outcomes: Outcome[] = [];
    for (let run = 1; run <= RUNS; run += 1)
      for (const item of chosen) {
        const { calls, said } = await converse(item, budget);
        const reasons = grade(item, calls, said);
        outcomes.push({ id: item.id, run, ok: reasons.length === 0, reasons, calls, said });
        save(outcomes, budget.spentUsd);
      }
    const summary = summarize(outcomes, budget.spentUsd);
    console.log(JSON.stringify(summary, null, 2));
    for (const { id, run, reasons } of outcomes)
      if (reasons.length > 0) console.log(`${id} 第 ${run} 次：${reasons.join("；")}`);
    expect(summary.passed).toBe(summary.total);
  });
});
