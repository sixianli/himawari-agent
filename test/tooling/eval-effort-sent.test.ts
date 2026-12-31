import { describe, expect, it } from "vitest";
import { EffortWatch } from "../../scripts/evals/effort-sent.ts";

describe("考哪一档推理强度，就得真的发出哪一档", () => {
  it("两种接口的写法都认，后台小活另用一档也不算错", () => {
    const watch = new EffortWatch();
    watch.observe({ output_config: { effort: "high" } });
    watch.observe({ reasoning_effort: "high" });
    watch.observe({ thinking: { type: "disabled" } });
    watch.observe({});
    expect(watch.seen()).toEqual({ high: 2, off: 1, unset: 1 });
    expect(() => watch.requireSent("high")).not.toThrow();
  });

  it("选了高档却一次也没发出高档，这场考试不算数", () => {
    const watch = new EffortWatch();
    watch.observe({ output_config: { effort: "low" } });
    expect(() => watch.requireSent("high")).toThrow("EVAL_EFFORT_NOT_SENT");
  });

  it("没点名档位，或者一次也没问模型，就不拦", () => {
    const watch = new EffortWatch();
    expect(() => watch.requireSent("high")).not.toThrow();
    watch.observe({ output_config: { effort: "low" } });
    expect(() => watch.requireSent(null)).not.toThrow();
  });
});
