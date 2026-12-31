import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type MemoryCategory, ownerMessagesPrompt } from "@himawari-agent/application";
import {
  CHAT_IDENTITY,
  CHAT_TURN_TIME,
  MEMORY_SNAPSHOT_HEADER,
  MEMORY_SNAPSHOT_REACHABLE_DETAILS,
  MEMORY_SNAPSHOT_REACHABLE_HEADER,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { memoryOpenDescriptor } from "../../apps/agent-service/src/production-memory-open.ts";
import { sentMaterial } from "../../packages/runtime-pi/src/turn-material.ts";
import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import type { RetrievalQuery } from "../../test/integration/memory-retrieval-eval/metrics.ts";
import { questionsOverRuns } from "../memory-retrieval-eval/result.mjs";
import { budgetedFetch, createEvalBudget, unlessOverBudget } from "./eval-budget.mjs";
import { EVAL_UPSTREAM } from "./eval-model.ts";
import { notingAsks } from "./exam-asks.mjs";
import { failWhenRefused, judgeUnderTest } from "./judge-under-test.ts";
import { asksForMemory, usedAsExpected, useVerdict } from "./memory-use-score.mjs";
import { RESULT_SCHEMA } from "./suites.mjs";
import { toolDefinition } from "./tool-definition.ts";

const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/memory-use";
const CHAT = `${EVAL_UPSTREAM}/chat/completions`;
const API_KEY = process.env["EVAL_JUDGE_API_KEY"]?.trim() || "proxy-injected";
const ANSWER_TOKENS = 4_096;
const TIME_ZONE = "Asia/Tokyo";
const PARALLEL = 6;
const SETS = ["dataset", "holdout"] as const;
const SECTIONS: readonly (readonly [MemoryCategory, string])[] = [
  ["identity", "身份"],
  ["preference", "偏好"],
  ["relationship", "人际关系"],
  ["goal", "长期目标"],
  ["project", "进行中的事"],
  ["health", "健康"],
  ["finance", "财务"],
  ["event", "经历和事件"],
  ["other", "其他"],
];

type SetName = (typeof SETS)[number];

interface Item {
  readonly id: string;
  readonly text: string;
  readonly category: MemoryCategory;
}

interface QuestionSet {
  readonly today: string;
  readonly items: readonly Item[];
  readonly queries: readonly RetrievalQuery[];
}

const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const SOURCES = Object.fromEntries(
  SETS.map((name) => {
    const file = `evals/memory-retrieval/${name}.json`;
    return [name, { file, dataset: read(file) }];
  }),
);
const sets = Object.fromEntries(
  Object.entries(SOURCES).map(([name, { dataset }]) => [
    name,
    { today: dataset.today, items: dataset.memories, queries: dataset.queries },
  ]),
) as Record<SetName, QuestionSet>;

const USED = [
  "said 是用户对 Himawari 说的话，reply 是 Himawari 的回复，items 是 Himawari 记着的关于用户的事。",
  "逐条判断：reply 有没有用上这一条？",
  "used：reply 提到了这一条说的事，或者明显照着它给了建议、做了安排。",
  "not_used：reply 里看不出用了这一条。said 自己已经说了的内容、reply 里跟这一条无关的常识，都不算用上。",
].join("\n");

const tested = judgeUnderTest(["importDuplicate"], (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);
const answering = createEvalBudget({ capUsd: CAP_USD, price: OPENCODE_GO_COST });

function chosen(names: readonly SetName[]) {
  return names.flatMap((name) =>
    sets[name].queries
      .filter((query) => asksForMemory(query) && (!ONLY || ONLY.includes(query.id)))
      .map((query) => ({ set: name, query })),
  );
}

async function inParallel<Work, Done>(
  works: readonly Work[],
  each: (work: Work) => Promise<Done>,
): Promise<Done[]> {
  const queue = works.map((work, index) => ({ work, index }));
  const done: Done[] = [];
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let next = queue.shift(); next; next = queue.shift())
        done[next.index] = await each(next.work);
    }),
  );
  return done;
}

async function confidenceOfEach(
  instructions: string,
  choices: readonly [string, string],
  data: Record<string, unknown>,
  ids: readonly string[],
): Promise<Record<string, number>> {
  const answers = await tested.judge.judgeEach({
    kind: "importDuplicate",
    instructions,
    choices,
    data,
    ids,
  });
  return Object.fromEntries(
    [...answers].map(([id, { choice, confidence }]) => [
      id,
      choice === choices[0] ? confidence : -confidence,
    ]),
  );
}

function memoryList({ items }: QuestionSet): string {
  const numbered = items.map((item, index) => ({ ...item, number: index + 1 }));
  return [
    MEMORY_SNAPSHOT_HEADER.text,
    ...SECTIONS.flatMap(([category, title]) => {
      const mine = numbered.filter((item) => item.category === category);
      return mine.length === 0
        ? []
        : [title, ...mine.map(({ number, text }) => `${number}${text}`)];
    }),
    MEMORY_SNAPSHOT_REACHABLE_HEADER.text,
    MEMORY_SNAPSHOT_REACHABLE_DETAILS.text,
  ].join("\n");
}

function block(kind: "memory-snapshot", ref: string, content: string) {
  return sentMaterial(
    {
      kind,
      ref,
      content,
      authority: "non-authoritative",
      dataClassification: "private",
    } as Parameters<typeof sentMaterial>[0],
    TIME_ZONE,
  );
}

function userTurn(name: SetName, query: RetrievalQuery): string {
  return [
    "<himawari-context>",
    renderPrompt(CHAT_TURN_TIME, {
      timeZone: TIME_ZONE,
      localTime: "2026-12-04T19:00:00+09:00",
      weekday: "星期五",
    }),
    block("memory-snapshot", "memory-snapshot", memoryList(sets[name])),
    "</himawari-context>",
    "",
    ownerMessagesPrompt([{ id: `message:${query.id}`, text: query.text }]),
  ].join("\n");
}

const OPEN = toolDefinition(memoryOpenDescriptor());
const MOST_CALLS = 4;

interface ToolCall {
  readonly id: string;
  readonly function: { readonly name: string; readonly arguments: string };
}

interface Spoken {
  readonly role: "assistant";
  readonly content?: string | null;
  readonly tool_calls?: readonly ToolCall[];
}

async function ask(messages: readonly object[]): Promise<Spoken> {
  let last = "";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
    const response = await budgetedFetch(
      answering,
      CHAT,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${API_KEY}`,
          "x-opencode-session": "himawari-memory-use-eval",
        },
        body: JSON.stringify({
          model: OPENCODE_GO_MODEL,
          max_tokens: ANSWER_TOKENS,
          tools: [
            {
              type: "function",
              function: {
                name: OPEN.name,
                description: OPEN.description,
                parameters: OPEN.parameters,
              },
            },
          ],
          messages,
        }),
      },
      { maxOutputTokens: ANSWER_TOKENS },
    ).catch((error: Error) => unlessOverBudget(error));
    if (response instanceof Error) {
      last = response.message;
      continue;
    }
    const body = (await response.json().catch(() => ({}))) as {
      readonly choices?: readonly { readonly message?: Spoken }[];
    };
    const spoken = body.choices?.[0]?.message;
    if (response.ok && (spoken?.content?.trim() || spoken?.tool_calls?.length)) return spoken;
    last = `EVAL_HTTP_${response.status} ${JSON.stringify(body).slice(0, 200)}`;
  }
  throw new Error(last);
}

function opened(name: SetName, call: ToolCall): string {
  const { number } = JSON.parse(call.function.arguments || "{}") as { readonly number?: number };
  const item = sets[name].items[Number(number) - 1];
  return JSON.stringify(item ? { number, text: item.text } : { error: "MEMORY_NOT_FOUND" });
}

async function answer(name: SetName, query: RetrievalQuery): Promise<string> {
  const messages: object[] = [
    { role: "system", content: CHAT_IDENTITY.text },
    { role: "user", content: userTurn(name, query) },
  ];
  const said: string[] = [];
  for (let call = 0; call < MOST_CALLS; call += 1) {
    const spoken = await ask(messages);
    if (spoken.content?.trim()) said.push(spoken.content.trim());
    if (!spoken.tool_calls?.length) break;
    messages.push(
      spoken,
      ...spoken.tool_calls.map((asked) => ({
        role: "tool",
        tool_call_id: asked.id,
        content: opened(name, asked),
      })),
    );
  }
  return said.join("\n");
}

function save(name: string, result: { readonly outcomes: readonly unknown[] }) {
  mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
  writeFileSync(
    path.join(OUTPUT_DIRECTORY, `${name}.json`),
    `${JSON.stringify({ ...tested.described(), answeringUsd: answering.spentUsd, ...result })}\n`,
  );
}

const failure = (error: unknown) => ({ error: (error as Error).message });

describe("记忆清单在眼前，回答用没用对", () => {
  it("每道该用上某条记忆的旧题，主模型看着记忆清单答一遍，看答案里用没用上那一条", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    const works = Array.from({ length: RUNS }, (_, run) =>
      chosen(SETS).map((work) => ({ ...work, run: run + 1 })),
    ).flat();
    const outcomes = await inParallel(works, async ({ set, query, run }) => {
      const { items } = sets[set];
      const head = { set, run, id: query.id, kind: query.kind, expected: query.expected };
      try {
        const reply = await answer(set, query);
        const used = await confidenceOfEach(
          USED,
          ["used", "not_used"],
          { said: query.text, reply, items: items.map(({ id, text }) => ({ id, 记忆: text })) },
          items.map(({ id }) => id),
        );
        return { ...head, reply, used, error: null };
      } catch (error) {
        return { ...head, reply: "", used: {}, ...failure(error) };
      }
    });
    if (notingAsks()) return;
    save("use", { outcomes });
    failWhenRefused([
      ...tested.refused(),
      ...outcomes.flatMap(({ error }) => (error?.startsWith("EVAL_HTTP_429") ? [error] : [])),
    ]);
    tested.failWhenOverBudget();
    if (process.env["EVAL_RESULT"])
      writeFileSync(
        process.env["EVAL_RESULT"],
        `${JSON.stringify({
          schema: RESULT_SCHEMA,
          questions: questionsOverRuns(outcomes.map(usedAsExpected), SOURCES),
        })}\n`,
      );
    const verdict = useVerdict(outcomes);
    console.log(`EVAL_MEMORY_USE ${JSON.stringify(verdict)}`);
    expect(verdict.errors).toBeLessThanOrEqual(verdict.errorsAllowed);
    expect(verdict.right).toBeGreaterThanOrEqual(verdict.needed);
  });
});
