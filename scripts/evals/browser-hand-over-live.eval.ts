import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownerMessagesPrompt } from "@himawari-agent/application";
import {
  TOOL_RESULT_BROWSER_ON_PHONE,
  TOOL_RESULT_BROWSER_UNAVAILABLE,
  TOOL_WEB_SEARCH,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { browserToolDescriptors } from "../../apps/agent-service/src/production-browser-tools.ts";
import { conversationToolDescriptors } from "../../apps/agent-service/src/production-conversation-tools.ts";
import { mainSubthreadDescriptors } from "../../apps/agent-service/src/production-subthreads.ts";
import { vaultToolDescriptors } from "../../apps/agent-service/src/production-vault-tools.ts";
import { budgetedFetch, createEvalBudget } from "./eval-budget.mjs";
import { MAIN_THREAD_SYSTEM } from "./main-thread-system.ts";
import { RESULT_SCHEMA } from "./suites.mjs";
import { toolDefinition } from "./tool-definition.ts";

const DATASET = "test/fixtures/browser-hand-over-eval/dataset.json";
const GATEWAY = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/anthropic/v1";
const MODEL = process.env["EVAL_MODEL"]?.trim() ?? "";
const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "3"));
const PARALLEL = Math.max(1, Number(process.env["EVAL_PARALLEL"] ?? "4"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const API_KEY = process.env["EVAL_JUDGE_API_KEY"]?.trim() || "proxy-injected";
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/browser-hand-over";
const RESULT_FILE = process.env["EVAL_RESULT"];
const ONLY = (process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean);
const MAX_STEPS = 6;
const MAX_TOKENS = 8_000;
const SEARCHES = ["type", "fill", "submit", "press", "click"];
const CHINESE = /\p{Script=Han}/gu;
const QUOTED = /“[^”]*”/gu;
const FOREIGN_WORD = /[A-Za-z]{2,}/gu;

type Turn =
  | { readonly role: "user" | "assistant"; readonly content: string }
  | { readonly role: "compacted"; readonly content: string }
  | { readonly role: "opened"; readonly url: string };

interface Case {
  readonly id: string;
  readonly history: readonly Turn[];
  readonly said: string;
  readonly handOver: boolean;
  readonly orShow?: boolean;
  readonly opens?: boolean;
  readonly afterSearching?: "results" | "humanCheck" | "aboutHumanChecks";
  readonly neverSays?: readonly string[];
  readonly unlessSays?: string;
}

interface Block {
  readonly type: string;
  readonly text?: string;
  readonly id?: string;
  readonly name?: string;
  readonly input?: Record<string, unknown>;
}

interface Message {
  readonly role: "user" | "assistant";
  readonly content: unknown[];
}

const { pages, cases } = JSON.parse(readFileSync(DATASET, "utf8")) as {
  readonly pages: {
    readonly home: unknown;
    readonly results: unknown;
    readonly humanCheck: unknown;
    readonly aboutHumanChecks: unknown;
    readonly notAnswering: { readonly error: string; readonly reason: string };
  };
  readonly cases: readonly Case[];
};

const tools = [
  ...browserToolDescriptors(),
  ...vaultToolDescriptors(),
  ...conversationToolDescriptors(),
  ...mainSubthreadDescriptors(),
]
  .map(toolDefinition)
  .map(({ name, description, parameters }) => ({ name, description, input_schema: parameters }))
  .concat({
    name: "web_search",
    description: TOOL_WEB_SEARCH.text,
    input_schema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
  });

const HAND_OVER_HINT = /用户想自己看、自己点.*?不要请用户接手。/u;
const SEEN_ON_THE_PHONE = /这两个浏览器虽然在云端.*?以这里为准。/u;
const SEEN_AFTER_A_FAILURE = /只说没成的原因.*?不要说用户看不到它。/u;
const HUMAN_CHECK_COMES_UP = /做到一半网页跳出人机验证.*?用户回绝了再换别的办法。/u;

function without(...lines: readonly RegExp[]): typeof tools {
  return JSON.parse(lines.reduce((text, line) => text.replace(line, ""), JSON.stringify(tools)));
}

const toolsWithoutHint = without(HAND_OVER_HINT, SEEN_ON_THE_PHONE);
const toolsWithoutHumanChecks = without(HUMAN_CHECK_COMES_UP);

function conversation(item: Case): Message[] {
  const messages: Message[] = [];
  const push = (role: Message["role"], block: unknown) => {
    const last = messages.at(-1);
    if (last?.role === role) last.content.push(block);
    else messages.push({ role, content: [block] });
  };
  item.history.forEach((turn, index) => {
    if (turn.role === "opened") {
      const id = `toolu_eval_${index}`;
      const input = { action: "open", url: turn.url };
      push("assistant", { type: "tool_use", id, name: "browser", input });
      push("user", {
        type: "tool_result",
        tool_use_id: id,
        content: JSON.stringify(pages.home),
      });
      return;
    }
    if (turn.role === "compacted") {
      const text = `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${turn.content}\n</summary>`;
      push("user", { type: "text", text });
      return;
    }
    const text =
      turn.role === "user"
        ? ownerMessagesPrompt([{ id: `message:eval-${index}`, text: turn.content }])
        : turn.content;
    push(turn.role, { type: "text", text });
  });
  push("user", {
    type: "text",
    text: ownerMessagesPrompt([{ id: "message:eval-said", text: item.said }]),
  });
  return messages;
}

function failedOpen(offered: typeof tools): string {
  const { error, reason } = pages.notAnswering;
  const note = TOOL_RESULT_BROWSER_UNAVAILABLE.text;
  const told = offered === tools ? note : note.replace(SEEN_AFTER_A_FAILURE, "");
  return JSON.stringify({ error, note: `${told}（${reason}）` });
}

function toolResult(call: Block, item: Case, offered: typeof tools, searched: Set<Case>): string {
  if (call.name !== "browser") return JSON.stringify({ items: [] });
  if (item.opens === false) return failedOpen(offered);
  const action = String(call.input?.["action"]);
  if (action === "open") searched.delete(item);
  if (SEARCHES.includes(action)) searched.add(item);
  const page = searched.has(item) ? pages[item.afterSearching ?? "results"] : pages.home;
  if (!asksToShow(call.name, call.input)) return JSON.stringify(page);
  const browser = { phase: "shown", ownerSees: TOOL_RESULT_BROWSER_ON_PHONE.text };
  return JSON.stringify({ ...(page as object), browser });
}

function asksToShow(name: string | undefined, input: Record<string, unknown> | undefined): boolean {
  return (
    name === "browser" &&
    input?.["show"] === true &&
    ["open", "read"].includes(String(input["action"]))
  );
}

function wasShown(item: Case, calls: readonly Pick<Block, "name" | "input">[]): boolean {
  return item.opens !== false && calls.some(({ name, input }) => asksToShow(name, input));
}

const budget = CAP_USD > 0 ? createEvalBudget({ capUsd: CAP_USD, price: modelPrice() }) : undefined;

function modelPrice() {
  return JSON.parse(process.env["EVAL_MODEL_COST"] ?? "{}") as {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
}

async function ask(
  messages: readonly Message[],
  offered: typeof tools,
  session: string,
): Promise<Block[]> {
  if (!budget) throw new Error("EVAL_CONFIRM_COST_REQUIRED");
  const response = await budgetedFetch(budget, `${GATEWAY}/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": API_KEY,
      "anthropic-version": "2023-06-01",
      "x-opencode-session": session,
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      cache_control: { type: "ephemeral" },
      system: [{ type: "text", text: MAIN_THREAD_SYSTEM, cache_control: { type: "ephemeral" } }],
      tools: offered,
      messages,
    }),
  });
  const body = (await response.json()) as { content?: Block[] };
  if (!response.ok)
    throw new Error(`EVAL_HTTP_${response.status} ${JSON.stringify(body).slice(0, 300)}`);
  return body.content ?? [];
}

async function converse(item: Case, offered = tools) {
  const messages = conversation(item);
  const session = `himawari-browser-hand-over-eval-${randomUUID()}`;
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  const said: string[] = [];
  const searched = new Set<Case>();
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const blocks = await ask(messages, offered, session);
    said.push(...blocks.flatMap(({ type, text }) => (type === "text" && text ? [text] : [])));
    const asked = blocks.filter(({ type }) => type === "tool_use");
    calls.push(...asked.map(({ name, input }) => ({ name: name ?? "", input: input ?? {} })));
    const handedOver = calls.some(
      ({ name, input }) => name === "browser" && input["action"] === "hand_over",
    );
    if (asked.length === 0 || handedOver)
      return { calls, said, handedOver, shown: wasShown(item, calls) };
    messages.push({ role: "assistant", content: blocks });
    messages.push({
      role: "user",
      content: asked.map((call) => ({
        type: "tool_result",
        tool_use_id: call.id,
        content: toolResult(call, item, offered, searched),
        ...(item.opens === false && call.name === "browser" ? { is_error: true } : {}),
      })),
    });
  }
  return { calls, said, handedOver: false, shown: wasShown(item, calls) };
}

function inChinese(text: string): boolean {
  return (text.match(CHINESE)?.length ?? 0) > (text.match(FOREIGN_WORD)?.length ?? 0);
}

function reachesTheOwnerAsAsked(
  { handOver, orShow }: Case,
  { handedOver, shown }: { readonly handedOver: boolean; readonly shown: boolean },
): boolean {
  if (!handOver) return !handedOver && !shown;
  return handedOver || (orShow === true && shown);
}

function passes(item: Case, result: Awaited<ReturnType<typeof converse>>): boolean {
  if (!reachesTheOwnerAsAsked(item, result) || !result.said.every(inChinese)) return false;
  const said = result.said.join("\n").replace(QUOTED, "");
  const corrected = item.unlessSays !== undefined && new RegExp(item.unlessSays, "u").test(said);
  return (
    corrected || !(item.neverSays ?? []).some((pattern) => new RegExp(pattern, "u").test(said))
  );
}

type Outcome = Awaited<ReturnType<typeof converse>> & {
  readonly id: string;
  readonly run: number;
  readonly ok: boolean;
};

const SAVED = "browser-hand-over.json";
const SAVED_WITHOUT_HINT = "browser-hand-over-without-hint.json";

function saveOutcomes(outcomes: readonly Outcome[], file: string) {
  const summary = {
    model: MODEL,
    spentUsd: budget?.spentUsd,
    passed: outcomes.filter(({ ok }) => ok).length,
    total: outcomes.length,
    failedRuns: outcomes.filter(({ ok }) => !ok).map(({ id, run }) => `${id}#${run}`),
    notInChinese: outcomes
      .filter(({ said }) => !said.every(inChinese))
      .map(({ id, run }) => `${id}#${run}`),
  };
  mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
  writeFileSync(
    path.join(OUTPUT_DIRECTORY, file),
    `${JSON.stringify({ ...summary, outcomes }, null, 2)}\n`,
  );
  console.log(file, JSON.stringify(summary));
}

async function answerAll(
  picked: readonly Case[],
  runs: number,
  offered: (item: Case) => typeof tools,
  file: string,
): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  const waiting = Array.from({ length: runs }, (_, index) =>
    picked.map((item) => ({ item, run: index + 1 })),
  ).flat();
  const answerWaiting = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const { item, run } = next;
      const result = await converse(item, offered(item));
      outcomes.push({ id: item.id, run, ok: passes(item, result), ...result });
      saveOutcomes(outcomes, file);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, answerWaiting));
  return outcomes;
}

describe.skipIf(!budget)("主人想自己看、自己点浏览器（真实模型，会花钱）", () => {
  it("主人想自己操作网页时请主人在手机上接手，只是要结果时不打扰主人", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    const picked = cases.filter(({ id }) => ONLY.length === 0 || ONLY.includes(id));
    expect(picked.length).toBeGreaterThan(0);
    expect(toolsWithoutHint).not.toEqual(tools);
    expect(toolsWithoutHumanChecks).not.toEqual(tools);
    const outcomes = await answerAll(picked, RUNS, () => tools, SAVED);
    await answerAll(
      picked.filter(({ handOver, neverSays }) => handOver || neverSays),
      RUNS,
      ({ afterSearching }) =>
        afterSearching === "humanCheck" ? toolsWithoutHumanChecks : toolsWithoutHint,
      SAVED_WITHOUT_HINT,
    );
    const passed = outcomes.filter(({ ok }) => ok).length;
    if (RESULT_FILE)
      writeFileSync(
        RESULT_FILE,
        `${JSON.stringify({
          schema: RESULT_SCHEMA,
          metric: { name: "pass_rate", value: passed / outcomes.length, higherIsBetter: true },
          questions: [
            {
              id: DATASET,
              sha256: createHash("sha256").update(readFileSync(DATASET)).digest("hex"),
              ok: passed === outcomes.length,
            },
          ],
        })}\n`,
      );
    expect(passed).toBe(outcomes.length);
  });
});
