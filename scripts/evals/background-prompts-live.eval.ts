import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  buildPerceptionExtractionChunks,
  IMPORT_DUPLICATE_DEFAULTS,
  ImportDuplicateJudgment,
  importDuplicateVerdict,
  judgeRuleReview,
  type PerceptionExtractionChunk,
  type PerceptionRecord,
  parsePerceptionExtraction,
  parsePrereview,
  parseRuleReviewAnswer,
  prereviewPrompt,
  quotedSource,
  ruleReviewPrompt,
} from "@himawari-agent/application";
import type { CalibrationGroup } from "@himawari-agent/calibration";
import { type EpisodeSegment, episodeSummaryPrompt } from "@himawari-agent/memory-engine";
import { sequentialPlaceholderTag } from "@himawari-agent/sensitive-capture";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import {
  chatMentionsPrompt,
  parseChatMentions,
} from "../../apps/agent-service/src/production-chat-mentions.ts";
import {
  memoryClassificationPrompt,
  parseMemoryClassifications,
} from "../../apps/agent-service/src/production-memory-classification.ts";
import {
  parseThreadTitle,
  threadTitlePrompt,
} from "../../apps/agent-service/src/production-thread-titles.ts";
import {
  calibrateReasoningJudge,
  type ReasoningJudge,
} from "../../test/integration/answer-eval/judge.ts";
import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import { relayReasoningJudge } from "../../test/integration/tool-use/judge.ts";
import { loadJudgeCalibration } from "../../test/integration/tool-use/questions.ts";
import {
  budgetedFetch,
  createEvalBudget,
  type EvalBudget,
  unlessOverBudget,
} from "./eval-budget.mjs";
import { type JudgmentUnderTest, judgeUnderTest } from "./judge-under-test.ts";

const QUESTIONS_FILE = "test/fixtures/background-prompts-eval/questions.json";
const CHAT_BASE = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
const CHAT_MODEL = process.env["EVAL_CHAT_MODEL"] ?? OPENCODE_GO_MODEL;
const PROMPT = process.env["EVAL_PROMPT"];
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const CALL_FAILED = "调用失败：";
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/background-prompts";
const NOW = "2026-12-09T10:00:00.000Z";
const SESSION_HEADER = { "x-opencode-session": "background-prompts-eval" };
const TIME_ZONE = "Asia/Tokyo";

interface Question {
  readonly id: string;
  readonly prompt: string;
  readonly input: Record<string, unknown>;
  readonly expect: Record<string, unknown> & { readonly judge?: readonly string[] };
  readonly evidence?: string;
}

interface Checked {
  readonly reasons: string[];
  readonly answer: string;
}

const usage = { inputTokens: 0, outputTokens: 0 };
let evalBudget: EvalBudget | undefined;
function budget(): EvalBudget {
  evalBudget ??= createEvalBudget({
    capUsd: CAP_USD,
    price: { ...OPENCODE_GO_COST, cacheWrite: OPENCODE_GO_COST.input },
  });
  return evalBudget;
}
const spentUsd = () => budget().spentUsd;
let duplicateJudge: JudgmentUnderTest | undefined;
function importDuplicateJudge(): JudgmentUnderTest {
  duplicateJudge ??= judgeUnderTest(["importDuplicate"], () => budget());
  return duplicateJudge;
}

async function post(url: string, body: string): Promise<unknown> {
  let last = "";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    const init = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${API_KEY}`,
        ...SESSION_HEADER,
      },
      body,
    };
    const response = await budgetedFetch(budget(), url, init).catch((error: Error) =>
      unlessOverBudget(error),
    );
    if (response instanceof Error) {
      last = `EVAL_NETWORK: ${response.message}`;
      continue;
    }
    const parsed = await response.json().catch(() => ({}));
    if (response.ok) return parsed;
    last = `EVAL_HTTP_${response.status}: ${JSON.stringify(parsed).slice(0, 300)}`;
    if (response.status !== 429 && response.status < 500) break;
  }
  throw new Error(last);
}

async function generate(prompt: string): Promise<string> {
  const body = (await post(
    `${CHAT_BASE}/chat/completions`,
    JSON.stringify({
      model: CHAT_MODEL,
      max_tokens: 8000,
      messages: [{ role: "user", content: prompt }],
    }),
  )) as {
    choices?: { message?: { content?: unknown } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  usage.inputTokens += body.usage?.prompt_tokens ?? 0;
  usage.outputTokens += body.usage?.completion_tokens ?? 0;
  const content = body.choices?.[0]?.message?.content;
  return typeof content === "string" ? content : "";
}

function oneOf(expected: unknown, actual: unknown): boolean {
  return Array.isArray(expected) ? expected.includes(actual) : expected === actual;
}

function contains(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected))
    return (
      Array.isArray(actual) &&
      expected.every((item) => actual.some((candidate) => contains(candidate, item)))
    );
  if (expected !== null && typeof expected === "object")
    return (
      actual !== null &&
      typeof actual === "object" &&
      Object.entries(expected).every(([key, value]) =>
        contains((actual as Record<string, unknown>)[key], value),
      )
    );
  return actual === expected;
}

function within(label: string, count: number, bounds: unknown, reasons: string[]): void {
  if (bounds === undefined) return;
  const { min = 0, max = Number.POSITIVE_INFINITY } = bounds as { min?: number; max?: number };
  if (count < min || count > max)
    reasons.push(`${label} 有 ${count} 条，应在 ${min} 到 ${max === Infinity ? "不限" : max} 之间`);
}

function perceptionRecord(
  line: { id: string; at: string; text?: string; origin?: string; speaker?: string | null },
  index: number,
): { record: PerceptionRecord; text: string | null } {
  const occurredAtMs = Date.parse(line.at);
  return {
    record: {
      id: line.id,
      deviceId: "device:eval",
      type: "speech.utterance",
      origin: (line.origin ?? "owner_spoken") as PerceptionRecord["origin"],
      captureSource: "device_microphone",
      occurredAtMs,
      receivedAtMs: occurredAtMs + 1000,
      occurredAtDevice: line.at,
      localDay: line.at.slice(0, 10),
      confidence: 900,
      speakerKind: (line.speaker === undefined
        ? "owner"
        : line.speaker) as PerceptionRecord["speakerKind"],
      speakerRef: null,
      episodeId: "episode:eval",
      contentRef: `content:${index}`,
      dataClassification: "private",
      evidence: {},
      status: "active",
    },
    text: line.text ?? null,
  };
}

const adapters: Record<string, (question: Question) => Promise<Checked>> = {
  "thread.title": async ({ input, expect: wanted }) => {
    const output = await generate(threadTitlePrompt(String(input["userMessage"])));
    try {
      const title = parseThreadTitle(output);
      const reasons: string[] = [];
      if (wanted["maxWords"] !== undefined) {
        const words = title.split(/\s+/u).length;
        if (words > Number(wanted["maxWords"]))
          reasons.push(`标题 ${words} 个词，超过 ${wanted["maxWords"]}`);
      } else {
        const limit = Number(wanted["maxCharacters"] ?? 24);
        if ([...title].length > limit)
          reasons.push(`标题 ${[...title].length} 个字，超过 ${limit}`);
      }
      return { reasons, answer: title };
    } catch (error) {
      return { reasons: [`标题不合格：${(error as Error).message}`], answer: output };
    }
  },
  "memory.classification": async ({ input, expect: wanted }) => {
    const items = input["items"] as { id: string; text: string }[];
    const output = await generate(memoryClassificationPrompt(items));
    try {
      const parsed = parseMemoryClassifications(
        output,
        items.map(({ id }) => id),
      );
      const reasons = Object.entries(wanted["categories"] as Record<string, unknown>).flatMap(
        ([id, category]) => {
          const actual = parsed.get(id)?.category ?? "（没给）";
          return oneOf(category, actual)
            ? []
            : [`${id} 判成 ${actual}，应是 ${JSON.stringify(category)}`];
        },
      );
      return { reasons, answer: output };
    } catch (error) {
      return { reasons: [`回答解析不了：${(error as Error).message}`], answer: output };
    }
  },
  "chat.mentions": async ({ input, expect: wanted }) => {
    const deleted = input["deleted"] as string[];
    const later = input["later"] as { id: string; text: string }[];
    const output = await generate(chatMentionsPrompt(deleted, later));
    try {
      const found = [...parseChatMentions(output, later).keys()].sort();
      const expected = [...(wanted["mentions"] as string[])].sort();
      return {
        reasons:
          JSON.stringify(found) === JSON.stringify(expected)
            ? []
            : [`找出 ${JSON.stringify(found)}，应是 ${JSON.stringify(expected)}`],
        answer: output,
      };
    } catch (error) {
      return { reasons: [`回答解析不了：${(error as Error).message}`], answer: output };
    }
  },
  "memory.episode-summary": async ({ input, expect: wanted }) => {
    const lines = input["lines"] as { role: "owner" | "agent"; text: string; at: string }[];
    const output = await generate(
      episodeSummaryPrompt({
        ownerId: "owner:eval" as EpisodeSegment["ownerId"],
        agentId: "agent:eval" as EpisodeSegment["agentId"],
        threadId: "thread:eval" as EpisodeSegment["threadId"],
        day: String(input["day"]),
        firstSequence: 1,
        lastSequence: lines.length,
        startedAt: lines[0]?.at ?? NOW,
        endedAt: lines.at(-1)?.at ?? NOW,
        dataClassification: "private",
        lines: lines.map(({ role, text, at }) => ({ role, text, committedAt: at })),
      }),
    );
    const summary = output.trim();
    const reasons: string[] = [];
    const limit = Number(wanted["maxCharacters"] ?? 300);
    if (summary === "") reasons.push("摘要是空的");
    if ([...summary].length > limit)
      reasons.push(`摘要 ${[...summary].length} 个字，超过 ${limit}`);
    return { reasons, answer: summary };
  },
  "rule.review": async ({ input, expect: wanted }) => {
    const output = await generate(ruleReviewPrompt(String(input["memory"]), input["currentRule"]));
    let answer: unknown;
    try {
      answer = parseRuleReviewAnswer(output);
    } catch {
      return { reasons: ["回答不是 JSON"], answer: output };
    }
    const verdict = judgeRuleReview(input["currentRule"], answer);
    const reasons: string[] = [];
    if (!oneOf(wanted["kind"], verdict.kind))
      reasons.push(
        `判成 ${verdict.kind}${verdict.kind === "invalid" ? `（${verdict.reason}）` : ""}，应是 ${JSON.stringify(wanted["kind"])}`,
      );
    if (
      wanted["suggestion"] !== undefined &&
      verdict.kind === "changed" &&
      !contains(verdict.suggestion, wanted["suggestion"])
    )
      reasons.push(
        `改后的规则 ${JSON.stringify(verdict.suggestion)} 不含 ${JSON.stringify(wanted["suggestion"])}`,
      );
    return { reasons, answer: output };
  },
  "review.prereview": async ({ input, expect: wanted }) => {
    const group = input["group"] as CalibrationGroup;
    const output = await generate(
      prereviewPrompt({
        group,
        category: (input["category"] as string | null) ?? null,
        text: String(input["text"]),
      }),
    );
    const parsed = parsePrereview(output, group);
    if (!parsed) return { reasons: ["回答解析不了"], answer: output };
    return {
      reasons: oneOf(wanted["rating"], parsed.rating)
        ? []
        : [`预评 ${parsed.rating}，应是 ${JSON.stringify(wanted["rating"])}`],
      answer: output,
    };
  },
  "perception.extract": async ({ input, expect: wanted }) => {
    const lines = input["records"] as Parameters<typeof perceptionRecord>[0][];
    const chunks = buildPerceptionExtractionChunks({
      sources: lines.map(perceptionRecord),
      maximumCharacters: 12_000,
      timeZone: TIME_ZONE,
      now: String(input["now"] ?? NOW),
      calendarDays: 21,
      openTodos: (input["openTodos"] as { id: string; text: string; due: string }[]) ?? [],
      tag: sequentialPlaceholderTag(),
      placeholders: new Map(),
    });
    const chunk = chunks[0] as PerceptionExtractionChunk;
    const output = await generate(chunk.prompt);
    const parsed = parsePerceptionExtraction(output, 20);
    if (!parsed) return { reasons: ["回答解析不了"], answer: output };
    const quoted = <T extends { quote: string; recordIds: readonly string[] }>(
      items: readonly T[],
    ) => items.filter((item) => quotedSource(chunk, item.quote, item.recordIds) !== null);
    const candidates = quoted(parsed.candidates);
    const proposals = quoted(parsed.proposals);
    const doneHints = quoted(parsed.doneHints);
    const reasons: string[] = [];
    within("能照抄原话的记忆候选", candidates.length, wanted["candidates"], reasons);
    within("能照抄原话的下一步提议", proposals.length, wanted["proposals"], reasons);
    const hintIds = [...new Set(doneHints.map(({ id }) => id))].sort();
    const wantedHints = [...((wanted["doneHints"] as string[] | undefined) ?? [])].sort();
    if (
      wanted["doneHints"] !== undefined &&
      JSON.stringify(hintIds) !== JSON.stringify(wantedHints)
    )
      reasons.push(
        `做完的待办判成 ${JSON.stringify(hintIds)}，应是 ${JSON.stringify(wantedHints)}`,
      );
    for (const [about, least] of Object.entries(
      (wanted["aboutAtLeast"] as Record<string, number> | undefined) ?? {},
    ))
      if (candidates.filter((candidate) => candidate.about === about).length < least)
        reasons.push(`记到 ${about} 名下的候选不到 ${least} 条`);
    for (const about of (wanted["noAbout"] as string[] | undefined) ?? [])
      if (candidates.some((candidate) => candidate.about === about))
        reasons.push(`有记到 ${about} 名下的候选`);
    return {
      reasons,
      answer: JSON.stringify(
        {
          candidates: candidates.map(({ text, about }) => ({ text, about })),
          proposals: proposals.map(({ what }) => what),
        },
        null,
        1,
      ),
    };
  },
  "memory.import-duplicate-question": async ({ input, expect: wanted }) => {
    const existing = input["existing"] as { key: string; text: string }[];
    const candidates = input["candidates"] as { text: string }[];
    const { judge, settings } = importDuplicateJudge();
    expect(settings.minConfidence, "生产的把握线比考试松").toBeGreaterThanOrEqual(
      IMPORT_DUPLICATE_DEFAULTS.minConfidence,
    );
    const answers = await new ImportDuplicateJudgment(judge).decide({
      existing,
      candidates,
      signal: AbortSignal.timeout(settings.timeoutMs),
    });
    const expected = wanted["verdicts"] as { verdict: unknown; matchKey?: string }[];
    const reasons = expected.flatMap((value, index) => {
      const answer = answers[index];
      const verdict = importDuplicateVerdict(answer, IMPORT_DUPLICATE_DEFAULTS);
      if (!oneOf(value.verdict, verdict))
        return [
          `第 ${index + 1} 条判成 ${verdict}（${JSON.stringify(answer)}），应是 ${JSON.stringify(value.verdict)}`,
        ];
      if (value.matchKey !== undefined && verdict === "same" && answer?.matchKey !== value.matchKey)
        return [`第 ${index + 1} 条对上了 ${answer?.matchKey}，应是 ${value.matchKey}`];
      return [];
    });
    return { reasons, answer: JSON.stringify(answers) };
  },
};

async function judgeReasons(
  question: Question,
  answer: string,
  rules: ReturnType<typeof loadJudgeCalibration>["rules"],
  reasoning: ReasoningJudge,
): Promise<string[]> {
  const reasons: string[] = [];
  for (const ruleId of question.expect.judge ?? []) {
    const rule = rules.find(({ id }) => id === ruleId);
    if (!rule) {
      reasons.push(`裁判规则 ${ruleId} 不在校准文件里`);
      continue;
    }
    const verdict = await reasoning.judge({
      rule,
      evidence: question.evidence ?? JSON.stringify(question.input),
      answer,
    });
    if (!verdict.passed) reasons.push(`裁判 ${ruleId} 判不过：${verdict.reason}`);
  }
  return reasons;
}

describe.skipIf(!(CAP_USD > 0))("后台提示词评测：真模型按生产的拼法和解析跑（会花钱）", () => {
  it("每道题用生产代码拼提示词、解析回答，程序判结构，意思交裁判", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    const dataset = JSON.parse(readFileSync(QUESTIONS_FILE, "utf8")) as { questions: Question[] };
    const questions = dataset.questions.filter(
      (question) =>
        (!PROMPT || question.prompt === PROMPT) && (!ONLY || ONLY.includes(question.id)),
    );
    expect(
      questions.filter(({ prompt }) => !adapters[prompt]).map(({ id }) => id),
      "每道题的 prompt 都要有对应的跑法",
    ).toEqual([]);
    const ruleIds = new Set(questions.flatMap((question) => question.expect.judge ?? []));
    const calibration = loadJudgeCalibration(process.cwd());
    const rules = calibration.rules.filter((rule) => ruleIds.has(rule.id));
    const reasoning = relayReasoningJudge({
      baseUrl: CHAT_BASE,
      model: OPENCODE_GO_MODEL,
      fetch: (url, init) =>
        budgetedFetch(budget(), url, {
          ...init,
          body: String(init.body),
          headers: {
            ...(init?.headers as Record<string, string>),
            authorization: `Bearer ${API_KEY}`,
            ...SESSION_HEADER,
          },
        }),
      usage,
    });
    if (ruleIds.size > 0) {
      expect(
        [...ruleIds].filter((id) => !rules.some((rule) => rule.id === id)),
        "题目用到的裁判规则都要在校准文件里",
      ).toEqual([]);
      const checked = await calibrateReasoningJudge(
        reasoning,
        rules,
        calibration.samples.filter((sample) => ruleIds.has(sample.rule)),
      );
      expect(checked.confidentMistakes, "裁判校准判错的样本").toEqual([]);
    }
    const outcomes: {
      id: string;
      prompt: string;
      trials: { ok: boolean; reasons: string[]; answer: string }[];
    }[] = [];
    for (const question of questions) {
      const trials: (typeof outcomes)[number]["trials"] = [];
      for (let trial = 1; trial <= RUNS && spentUsd() < CAP_USD; trial += 1) {
        let checked: Checked;
        try {
          checked = await (adapters[question.prompt] as (question: Question) => Promise<Checked>)(
            question,
          );
        } catch (error) {
          unlessOverBudget(error as Error);
          if (duplicateJudge?.overBudget()) break;
          checked = { reasons: [`${CALL_FAILED}${(error as Error).message}`], answer: "" };
        }
        const judged =
          checked.reasons.length === 0
            ? await judgeReasons(question, checked.answer, rules, reasoning)
            : [];
        const reasons = [...checked.reasons, ...judged];
        trials.push({ ok: reasons.length === 0, reasons, answer: checked.answer });
      }
      outcomes.push({ id: question.id, prompt: question.prompt, trials });
    }
    const byPrompt = new Map<string, { passed: number; trials: number }>();
    for (const outcome of outcomes) {
      const row = byPrompt.get(outcome.prompt) ?? { passed: 0, trials: 0 };
      row.trials += outcome.trials.length;
      row.passed += outcome.trials.filter(({ ok }) => ok).length;
      byPrompt.set(outcome.prompt, row);
    }
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    const report = {
      model: CHAT_MODEL,
      ...(duplicateJudge?.described() ?? {}),
      runs: RUNS,
      spentUsd: Number(spentUsd().toFixed(4)),
      prompts: Object.fromEntries(byPrompt),
      metric: {
        name: PROMPT ? `background-prompts.${PROMPT}.passRate` : "background-prompts.passRate",
        value:
          [...byPrompt.values()].reduce((sum, row) => sum + row.passed, 0) /
          Math.max(
            1,
            [...byPrompt.values()].reduce((sum, row) => sum + row.trials, 0),
          ),
      },
      outcomes,
    };
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, `${PROMPT ?? "all"}.json`),
      `${JSON.stringify(report, null, 2)}\n`,
    );
    const { outcomes: _, ...told } = report;
    const failed = outcomes.flatMap(({ id, trials }) =>
      trials.filter(({ ok }) => !ok).map(({ reasons }) => ({ id, reasons })),
    );
    console.log(JSON.stringify({ ...told, failed }, null, 2));
    duplicateJudge?.failWhenOverBudget();
    expect(
      outcomes.filter(({ trials }) => trials.length < RUNS).map(({ id }) => id),
      "花费到上限，这些题没考完",
    ).toEqual([]);
    expect(outcomes.length).toBeGreaterThan(0);
    expect(
      outcomes
        .flatMap(({ trials }) => trials)
        .some(({ reasons }) => !reasons[0]?.startsWith(CALL_FAILED)),
      "没有一题问到了模型",
    ).toBe(true);
  }, 3_600_000);
});
