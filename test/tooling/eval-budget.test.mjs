import { describe, expect, it } from "vitest";
import {
  budgetedFetch,
  createEvalBudget,
  EvalBudgetExceeded,
  EvalCapTooTight,
  usageFromResponseText,
} from "../../scripts/evals/eval-budget.mjs";

const sonnet = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };

describe("评测花费上限在发请求之前判断", () => {
  it("运行 50281299206 那样快到上限时，下一次可能超过上限的请求不发，花费不越过上限", () => {
    const budget = createEvalBudget({ capUsd: 2.5, price: sonnet });
    const request = { requestBytes: 300_000, maxOutputTokens: 8_000 };
    let sent = 0;
    for (;;) {
      let admission;
      try {
        admission = budget.admit(request);
      } catch (error) {
        expect(error).toBeInstanceOf(EvalBudgetExceeded);
        expect(error.message).toMatch(/^EVAL_BUDGET_WOULD_EXCEED/u);
        break;
      }
      admission.settle({ input: 90_000, output: 3_000 });
      sent += 1;
    }
    expect(sent).toBeGreaterThan(0);
    expect(budget.spentUsd).toBeLessThanOrEqual(2.5);
  });

  it("第一次按每字节一个 token 的最坏情况估，学到实际比例后估得更准，但仍留余量", () => {
    const budget = createEvalBudget({ capUsd: 100, price: sonnet });
    const request = { requestBytes: 3_000, maxOutputTokens: 100 };
    const first = budget.estimateUsd(request);
    expect(first).toBeCloseTo((3_000 * 2.5 + 100 * 10) / 1_000_000, 10);
    budget.admit(request).settle({ input: 1_000, output: 50 });
    const later = budget.estimateUsd(request);
    expect(later).toBeLessThan(first);
    expect(later).toBeGreaterThan((1_000 * 2.5 + 100 * 10) / 1_000_000);
  });

  it("回执里读不到用量时按预估全额记账", () => {
    const budget = createEvalBudget({ capUsd: 1, price: sonnet });
    const admission = budget.admit({ requestBytes: 1_000, maxOutputTokens: 1_000 });
    admission.settle(undefined);
    expect(budget.spentUsd).toBeCloseTo(admission.estimateUsd, 12);
  });

  it("还没结算的请求也算进已占用的额度", () => {
    const budget = createEvalBudget({ capUsd: 0.03, price: sonnet });
    budget.admit({ requestBytes: 4_000, maxOutputTokens: 1_000 });
    expect(() => budget.admit({ requestBytes: 4_000, maxOutputTokens: 1_000 })).toThrow(
      EvalBudgetExceeded,
    );
  });

  it("固定价的调用超过上限也不花", () => {
    const budget = createEvalBudget({ capUsd: 0.01, price: sonnet });
    budget.spendFixed(0.006);
    expect(() => budget.spendFixed(0.006)).toThrow(EvalBudgetExceeded);
    expect(budget.spentUsd).toBeCloseTo(0.006, 12);
  });

  function finishOne(budget) {
    budget
      .admit({ requestBytes: 1_000, maxOutputTokens: 16_000 })
      .settle({ input: 13_000, output: 1_000 });
  }

  it("运行 50980874158 那样上限只比总花费多一点时，做完第一题就停，并写明要提到多少", () => {
    const budget = createEvalBudget({ capUsd: 0.36, price: sonnet });
    finishOne(budget);
    expect(budget.spentUsd).toBeCloseTo(0.036, 12);
    let stopped;
    try {
      budget.finishedRuns(1, 6);
    } catch (error) {
      stopped = error;
    }
    expect(stopped).toBeInstanceOf(EvalCapTooTight);
    expect(stopped.message).toMatch(/^EVAL_CAP_TOO_TIGHT 做完 1\/6 题次/u);
    expect(stopped.projectedUsd).toBeGreaterThan(0.36);
    expect(stopped.message).toContain(
      `${(Math.ceil(stopped.projectedUsd * 100) / 100).toFixed(2)} 美元以上`,
    );
  });

  it("照提示的数提高上限后，同样的题一路做完都不会停", () => {
    const budget = createEvalBudget({ capUsd: 0.4, price: sonnet });
    for (let done = 1; done <= 6; done += 1) {
      finishOne(budget);
      budget.finishedRuns(done, 6);
    }
    expect(budget.spentUsd).toBeCloseTo(0.216, 12);
  });

  it("已经做过一半就不再提前停，留给逐次的上限判断", () => {
    const budget = createEvalBudget({ capUsd: 0.3, price: sonnet });
    for (let done = 1; done <= 4; done += 1) finishOne(budget);
    expect(() => budget.finishedRuns(4, 6)).not.toThrow();
    expect(() => budget.finishedRuns(3, 6)).toThrow(EvalCapTooTight);
  });

  it("没设上限就不能开跑", () => {
    expect(() => createEvalBudget({ capUsd: 0, price: sonnet })).toThrow(/CAP_REQUIRED/u);
  });
});

describe("从模型回执里读用量", () => {
  it("读 Anthropic 流式回执的输入、缓存和输出", () => {
    const text = [
      "event: message_start",
      'data: {"type":"message_start","message":{"usage":{"input_tokens":12,"cache_creation_input_tokens":300,"cache_read_input_tokens":4000,"output_tokens":1}}}',
      "event: message_delta",
      'data: {"type":"message_delta","usage":{"output_tokens":250}}',
    ].join("\n");
    expect(usageFromResponseText(text)).toEqual({
      input: 12,
      cacheRead: 4000,
      cacheWrite: 300,
      output: 250,
    });
  });

  it("读 OpenAI 兼容流式回执最后一块的用量", () => {
    const text = [
      'data: {"choices":[{"delta":{"content":"好"}}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":40,"prompt_tokens_details":{"cached_tokens":600}}}',
      "data: [DONE]",
    ].join("\n");
    expect(usageFromResponseText(text)).toEqual({
      input: 400,
      cacheRead: 600,
      cacheWrite: 0,
      output: 40,
    });
  });

  it("读不到用量时返回空", () => {
    expect(usageFromResponseText('data: {"choices":[]}')).toBeUndefined();
  });
});

describe("经预算发的请求", () => {
  it("按回执用量记账；超上限的请求根本不发出去", async () => {
    const budget = createEvalBudget({ capUsd: 0.01, price: sonnet });
    const sent = [];
    const fake = async (_url, init) => {
      sent.push(init.body);
      return new Response(
        JSON.stringify({ usage: { prompt_tokens: 100, completion_tokens: 10 } }),
        { status: 200 },
      );
    };
    const body = JSON.stringify({ max_tokens: 200, messages: [{ role: "user", content: "嗨" }] });
    const response = await budgetedFetch(
      budget,
      "http://model/x",
      { method: "POST", body },
      { fetch: fake },
    );
    expect(await response.json()).toMatchObject({ usage: { prompt_tokens: 100 } });
    expect(budget.spentUsd).toBeCloseTo((100 * 2 + 10 * 10) / 1_000_000, 12);
    const huge = JSON.stringify({
      max_tokens: 4_000,
      messages: [{ role: "user", content: "字".repeat(5_000) }],
    });
    await expect(
      budgetedFetch(budget, "http://model/x", { method: "POST", body: huge }, { fetch: fake }),
    ).rejects.toBeInstanceOf(EvalBudgetExceeded);
    expect(sent).toHaveLength(1);
  });

  it("没写最多输出多少 token 的请求不发", async () => {
    const budget = createEvalBudget({ capUsd: 1, price: sonnet });
    await expect(
      budgetedFetch(
        budget,
        "http://model/x",
        { method: "POST", body: "{}" },
        { fetch: async () => new Response("{}") },
      ),
    ).rejects.toThrow(/MAX_OUTPUT_REQUIRED/u);
  });
});
