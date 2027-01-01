import { THINKING_TOKENS } from "@himawari-agent/runtime-pi";
import { afterEach, describe, expect, it, vi } from "vitest";
import { measuredQuestion, sittingOf } from "../../scripts/evals/exam-sitting.ts";
import { type Examinee, openExaminee } from "../../scripts/evals/examinee.ts";

const THINKS_ALWAYS = "claude-2/claude-sonnet-5-6";
const CAN_STOP_THINKING = "claude-2/claude-haiku-5-5";

const LIMITS = { maxOutputTokens: 1024, requestTimeoutMs: 60_000 };

const open: Examinee[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(open.splice(0).map((examinee) => examinee.close()));
});

interface Asked {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown> | null;
}

function sse(type: string, data: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

function answer(text: string, stopReason = "end_turn"): Response {
  return new Response(
    [
      sse("message_start", {
        message: {
          id: "msg-1",
          type: "message",
          role: "assistant",
          model: "answering",
          content: [],
          stop_reason: null,
          usage: { input_tokens: 1000, output_tokens: 0 },
        },
      }),
      sse("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
      sse("content_block_delta", { index: 0, delta: { type: "text_delta", text } }),
      sse("content_block_stop", { index: 0 }),
      sse("message_delta", { delta: { stop_reason: stopReason }, usage: { output_tokens: 100 } }),
      sse("message_stop", {}),
    ].join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

const refused = (status: number) =>
  new Response(JSON.stringify({ type: "error", error: { type: "x", message: "busy" } }), {
    status,
    headers: { "content-type": "application/json" },
  });

async function sit(input: {
  readonly model: string;
  readonly answers: readonly (() => Response)[];
  readonly capUsd?: number;
}) {
  vi.stubEnv("EVAL_BASE_URL", "https://models.invalid/v1");
  vi.stubEnv("EVAL_MODEL", input.model);
  vi.stubEnv("EVAL_MODEL_API", "anthropic-messages");
  vi.stubEnv("EVAL_MODEL_COST", '{"input":2,"output":10,"cacheRead":0.1,"cacheWrite":2.5}');
  vi.stubEnv(
    "EVAL_MODEL_ABILITIES",
    '{"contextWindow":200000,"maxTokens":64000,"thinkingLevels":["low","medium"]}',
  );
  vi.stubEnv("EVAL_API_KEY", "loopback-fixture-key");
  const asked: Asked[] = [];
  const answers = [...input.answers];
  const examinee = await openExaminee({
    capUsd: input.capUsd ?? 1,
    pauseMs: () => 0,
    fetch: async (url, init) => {
      const body = init.body
        ? (JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) as Record<string, unknown>)
        : null;
      asked.push({ url, headers: init.headers as Record<string, string>, body });
      return (answers.shift() as () => Response)();
    },
  });
  open.push(examinee);
  return { examinee, asked };
}

describe("考试时的答题人", () => {
  it("照生产后台的发法问：走 Messages 接口，关不掉思考的用最低一档，记下用时和花费", async () => {
    const { examinee, asked } = await sit({
      model: THINKS_ALWAYS,
      answers: [() => answer("订票")],
    });
    const answered = await examinee.ask("起个标题", LIMITS);
    expect(answered.text).toBe("订票");
    expect(answered.usd).toBeCloseTo(0.003, 9);
    expect(answered.ms).toBeGreaterThanOrEqual(0);
    expect(examinee.thinkingLevel).toBe("low");
    expect(examinee.budget.spentUsd).toBeCloseTo(0.003, 9);
    expect(asked[0]).toMatchObject({
      url: expect.stringMatching(/^https:\/\/models\.invalid\/v1\/messages/u),
      headers: { "x-api-key": "loopback-fixture-key" },
      body: {
        model: THINKS_ALWAYS,
        max_tokens: 1024 + THINKING_TOKENS,
        thinking: { type: "adaptive" },
        output_config: { effort: "low" },
      },
    });
    expect(JSON.stringify(asked[0]?.body?.["messages"])).toContain("起个标题");
  });

  it("[ADR-0440] 想得太久、线上早就不等了的回答，算没交卷", async () => {
    const { examinee } = await sit({ model: THINKS_ALWAYS, answers: [() => answer("订票")] });
    expect((await examinee.ask("起个标题", { ...LIMITS, requestTimeoutMs: -1 })).text).toBe("");
  });

  it("能关思考的就关掉，和生产一样", async () => {
    const { examinee, asked } = await sit({
      model: CAN_STOP_THINKING,
      answers: [() => answer("订票")],
    });
    await examinee.ask("起个标题", LIMITS);
    expect(examinee.thinkingLevel).toBe("off");
    expect(asked[0]?.body?.["thinking"]).toEqual({ type: "disabled" });
  });

  it("点名想多深时，发出去的就是那一档，成绩上也写那一档", async () => {
    vi.stubEnv("EVAL_BASE_URL", "https://models.invalid/v1");
    vi.stubEnv("EVAL_MODEL", "thinks-when-asked");
    vi.stubEnv("EVAL_API_KEY", "loopback-fixture-key");
    vi.stubEnv("EVAL_THINKING_LEVEL", "high");
    const efforts: unknown[] = [];
    const examinee = await openExaminee({
      capUsd: 1,
      pauseMs: () => 0,
      fetch: async (_url, init) => {
        efforts.push(
          JSON.parse(new TextDecoder().decode(init.body as Uint8Array))["reasoning_effort"],
        );
        const chunk = (choice: object, rest = {}) =>
          `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, ...choice }], ...rest })}\n\n`;
        return new Response(
          `${chunk({ delta: { role: "assistant", content: "订票" }, finish_reason: null })}${chunk({ delta: {}, finish_reason: "stop" }, { usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })}data: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    open.push(examinee);
    expect((await examinee.ask("起个标题", LIMITS)).text).toBe("订票");
    expect(efforts).toEqual(["high"]);
    expect(examinee.thinkingLevel).toBe("high");
  });

  it("模型商忙就再问，写不完就算没交卷，不让整场考试停下", async () => {
    const { examinee, asked } = await sit({
      model: CAN_STOP_THINKING,
      answers: [() => refused(529), () => answer("写到一半", "max_tokens")],
    });
    expect(await examinee.ask("起个标题", LIMITS)).toMatchObject({ text: "", usd: 0.0512 });
    expect(asked).toHaveLength(2);
  });

  it("钱不够问下一次就不问，停下来", async () => {
    const { examinee, asked } = await sit({
      model: CAN_STOP_THINKING,
      answers: [],
      capUsd: 0.000_1,
    });
    await expect(examinee.ask("起个标题", LIMITS)).rejects.toThrow("EVAL_BUDGET_WOULD_EXCEED");
    expect(asked).toHaveLength(0);
  });

  it("一道题考几遍，用时取中位数，花费取平均；平时跑分不写成考试", () => {
    expect(
      measuredQuestion([
        { ms: 100, usd: 0.01 },
        { ms: 900, usd: 0.02 },
        { ms: 200, usd: 0.03 },
      ]),
    ).toEqual({ ms: 200, usd: 0.02 });
    const examinee = { model: "small", thinkingLevel: null };
    expect(sittingOf(examinee, 8, 0.07)).toEqual({});
    vi.stubEnv("EVAL_EXAM", "1");
    expect(sittingOf(examinee, 8, 0.07)).toEqual({
      exam: { model: "small", thinkingLevel: null, questionsInSet: 8, spentUsd: 0.07 },
    });
  });
});
