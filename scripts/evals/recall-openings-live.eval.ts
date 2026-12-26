import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  embeddingIdentity,
  fixedTimeZone,
  JINA_V5_SMALL_INT8_PROFILE,
} from "@himawari-agent/application";
import {
  type ConversationTurnHit,
  conversationRecallText,
  conversationRecallTokens,
  EgressEmbedder,
  LOCAL_ONNX_BASE_URL,
} from "@himawari-agent/memory-engine";
import { LocalOnnxEmbeddingRuntime } from "@himawari-agent/platform-node";
import {
  CHAT_IDENTITY,
  CHAT_TASK_BOUNDARY,
  CHAT_TURN_MATERIAL_RULES,
} from "@himawari-agent/prompt-catalog";
import { testModelEgress } from "@himawari-agent/testing";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import {
  answerWithConversationTools,
  memoryAnswerMessages,
} from "../../test/integration/memory-benchmark/answer.ts";
import {
  type BenchmarkQuestion,
  type BenchmarkSample,
  judgePrompt,
  locomoSamples,
  longMemEvalSamples,
  parseJudgeVerdict,
  stratifiedLongMemEval,
} from "../../test/integration/memory-benchmark/datasets.ts";
import {
  BudgetReachedError,
  ChatClient,
  DEEPSEEK_V4_1_FLASH_PRICES,
} from "../../test/integration/memory-benchmark/model.ts";
import {
  conversationTools,
  type IngestedStore,
  ingestStore,
  PRODUCTION_CONTEXT_WINDOW,
  type RecallSize,
  type TurnPicker,
} from "../../test/integration/memory-benchmark/store.ts";
import { createEvalBudget } from "./eval-budget.mjs";
import { type JudgmentUnderTest, judgeUnderTest } from "./judge-under-test.ts";
import { openedPassage, saysAll, verdict } from "./recall-openings-score.mjs";

interface OpeningQuestion {
  readonly id: string;
  readonly closest: readonly [string, string];
  readonly earlier: readonly [string, string];
  readonly question: string;
  readonly expectIn: readonly (readonly string[])[];
}

const QUESTIONS_FILE = "test/fixtures/recall-openings-eval/questions.json";
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const DATA = process.env["EVAL_BENCH_DATA"];
const STATE_ROOT = process.env["EVAL_EMBEDDING_STATE"];
const ARTIFACT = process.env["EVAL_EMBEDDING_ARTIFACT"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/recall-openings";
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean) ?? [];
const LOCOMO_QUESTIONS_EACH = Number(process.env["EVAL_LOCOMO_EACH"] ?? "10");
const LONGMEMEVAL_PER_TYPE = Number(process.env["EVAL_LONGMEMEVAL_PER_TYPE"] ?? "5");
const [SHARD = 0, SHARDS = 1] = (process.env["EVAL_SHARD"] ?? "0/1").split("/").map(Number);
const QUESTIONS_AT_ONCE = 2;
const TARGET_SEQUENCE = 101;
const SECOND_HALF = "answer-in-second-half";
const ANSWER_TOKENS = 600;

const ARMS = {
  whole: { maximumTokens: 16_000, answerOpeningTokens: Number.POSITIVE_INFINITY },
  openings: { maximumTokens: conversationRecallTokens(PRODUCTION_CONTEXT_WINDOW) },
  picked: { maximumTokens: conversationRecallTokens(PRODUCTION_CONTEXT_WINDOW) },
  none: { maximumTokens: 0 },
} as const satisfies Record<string, RecallSize>;
type Arm = keyof typeof ARMS;
const DEFAULT_ARMS: readonly Arm[] = ["whole", "openings"];
const isArm = (name: string): name is Arm => Object.hasOwn(ARMS, name);
const NAMED_ARMS = ONLY.filter(isArm);
const NAMED_SETS = ONLY.filter((name) => !isArm(name));
const ARM_NAMES = NAMED_ARMS.length > 0 ? NAMED_ARMS : DEFAULT_ARMS;
const CANDIDATES = 40;
const CANDIDATE_LINE_CHARACTERS = 400;
const WORTH_KNOWING = [
  "said 是用户刚对 Himawari 说的一句话；items 是以前和用户说过的话。",
  "逐条判断：Himawari 回应 said 的时候，知道这一条会不会让回应更对、更贴合这位用户？",
  "needed：said 问的、说的就是这件事；或者知道它以后，给的建议、推荐、安排、提醒、做出来的东西应该不一样。不要求字面相同，例如用户问周末去哪里爬山，而这一条写着用户膝盖刚动过手术。",
  "not_needed：知不知道这一条，回应都一样。只是出现了同一个词、同一类话题不算；said 只是应一声、打招呼、让接着做，或者交代一件跟用户个人情况无关的活（算数、写程序、改格式、查公开的消息）也不算。",
  "said 里的“上面”“刚才那段”“这篇文章”指的是眼前这段对话里的东西，不是 items；光凭这种话，每一条都选 not_needed。",
  "说不准时选 not_needed。",
].join("\n");

interface Row {
  readonly set: "locomo" | "longmemeval" | "answer-in-second-half";
  readonly id: string;
  readonly arm: Arm;
  readonly right: boolean;
  readonly opened: boolean;
  readonly toolCalls: number;
  readonly recalledCharacters: number;
  readonly promptTokens: number;
  readonly answer: string;
}

const FILLER = [
  ["今天会下雨吗", "午后有小雨，带把折叠伞就够。"],
  ["提醒我周五交水费", "记下了，周五早上九点提醒你。"],
  ["这本书值得看吗", "前半本讲方法，时间不多就先看前五章。"],
  ["附近有自行车店吗", "车站南口有一家，周三休息。"],
] as const;

function openingHits(question: OpeningQuestion): ConversationTurnHit[] {
  const pairs = [
    { sequence: 141, said: question.closest },
    { sequence: TARGET_SEQUENCE, said: question.earlier },
    ...Array.from({ length: 12 }, (_, index) => ({
      sequence: index * 2 + 1,
      said: FILLER[index % FILLER.length] as readonly [string, string],
    })),
  ];
  return pairs.map(({ sequence, said }, rank) => {
    const lines = said.map((text, index) => ({
      sequence: sequence + index,
      role: index === 0 ? ("owner" as const) : ("agent" as const),
      committedAt: new Date(Date.UTC(2026, 11, 1, 0, sequence + index)).toISOString(),
      dataClassification: "private" as const,
      text,
    }));
    return {
      turn: {
        id: `turn:${sequence}`,
        threadId: "thread-main",
        firstSequence: sequence,
        lastSequence: sequence + 1,
        startedAt: lines[0]?.committedAt,
        endedAt: lines[1]?.committedAt,
      },
      lines,
      score: 1 / (rank + 1),
    } as unknown as ConversationTurnHit;
  });
}

let client: ChatClient;
let judging: JudgmentUnderTest | undefined;

const pickWorthKnowing: TurnPicker = async (said, found) => {
  if (!judging) throw new Error("EVAL_JUDGE_REQUIRED");
  const candidates = found.slice(0, CANDIDATES);
  if (candidates.length === 0) return [];
  const answers = await judging.judge.judgeEach({
    kind: "importDuplicate",
    instructions: WORTH_KNOWING,
    choices: ["needed", "not_needed"],
    data: {
      said,
      items: candidates.map(({ turn, lines }) => ({
        id: turn.id,
        date: turn.startedAt.slice(0, 10),
        lines: lines.map(({ role, text }) => ({
          [role === "owner" ? "用户说" : "Himawari说"]: text.slice(0, CANDIDATE_LINE_CHARACTERS),
        })),
      })),
    },
    ids: candidates.map(({ turn }) => turn.id),
  });
  return candidates.filter(({ turn }) => answers.get(turn.id)?.choice === "needed");
};

function modelClient(capUsd: number): ChatClient {
  return new ChatClient({
    baseUrl: process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1",
    model: process.env["EVAL_MODEL"]?.trim() || "deepseek-v4.1-flash",
    prices: DEEPSEEK_V4_1_FLASH_PRICES,
    capUsd,
    concurrency: 12,
    bearer: process.env["EVAL_API_KEY"]?.trim() || "proxy-injected",
  });
}

async function inTurns<T>(items: readonly T[], width: number, work: (item: T) => Promise<void>) {
  let next = 0;
  let stopped: { readonly error: unknown } | undefined;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length && !stopped) {
        const item = items[next++] as T;
        await work(item).catch((error: unknown) => {
          stopped ??= { error };
        });
      }
    }),
  );
  if (stopped) throw stopped.error;
}

async function answerOpening(question: OpeningQuestion, arm: Arm): Promise<Row> {
  const hits = openingHits(question);
  const recalled = conversationRecallText(hits, {
    ...ARMS[arm],
    timeZone: fixedTimeZone("Asia/Tokyo"),
  });
  const lines = hits.flatMap((hit) => hit.lines).sort((a, b) => a.sequence - b.sequence);
  const calls: { readonly name: string; readonly args: Record<string, unknown> }[] = [];
  const answered = await answerWithConversationTools({
    messages: [
      {
        role: "system",
        content: [CHAT_IDENTITY, CHAT_TURN_MATERIAL_RULES, CHAT_TASK_BOUNDARY]
          .map(({ text }) => text)
          .join("\n\n"),
      },
      {
        role: "user",
        content: `<himawari-context>\n${recalled?.text ?? ""}\n</himawari-context>\n\n<owner-message>\n${question.question}\n</owner-message>`,
      },
    ],
    tools: conversationTools(),
    chat: (request) =>
      client.chat({
        ...request,
        purpose: `second-half:${arm}`,
        session: `himawari-recall-openings-${question.id}-${arm}`,
        maxTokens: ANSWER_TOKENS,
      }),
    runTool: async (name, args) => {
      calls.push({ name, args });
      const from = typeof args["sequence"] === "number" ? args["sequence"] : TARGET_SEQUENCE;
      const shown = lines.filter(({ sequence }) =>
        name === "conversation_open"
          ? args["direction"] === "earlier"
            ? sequence <= from && sequence > from - 10
            : sequence >= from && sequence < from + 10
          : sequence === TARGET_SEQUENCE,
      );
      return {
        output: {
          found: shown.length > 0,
          conversationId: "thread-main",
          lines: shown.map(({ sequence, role, committedAt, text }) => ({
            sequence,
            speaker: role === "owner" ? "用户" : "你",
            time: committedAt,
            text,
          })),
        },
        sessionIds: [],
      };
    },
  });
  return {
    set: "answer-in-second-half",
    id: question.id,
    arm,
    right: saysAll(answered.text, question.expectIn),
    opened: openedPassage(calls, TARGET_SEQUENCE + 1),
    toolCalls: answered.toolCalls,
    recalledCharacters: [...(recalled?.text ?? "")].length,
    promptTokens: answered.promptTokens,
    answer: answered.text,
  };
}

async function answerBenchmark(
  sample: BenchmarkSample,
  question: BenchmarkQuestion,
  stores: readonly IngestedStore[],
  arm: Arm,
): Promise<Row> {
  const [store] = stores;
  if (!store) throw new Error("EVAL_STORE_MISSING");
  const recalled =
    arm === "none"
      ? null
      : await store.recalledTurns(
          question.question,
          question.askedAt,
          ARMS[arm],
          arm === "picked" ? pickWorthKnowing : undefined,
        );
  const answered = await answerWithConversationTools({
    messages: memoryAnswerMessages(
      sample,
      question,
      stores.map((each, index) => ({
        ownerName: sample.benchmark === "locomo" ? each.store.ownerName : null,
        profile: "",
        related: [],
        ...(index === 0 ? { recalledTurns: recalled?.text ?? null } : {}),
      })),
    ),
    tools: conversationTools(),
    chat: (request) =>
      client.chat({
        ...request,
        purpose: `${sample.benchmark}:${arm}`,
        session: `himawari-recall-openings-${sample.id}-${arm}`,
        maxTokens: ANSWER_TOKENS,
      }),
    runTool: (name, args, callId) => store.conversationTool(name, args, callId),
  });
  const judged = await client.chat({
    purpose: `${sample.benchmark}:judge`,
    session: `himawari-recall-openings-judge-${sample.id}`,
    messages: [{ role: "user", content: judgePrompt(sample.benchmark, question, answered.text) }],
    maxTokens: 200,
  });
  return {
    set: sample.benchmark,
    id: question.id,
    arm,
    right: parseJudgeVerdict(sample.benchmark, judged.text) === true,
    opened: answered.toolCalls > 0,
    toolCalls: answered.toolCalls,
    recalledCharacters: [...(recalled?.text ?? "")].length,
    promptTokens: answered.promptTokens,
    answer: answered.text,
  };
}

function benchmarkSamples(dataDirectory: string): BenchmarkSample[] {
  const read = (name: string) => JSON.parse(readFileSync(path.join(dataDirectory, name), "utf8"));
  const locomo = locomoSamples(read("locomo10.json")).map((sample) => {
    const step = sample.questions.length / LOCOMO_QUESTIONS_EACH;
    return {
      ...sample,
      questions: Array.from(
        { length: LOCOMO_QUESTIONS_EACH },
        (_, index) => sample.questions[Math.floor(index * step)] as BenchmarkQuestion,
      ),
    };
  });
  const longMemEval = longMemEvalSamples(
    stratifiedLongMemEval(read("lme_s.json"), LONGMEMEVAL_PER_TYPE),
  );
  return [...locomo, ...longMemEval].filter(
    ({ benchmark, id }) =>
      NAMED_SETS.length === 0 || NAMED_SETS.includes(benchmark) || NAMED_SETS.includes(id),
  );
}

function questionsIn(samples: readonly BenchmarkSample[]): number {
  return samples.reduce((sum, { questions }) => sum + questions.length, 0);
}

async function startEmbedder(stateRoot: string, artifactSha256: string) {
  const profile = JINA_V5_SMALL_INT8_PROFILE;
  const dimensions = profile.dimensions[0] ?? 0;
  const runtime = new LocalOnnxEmbeddingRuntime({ stateRoot, profile, dimensions, artifactSha256 });
  await runtime.start();
  if (runtime.state !== "ready") throw new Error(`EVAL_EMBEDDING_${runtime.state}`);
  const embedder = new EgressEmbedder({
    egress: testModelEgress(),
    baseUrl: LOCAL_ONNX_BASE_URL,
    profile,
    identity: embeddingIdentity({
      provider: profile.provider,
      model: profile.model,
      dimensions,
      artifactSha256,
    }),
    dimensions,
    fetch: runtime.fetch as typeof fetch,
  });
  embedder.bindBoundary((_request, send) => send(), 120_000);
  return { embedder, runtime, minimumSimilarity: profile.chatMinimumSimilarity };
}

function expectComplete(sample: BenchmarkSample, stores: readonly IngestedStore[]): void {
  const failures = stores.flatMap((store) => store.failures);
  if (failures.length > 0)
    throw new Error(`EVAL_STORE_INCOMPLETE ${sample.id} ${failures.length} ${failures[0]}`);
}

function totalsOf(rows: readonly Row[], sets: readonly Row["set"][]) {
  return Object.fromEntries(
    ARM_NAMES.map((arm) => {
      const mine = rows.filter((row) => row.arm === arm && sets.includes(row.set));
      const mean = (value: (row: Row) => number) =>
        mine.length === 0
          ? 0
          : Math.round(mine.reduce((sum, row) => sum + value(row), 0) / mine.length);
      return [
        arm,
        {
          right: mine.filter(({ right }) => right).length,
          of: mine.length,
          usedTools: mine.filter(({ toolCalls }) => toolCalls > 0).length,
          meanRecalledCharacters: mean(({ recalledCharacters }) => recalledCharacters),
          meanPromptTokens: mean(({ promptTokens }) => promptTokens),
        },
      ];
    }),
  ) as Record<Arm, { right: number; of: number }>;
}

describe.skipIf(!(CAP_USD > 0))(
  "[ADR-0406-D5] 长回答只给开头，答对的不比整段照放少，要细节时会打开全文",
  () => {
    it("两种找回做法各答一遍公开题和 6 道答案在后半段的中文题", async () => {
      setGlobalDispatcher(new EnvHttpProxyAgent());
      const rows: Row[] = [];
      const record = (row: Row) => {
        rows.push(row);
        console.log(
          `RECALL_OPENINGS_EVAL ${row.set} ${row.id} ${row.arm} ${row.right ? "right" : "wrong"} tools=${row.toolCalls} characters=${row.recalledCharacters}`,
        );
      };
      const allOpenings =
        NAMED_ARMS.length === 0 && (NAMED_SETS.length === 0 || NAMED_SETS.includes(SECOND_HALF))
          ? (JSON.parse(readFileSync(QUESTIONS_FILE, "utf8")) as { questions: OpeningQuestion[] })
              .questions
          : [];
      const needsBenchmarks =
        NAMED_SETS.length === 0 || NAMED_SETS.some((set) => set !== SECOND_HALF);
      if (needsBenchmarks && (!DATA || !STATE_ROOT || !ARTIFACT))
        throw new Error("EVAL_BENCH_INPUTS_REQUIRED");
      const allSamples = needsBenchmarks && DATA ? benchmarkSamples(DATA) : [];
      const openings = SHARD === 0 ? allOpenings : [];
      const samples = allSamples.filter((_, index) => index % SHARDS === SHARD);
      const share =
        (openings.length + questionsIn(samples)) / (allOpenings.length + questionsIn(allSamples));
      client = modelClient(share > 0 ? CAP_USD * share : CAP_USD);
      if (ARM_NAMES.includes("picked"))
        judging = judgeUnderTest(["importDuplicate"], (price) =>
          createEvalBudget({ capUsd: CAP_USD * share, price }),
        );
      let stopped: string | null = null;
      try {
        await inTurns(openings, QUESTIONS_AT_ONCE, async (question) => {
          for (const arm of ARM_NAMES) record(await answerOpening(question, arm));
        });
        if (samples.length > 0 && STATE_ROOT && ARTIFACT) {
          const { embedder, runtime, minimumSimilarity } = await startEmbedder(
            STATE_ROOT,
            ARTIFACT,
          );
          try {
            for (const sample of samples) {
              const stores = await Promise.all(
                sample.stores.slice(0, 1).map((store) =>
                  ingestStore({
                    store,
                    embedder,
                    minimumSimilarity,
                    conversationsOnly: true,
                    generate: async () => "",
                  }),
                ),
              );
              try {
                expectComplete(sample, stores);
                await inTurns(sample.questions, QUESTIONS_AT_ONCE, async (question) => {
                  for (const arm of ARM_NAMES)
                    record(await answerBenchmark(sample, question, stores, arm));
                });
                expectComplete(sample, stores);
              } finally {
                await Promise.all(stores.map((store) => store.close()));
              }
            }
          } finally {
            await runtime.close();
          }
        }
      } catch (error) {
        if (!(error instanceof BudgetReachedError)) throw error;
        stopped = error.message;
      } finally {
        const totals = {
          locomo: totalsOf(rows, ["locomo"]),
          longmemeval: totalsOf(rows, ["longmemeval"]),
          answerInSecondHalf: totalsOf(rows, ["answer-in-second-half"]),
        };
        mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
        const file = path.join(
          OUTPUT_DIRECTORY,
          `run-${new Date().toISOString().replace(/[:.]/gu, "-")}.json`,
        );
        writeFileSync(
          file,
          `${JSON.stringify({ model: client.model, stopped, spentUsd: client.spentUsd, judging: judging?.described() ?? null, totals, usage: Object.fromEntries(client.usage), rows }, null, 1)}\n`,
        );
        console.log(
          `RECALL_OPENINGS_EVAL_TOTAL ${JSON.stringify(totals)} stopped=${stopped} spentUsd=${client.spentUsd.toFixed(4)} file=${file}`,
        );
      }
      expect(stopped).toBeNull();
      if (SHARDS === 1 && NAMED_ARMS.length === 0) expect(verdict(rows).reasons).toEqual([]);
    });
  },
);
