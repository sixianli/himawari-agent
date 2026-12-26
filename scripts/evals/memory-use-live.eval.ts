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
import { sentMaterial } from "../../packages/runtime-pi/src/turn-material.ts";
import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import type { RetrievalQuery } from "../../test/integration/memory-retrieval-eval/metrics.ts";
import { budgetedFetch, createEvalBudget, unlessOverBudget } from "./eval-budget.mjs";
import { EVAL_UPSTREAM } from "./eval-model.ts";
import { judgeUnderTest } from "./judge-under-test.ts";

const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/memory-use";
const CHAT = `${EVAL_UPSTREAM}/chat/completions`;
const API_KEY = process.env["EVAL_JUDGE_API_KEY"]?.trim() || "proxy-injected";
const ANSWER_TOKENS = 4_096;
const TIME_ZONE = "Asia/Tokyo";
const PARALLEL = 6;
const SETS = ["dataset", "holdout", "long-mail", "conversations"] as const;
const ANSWERED_SETS = ["dataset", "holdout"] as const;
const WAYS = ["list", "judged"] as const;
const NEEDED_CONFIDENCE = 600;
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
type Way = (typeof WAYS)[number];

interface Item {
  readonly id: string;
  readonly text?: string;
  readonly owner?: string;
  readonly agent?: string;
  readonly category?: MemoryCategory;
}

interface QuestionSet {
  readonly today: string;
  readonly items: readonly Item[];
  readonly queries: readonly RetrievalQuery[];
}

const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const sets = Object.fromEntries(
  SETS.map((name) => {
    const { today, memories, turns, queries } = read(`evals/memory-retrieval/${name}.json`);
    return [name, { today, items: memories ?? turns, queries }];
  }),
) as Record<SetName, QuestionSet>;
const neededOnFirstRun = new Map<string, readonly string[]>();

const PICK = [
  "said 是用户刚对 Himawari 说的一句话，或者刚收到的一封邮件；items 是 Himawari 以前记下的事，或者以前和用户说过的话。",
  "逐条判断：Himawari 回应 said 的时候，知道这一条会不会让回应更对、更贴合这位用户？",
  "needed：said 问的、说的就是这件事；或者知道它以后，给的建议、推荐、安排、提醒、做出来的东西应该不一样。不要求字面相同，例如用户问周末去哪里爬山，而这一条写着用户膝盖刚动过手术。",
  "not_needed：知不知道这一条，回应都一样。只是出现了同一个词、同一类话题不算；said 只是应一声、打招呼、让接着做，或者交代一件跟用户个人情况无关的活（算数、写程序、改格式、查公开的消息）也不算。邮件里客套话、广告碰巧像，也不算，只看邮件真正要说的那件事。",
  "said 里的“上面”“刚才那段”“这篇文章”指的是眼前这段对话里的东西，不是 items；光凭这种话，每一条都选 not_needed。",
  "说不准时选 not_needed。",
].join("\n");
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
      .filter(({ id }) => !ONLY || ONLY.includes(id))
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

function block(kind: "memory-snapshot" | "memory", ref: string, content: string) {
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

function userTurn(name: SetName, query: RetrievalQuery, way: Way): string {
  const set = sets[name];
  const ids = way === "judged" ? (neededOnFirstRun.get(`${name}/${query.id}`) ?? []) : [];
  return [
    "<himawari-context>",
    renderPrompt(CHAT_TURN_TIME, {
      timeZone: TIME_ZONE,
      localTime: "2026-12-04T19:00:00+09:00",
      weekday: "星期五",
    }),
    block("memory-snapshot", "memory-snapshot", memoryList(set)),
    ...ids.map((id) =>
      block("memory", `memory:${id}`, set.items.find((item) => item.id === id)?.text ?? ""),
    ),
    "</himawari-context>",
    "",
    ownerMessagesPrompt([{ id: `message:${query.id}`, text: query.text }]),
  ].join("\n");
}

async function answer(name: SetName, query: RetrievalQuery, way: Way): Promise<string> {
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
          "x-opencode-session": `himawari-memory-use-eval-${way}`,
        },
        body: JSON.stringify({
          model: OPENCODE_GO_MODEL,
          max_tokens: ANSWER_TOKENS,
          messages: [
            { role: "system", content: CHAT_IDENTITY.text },
            { role: "user", content: userTurn(name, query, way) },
          ],
        }),
      },
      { maxOutputTokens: ANSWER_TOKENS },
    ).catch((error: Error) => unlessOverBudget(error));
    if (response instanceof Error) {
      last = response.message;
      continue;
    }
    const body = (await response.json().catch(() => ({}))) as {
      readonly choices?: readonly { readonly message?: { readonly content?: string } }[];
    };
    const text = body.choices?.[0]?.message?.content?.trim();
    if (response.ok && text) return text;
    last = `EVAL_HTTP_${response.status} ${JSON.stringify(body).slice(0, 200)}`;
  }
  throw new Error(last);
}

function save(name: string, result: { readonly outcomes: readonly unknown[] }) {
  mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
  writeFileSync(
    path.join(OUTPUT_DIRECTORY, `${name}.json`),
    `${JSON.stringify({ ...tested.described(), answeringUsd: answering.spentUsd, ...result })}\n`,
  );
}

const failure = (error: unknown) => ({ error: (error as Error).message });

describe("记忆该不该用，交给模型判断", () => {
  it("每道旧题，让判断模型逐条挑用得上的记忆和旧对话", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const works = Array.from({ length: RUNS }, (_, run) =>
      chosen(SETS).map((work) => ({ ...work, run: run + 1 })),
    ).flat();
    const outcomes = await inParallel(works, async ({ set, query, run }) => {
      const { items } = sets[set];
      const head = { set, run, id: query.id, kind: query.kind, expected: query.expected };
      try {
        const picked = await confidenceOfEach(
          PICK,
          ["needed", "not_needed"],
          {
            said: query.text,
            items: items.map(({ id, text, owner, agent }) => ({
              id,
              ...(text === undefined ? { 用户说: owner, Himawari说: agent } : { 记忆: text }),
            })),
          },
          items.map(({ id }) => id),
        );
        if (run === 1)
          neededOnFirstRun.set(
            `${set}/${query.id}`,
            Object.keys(picked).filter((id) => (picked[id] ?? 0) > NEEDED_CONFIDENCE),
          );
        return { ...head, picked, error: null };
      } catch (error) {
        return { ...head, picked: {}, ...failure(error) };
      }
    });
    save("pick", { outcomes });
    tested.failWhenOverBudget();
    expect(outcomes.filter(({ error }) => error)).toEqual([]);
  });

  it("每道旧题，主模型看着记忆清单答一遍，看答案里用上了哪几条", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    const works = chosen(ANSWERED_SETS).flatMap((work) => WAYS.map((way) => ({ ...work, way })));
    const outcomes = await inParallel(works, async ({ set, query, way }) => {
      const { items } = sets[set];
      const head = { set, way, id: query.id, kind: query.kind, expected: query.expected };
      try {
        const reply = await answer(set, query, way);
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
    save("use", { outcomes });
    tested.failWhenOverBudget();
    expect(outcomes.filter(({ error }) => error)).toEqual([]);
  });
});
