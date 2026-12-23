import { describe, expect, it } from "vitest";
import { importDuplicateVerdict } from "../src/index.js";

describe("[A4] memory import duplicate verdict", () => {
  it("calls it the same thing only when the judge is sure enough, and asks the owner otherwise", () => {
    const at = (confidence: number) =>
      importDuplicateVerdict({ matchKey: "m0", confidence }, { minConfidence: 800 });
    expect(at(800)).toBe("same");
    expect(at(790)).toBe("unsure");
    expect(at(0)).toBe("unsure");
  });

  it("is different without a match and skipped without an answer", () => {
    expect(
      importDuplicateVerdict({ matchKey: null, confidence: 1_000 }, { minConfidence: 800 }),
    ).toBe("different");
    expect(importDuplicateVerdict(undefined, { minConfidence: 800 })).toBe("skipped");
  });
});
