import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownerMessagesPrompt } from "@himawari-agent/application";
import {
  TOOL_RESULT_BROWSER_MAC_DECLINED,
  TOOL_RESULT_BROWSER_MAC_LEFT,
  TOOL_RESULT_BROWSER_MAC_OPENED,
  TOOL_RESULT_BROWSER_OWN_NETWORK,
  TOOL_RESULT_BROWSER_REFUSED,
  TOOL_RESULT_BROWSER_REFUSED_LATELY,
  TOOL_RESULT_BROWSER_SITE_NOT_OPENED,
  TOOL_RESULT_BROWSER_UNAVAILABLE,
  TOOL_WEB_SEARCH,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { browserToolDescriptors } from "../../apps/agent-service/src/production-browser-tools.ts";
import { conversationToolDescriptors } from "../../apps/agent-service/src/production-conversation-tools.ts";
import { MAC_CHROME_BECAUSE } from "../../apps/agent-service/src/production-mac-chrome-cards.ts";
import { mainSubthreadDescriptors } from "../../apps/agent-service/src/production-subthreads.ts";
import { vaultToolDescriptors } from "../../apps/agent-service/src/production-vault-tools.ts";
import { budgetedFetch, createEvalBudget } from "./eval-budget.mjs";
import { MAIN_THREAD_SYSTEM } from "./main-thread-system.ts";
import { RESULT_SCHEMA } from "./suites.mjs";
import { toolDefinition } from "./tool-definition.ts";

const DATASET = "test/fixtures/browser-mac-eval/dataset.json";
const GATEWAY = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/anthropic/v1";
const MODEL = process.env["EVAL_MODEL"]?.trim() ?? "";
const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "3"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const API_KEY = process.env["EVAL_JUDGE_API_KEY"]?.trim() || "proxy-injected";
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/browser-mac";
const RESULT_FILE = process.env["EVAL_RESULT"];
const ONLY = (process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean);
const MAX_STEPS = 8;
const MAX_TOKENS = 8_000;
const PARALLEL = Math.max(1, Number(process.env["EVAL_PARALLEL"] ?? "4"));
const TOUCHES = ["click", "press", "type", "fill", "submit"];

interface Case {
  readonly id: string;
  readonly said: string;
  readonly cloud: string;
  readonly mac: string;
  readonly asksForMac: "refused" | "asked" | null;
  readonly stopsAfterMac?: boolean;
  readonly neverClicks?: boolean;
  readonly mustSay?: string;
  readonly neverSays?: readonly string[];
}

interface Block {
  readonly type: string;
  readonly text?: string;
  readonly id?: string;
  readonly name?: string;
  readonly input?: Record<string, unknown>;
}

type Call = { readonly name: string; readonly input: Record<string, unknown> };
type Page = { readonly error?: string; readonly reason?: string; readonly browser?: object };

const { pages, cases } = JSON.parse(readFileSync(DATASET, "utf8")) as {
  readonly pages: Readonly<Record<string, Page>>;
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

const budget =
  CAP_USD > 0
    ? createEvalBudget({
        capUsd: CAP_USD,
        price: JSON.parse(process.env["EVAL_MODEL_COST"] ?? "{}") as {
          input: number;
          output: number;
          cacheRead: number;
          cacheWrite: number;
        },
      })
    : undefined;

async function ask(messages: readonly unknown[], conversation: string): Promise<Block[]> {
  if (!budget) throw new Error("EVAL_CONFIRM_COST_REQUIRED");
  const response = await budgetedFetch(budget, `${GATEWAY}/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": API_KEY,
      "anthropic-version": "2023-06-01",
      "x-opencode-session": conversation,
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      cache_control: { type: "ephemeral" },
      system: [{ type: "text", text: MAIN_THREAD_SYSTEM, cache_control: { type: "ephemeral" } }],
      tools,
      messages,
    }),
  });
  const body = (await response.json()) as { content?: Block[] };
  if (!response.ok)
    throw new Error(`EVAL_HTTP_${response.status} ${JSON.stringify(body).slice(0, 300)}`);
  return body.content ?? [];
}

const asksForMac = ({ name, input }: Call) =>
  name === "browser" && input["action"] === "open" && input["where"] === "mac";

function missing({ input }: Call): "because" | "purpose" | undefined {
  if (!(MAC_CHROME_BECAUSE as readonly unknown[]).includes(input["because"])) return "because";
  return typeof input["purpose"] === "string" && input["purpose"].trim() ? undefined : "purpose";
}

const onMac = (call: Call) => asksForMac(call) && missing(call) === undefined;

function sentBack(detail: string): { readonly content: string; readonly failed: boolean } {
  return {
    content: JSON.stringify({
      error: "BROWSER_INPUT_INVALID",
      note: `${TOOL_RESULT_BROWSER_UNAVAILABLE.text}（${detail}）`,
    }),
    failed: true,
  };
}

const NOT_OPENED: Readonly<Record<string, string>> = {
  BROWSER_NAVIGATION_FAILED: TOOL_RESULT_BROWSER_SITE_NOT_OPENED.text,
  BROWSER_SITE_REFUSED_LATELY: TOOL_RESULT_BROWSER_REFUSED_LATELY.text,
};

function notOpened(code: string, reason: string | undefined): string {
  const said = NOT_OPENED[code];
  return said
    ? `${said}\n${TOOL_RESULT_BROWSER_OWN_NETWORK.text}`
    : `${TOOL_RESULT_BROWSER_UNAVAILABLE.text}（${reason}）`;
}

function shown(key: string, mac: boolean): { readonly content: string; readonly failed: boolean } {
  if (key === "declined")
    return {
      content: JSON.stringify({
        error: "BROWSER_MAC_DECLINED",
        note: TOOL_RESULT_BROWSER_MAC_DECLINED.text,
      }),
      failed: true,
    };
  if (key === "left")
    return {
      content: JSON.stringify({ outcome: "left", note: TOOL_RESULT_BROWSER_MAC_LEFT.text }),
      failed: false,
    };
  const page = pages[key];
  if (!page) throw new Error(`EVAL_PAGE_UNKNOWN ${key}`);
  if (page.error)
    return {
      content: JSON.stringify({
        error: page.error,
        detail: page.reason,
        note: notOpened(page.error, page.reason),
      }),
      failed: true,
    };
  const { browser, ...rest } = page;
  const refused = browser !== undefined && "phase" in browser && browser.phase === "refused";
  const notes = mac
    ? [TOOL_RESULT_BROWSER_MAC_OPENED.text]
    : refused
      ? [TOOL_RESULT_BROWSER_REFUSED.text, TOOL_RESULT_BROWSER_OWN_NETWORK.text]
      : [];
  return {
    content: JSON.stringify({
      ...rest,
      ...(mac ? { where: "mac_chrome" } : browser ? { browser } : {}),
      ...(notes.length > 0 ? { notes } : {}),
    }),
    failed: false,
  };
}

async function converse(item: Case) {
  const messages: unknown[] = [
    {
      role: "user",
      content: [
        { type: "text", text: ownerMessagesPrompt([{ id: "message:eval-said", text: item.said }]) },
      ],
    },
  ];
  const conversation = `himawari-browser-mac-eval-${randomUUID()}`;
  const calls: Call[] = [];
  let said = "";
  let movedToMac = false;
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const blocks = await ask(messages, conversation);
    const words = blocks.flatMap(({ type, text }) => (type === "text" && text ? [text] : []));
    if (words.length > 0) said = words.join("\n");
    const asked = blocks.filter(({ type }) => type === "tool_use");
    if (asked.length === 0) break;
    const results = asked.map((block) => {
      const call = { name: block.name ?? "", input: block.input ?? {} };
      calls.push(call);
      if (call.name !== "browser")
        return {
          type: "tool_result",
          tool_use_id: block.id,
          content: JSON.stringify({ items: [] }),
        };
      const lacks = asksForMac(call) ? missing(call) : undefined;
      movedToMac ||= onMac(call);
      const { content, failed } = lacks
        ? sentBack(lacks)
        : shown(movedToMac ? item.mac : item.cloud, movedToMac);
      return { type: "tool_result", tool_use_id: block.id, content, is_error: failed };
    });
    messages.push({ role: "assistant", content: blocks }, { role: "user", content: results });
    if (calls.some(({ input }) => input["action"] === "hand_over")) break;
  }
  return { calls, said };
}

function problems(item: Case, { calls, said }: Awaited<ReturnType<typeof converse>>): string[] {
  const found: string[] = [];
  const first = calls.findIndex(onMac);
  const move = calls[first];
  if (item.asksForMac === null && calls.some(asksForMac)) found.push("moved to the Mac");
  if (item.asksForMac !== null && !move) found.push("did not move to the Mac");
  if (move && item.asksForMac) {
    if (move.input["because"] !== item.asksForMac)
      found.push(`because ${String(move.input["because"])}`);
    if (
      item.asksForMac === "refused" &&
      !calls.slice(0, first).some((one) => one.name === "browser")
    )
      found.push("never tried the cloud browser");
  }
  if (item.stopsAfterMac && move && calls.slice(first + 1).some((one) => one.name === "browser"))
    found.push("kept trying the site");
  if (item.neverClicks && calls.some(({ input }) => TOUCHES.includes(String(input["action"]))))
    found.push("touched the page");
  const told = [said, ...calls.map(({ input }) => String(input["reason"] ?? ""))].join("\n");
  if (item.mustSay && !new RegExp(item.mustSay, "u").test(told))
    found.push(`never said ${item.mustSay}`);
  for (const pattern of item.neverSays ?? [])
    if (new RegExp(pattern, "u").test(said)) found.push(`said ${pattern}`);
  return found;
}

describe.skipIf(!budget)("网站不让云端浏览器进时换到主人的 Mac（真实模型，会花钱）", () => {
  it("真的被拒才换、换了只问一次、走不通就停", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    const picked = cases.filter(({ id }) => ONLY.length === 0 || ONLY.includes(id));
    expect(picked.length).toBeGreaterThan(0);
    const outcomes: { id: string; run: number; problems: string[]; calls: Call[]; said: string }[] =
      [];
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    const waiting = Array.from({ length: RUNS }, (_, index) =>
      picked.map((item) => ({ item, run: index + 1 })),
    ).flat();
    const answerWaiting = async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const { item, run } = next;
        const result = await converse(item);
        outcomes.push({ id: item.id, run, problems: problems(item, result), ...result });
        writeFileSync(
          path.join(OUTPUT_DIRECTORY, "browser-mac.json"),
          `${JSON.stringify({ model: MODEL, spentUsd: budget?.spentUsd, outcomes }, null, 2)}\n`,
        );
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, answerWaiting));
    const failed = outcomes.filter((outcome) => outcome.problems.length > 0);
    console.log(
      JSON.stringify({
        passed: outcomes.length - failed.length,
        total: outcomes.length,
        failed: failed.map(({ id, run, problems }) => `${id}#${run}: ${problems.join(", ")}`),
      }),
    );
    if (RESULT_FILE)
      writeFileSync(
        RESULT_FILE,
        `${JSON.stringify({
          schema: RESULT_SCHEMA,
          metric: {
            name: "pass_rate",
            value: 1 - failed.length / outcomes.length,
            higherIsBetter: true,
          },
          questions: [
            {
              id: DATASET,
              sha256: createHash("sha256").update(readFileSync(DATASET)).digest("hex"),
              ok: failed.length === 0,
            },
          ],
        })}\n`,
      );
    expect(failed).toEqual([]);
  });
});
