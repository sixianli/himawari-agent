import { describe, expect, it } from "vitest";
import { evalModel } from "../../scripts/evals/eval-model.ts";
import { assertToolLoading, ToolLoadingWatch, toolLoadingFrom } from "../fixtures/tool-loading.ts";

const request = (body: unknown) => Buffer.from(JSON.stringify(body));

describe("评测开和关“按需加载”的开关 [ADR-0360]", () => {
  it("没填时按生产给，填错就不开跑", () => {
    expect(toolLoadingFrom(undefined)).toBe("production");
    expect(toolLoadingFrom("all-resident")).toBe("all-resident");
    expect(() => toolLoadingFrom("off")).toThrow("EVAL_TOOL_LOADING_INVALID");
  });

  it("Messages 接口：开头的工具不算占位工具，追加进来的工具和找工具次数从对话里数，重复发的不重复数", () => {
    const watch = new ToolLoadingWatch();
    const tools = [
      { name: "web_search" },
      { name: "tool_search" },
      { name: "__pi_deferred_placeholder__" },
    ];
    watch.observe(request({ model: "m", messages: [{ role: "user", content: "起标题" }] }));
    watch.observe(request({ tools, messages: [{ role: "user", content: "提醒我" }] }));
    const later = {
      tools,
      messages: [
        { role: "user", content: "提醒我" },
        { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "tool_search" }] },
        {
          role: "system",
          content: [
            {
              type: "tool_addition",
              tool: { type: "tool_definition", definition: { name: "reminder_create" } },
            },
          ],
        },
      ],
    };
    watch.observe(request(later));
    watch.observe(request(later));
    expect(watch.seen()).toEqual({
      openingTools: ["web_search", "tool_search"],
      loadedTools: ["reminder_create"],
      searches: 1,
    });
  });

  it("[reverse] 该按需加载却把全部工具都发了，这一次作废", () => {
    const watch = new ToolLoadingWatch();
    watch.observe(
      request({ tools: [{ function: { name: "web_search" } }], messages: [{ content: "你好" }] }),
    );
    expect(() => assertToolLoading("production", watch.seen())).toThrow(
      "EVAL_TOOL_LOADING_NOT_IN_EFFECT",
    );
    expect(() => assertToolLoading("all-resident", watch.seen())).not.toThrow();
  });
});

describe("评测用哪个模型从环境里读", () => {
  it("没填时用 OpenCode Go 的模型和价格，填了就照填的来", () => {
    expect(evalModel({}).messagesEndpoint).toBe(false);
    const cost = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
    expect(
      evalModel({
        EVAL_MODEL: "some-model",
        EVAL_MODEL_COST: JSON.stringify(cost),
        EVAL_MODEL_API: "anthropic-messages",
      }),
    ).toEqual({
      model: "some-model",
      cost,
      messagesEndpoint: true,
      contextWindow: 1_048_576,
      maxTokens: 32_768,
      thinkingLevels: [],
    });
    expect(
      evalModel({
        EVAL_MODEL_ABILITIES:
          '{"contextWindow":200000,"maxTokens":8000,"thinkingLevels":["low","high"]}',
      }),
    ).toMatchObject({ contextWindow: 200_000, maxTokens: 8_000, thinkingLevels: ["low", "high"] });
  });

  it("[reverse] 价格缺一项就不开跑", () => {
    expect(() => evalModel({ EVAL_MODEL_COST: '{"input":2}' })).toThrow("EVAL_MODEL_COST_INVALID");
  });
});
