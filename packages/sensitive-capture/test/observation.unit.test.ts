import { describe, expect, it } from "vitest";
import { redactObservation } from "../src/index.js";

describe("redactObservation", () => {
  it("redacts nested credentials, URLs and cycles while retaining non-secret data", () => {
    const value: Record<string, unknown> = {
      role: "assistant",
      credential: "test-value",
      content: [
        "https://example.test/a?token=test-value&q=weather",
        null,
        42,
        { authorization: "test-value" },
      ],
    };
    value["self"] = value;
    expect(redactObservation(value)).toMatchObject({
      role: "assistant",
      credential: "[REDACTED]",
      self: "[REDACTED_CYCLE]",
      content: [
        "https://example.test/a?token=%5BREDACTED%5D&q=weather",
        null,
        42,
        { authorization: "[REDACTED]" },
      ],
    });
    expect(value["credential"]).toBe("test-value");
  });
});
