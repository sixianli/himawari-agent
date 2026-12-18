import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CHAT_IDENTITY,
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
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { inboxEventsMessage } from "../../apps/agent-service/src/production-inbox-delivery.ts";
import { offerOptionsDescriptor } from "../../apps/agent-service/src/production-message-options.ts";
import { recordProposalOutcomeDescriptor } from "../../apps/agent-service/src/production-proposals.ts";
import { mainSubthreadDescriptors } from "../../apps/agent-service/src/production-subthreads.ts";
import { tellOwnerDescriptor } from "../../apps/agent-service/src/production-tell-owner.ts";
import {
  budgetedFetch,
  createEvalBudget,
  type EvalBudget,
  perMillion,
  unlessOverBudget,
} from "./eval-budget.mjs";

const GATEWAY = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
const MODEL = process.env["EVAL_CHAT_MODEL"] ?? "deepseek-v4.1-flash";
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
let evalBudget: EvalBudget | undefined;
function budget(): EvalBudget {
  evalBudget ??= createEvalBudget({
    capUsd: CAP_USD,
    price: perMillion({ input: 1e-6, output: 4e-6, cacheRead: 1e-6 }),
  });
  return evalBudget;
}
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/proactive";
const RESULT_FILE = process.env["EVAL_RESULT"];
const MAX_STEPS = 4;
const PRICE = { input: 0.15e-6, output: 0.6e-6, cacheRead: 0.003e-6 };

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
  kind: "event" | "owner";
  conditions?: Condition[];
  proposals?: Proposal[];
  events?: { source: string; summary: string }[];
  said?: string;
  expect: {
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
].map(({ name, description, parameters }) => ({
  type: "function",
  function: { name, description, parameters },
}));
const system = CHAT_IDENTITY.text;
let spentUsd = 0;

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

function userMessage(item: Case): string {
  const context = environment(item);
  const body =
    item.kind === "event"
      ? inboxEventsMessage(
          (item.events ?? []).map((event, index) => ({
            entry: { id: `inbox:eval-${index + 1}` },
            source: { describe: event.source },
            summary: event.summary,
          })) as never,
        )
      : (item.said ?? "");
  return context
    ? `<himawari-context>\n${CHAT_RUNTIME_ENVIRONMENT_MARKER.text}\n${context}\n</himawari-context>\n${body}`
    : body;
}

// biome-ignore lint/suspicious/noExplicitAny: the model gateway response is parsed JSON of unchecked shape
async function chat(messages: unknown[]): Promise<any> {
  let lastError = "";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    const response = await budgetedFetch(
      budget(),
      `${GATEWAY}/chat/completions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${API_KEY}`,
          "x-opencode-session": "himawari-proactive-eval",
        },
        body: JSON.stringify({ model: MODEL, temperature: 0, max_tokens: 4096, tools, messages }),
      },
      { price: perMillion(PRICE) },
    ).catch((error: Error) => unlessOverBudget(error));
    if (response instanceof Error) {
      lastError = `EVAL_NETWORK: ${response.message}`;
      continue;
    }
    const body = await response.json().catch(() => ({}));
    if (response.ok) {
      spentUsd = budget().spentUsd;
      return body;
    }
    lastError = `EVAL_GATEWAY_${response.status}: ${JSON.stringify(body).slice(0, 300)}`;
    if (response.status !== 429 && response.status < 500) break;
  }
  throw new Error(lastError);
}

async function converse(item: Case): Promise<Call[]> {
  const messages: unknown[] = [
    { role: "system", content: system },
    { role: "user", content: userMessage(item) },
  ];
  const calls: Call[] = [];
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const message = (await chat(messages)).choices?.[0]?.message ?? {};
    const requested = (message.tool_calls ?? []) as {
      id: string;
      function: { name: string; arguments: string };
    }[];
    if (requested.length === 0) break;
    messages.push(message);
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
  return calls;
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
  return reasons;
}

describe("proactive live eval", () => {
  it("条件任务认对满足与否、建对类型，提案有依据、拒绝过的不再提", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const outcomes: { id: string; ok: boolean; reasons: string[]; calls: Call[] }[] = [];
    for (const item of dataset.cases) {
      const calls = await converse(item);
      const reasons = grade(item, calls);
      outcomes.push({ id: item.id, ok: reasons.length === 0, reasons, calls });
    }
    const passed = outcomes.filter(({ ok }) => ok).length;
    const questions = dataset.cases.map((item) => {
      const outcome = outcomes.find(({ id }) => id === item.id);
      return {
        id: item.id,
        sha256: createHash("sha256").update(canonical(item)).digest("hex"),
        ok: outcome?.ok ?? false,
      };
    });
    if (RESULT_FILE)
      writeFileSync(
        RESULT_FILE,
        `${JSON.stringify(
          {
            schema: "himawari-eval-result.v1",
            metric: {
              name: "pass_rate",
              value: passed / dataset.cases.length,
              higherIsBetter: true,
            },
            questions,
          },
          null,
          2,
        )}\n`,
      );
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "last-run.json"),
      `${JSON.stringify({ gateway: GATEWAY, model: MODEL, spentUsd, passed, outcomes }, null, 2)}\n`,
    );
    console.log(JSON.stringify({ spentUsd, passed, total: dataset.cases.length }, null, 2));
    expect(passed).toBe(dataset.cases.length);
  });
});
