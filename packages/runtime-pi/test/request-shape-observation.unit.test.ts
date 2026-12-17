import { describe, expect, it } from "vitest";
import { requestShapeOf } from "../src/request-shape-observation.js";

const said = (text: string, marked: boolean) => ({
  role: "user",
  content: [
    { type: "text", text, ...(marked ? { cache_control: { type: "ephemeral", ttl: "1h" } } : {}) },
  ],
});

describe("request shape", () => {
  it("does not count a cache mark that moved on to the newest message as a change to the older one", () => {
    const first = requestShapeOf(JSON.stringify({ model: "m", messages: [said("早上好", true)] }));
    const second = requestShapeOf(
      JSON.stringify({
        model: "m",
        messages: [said("早上好", false), { role: "assistant", content: "好" }, said("在吗", true)],
      }),
    );
    expect(second?.messages[0]).toBe(first?.messages[0]);
  });

  it("still counts a changed message text as a change", () => {
    const first = requestShapeOf(JSON.stringify({ model: "m", messages: [said("早上好", true)] }));
    const second = requestShapeOf(
      JSON.stringify({ model: "m", messages: [said("晚上好", false), said("在吗", true)] }),
    );
    expect(second?.messages[0]).not.toBe(first?.messages[0]);
  });
});
