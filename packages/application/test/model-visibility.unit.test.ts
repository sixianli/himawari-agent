import { describe, expect, it } from "vitest";
import {
  highestClassification,
  isModelVisible,
  sameClassification,
  storedClassification,
} from "../src/services/model-visibility.ts";

describe("[RULE-memory-visible] model visibility", () => {
  it("lets the model see everything up to sensitive and never restricted", () => {
    expect(["public", "private", "sensitive", "restricted"].filter(isModelVisible)).toEqual([
      "public",
      "private",
      "sensitive",
    ]);
  });

  it("takes the highest classification and refuses an unknown one instead of treating it as low", () => {
    expect(highestClassification("private", ["public", "sensitive"])).toBe("private");
    expect(highestClassification("public", [])).toBe("private");
    expect(highestClassification("private", ["sensitive", "restricted"])).toBe("restricted");
    expect(() => highestClassification("private", ["secret" as never])).toThrow(
      "DATA_CLASSIFICATION_UNKNOWN",
    );
    expect(() => highestClassification(undefined as never, [])).toThrow(
      "DATA_CLASSIFICATION_UNKNOWN",
    );
  });

  it("reads old public and sensitive values as private and keeps only secrets apart", () => {
    expect(["public", "private", "sensitive", "restricted"].map(storedClassification)).toEqual([
      "private",
      "private",
      "private",
      "restricted",
    ]);
    expect(() => storedClassification("secret")).toThrow("DATA_CLASSIFICATION_UNKNOWN");
    expect(sameClassification("sensitive", "private")).toBe(true);
    expect(sameClassification("public", "sensitive")).toBe(true);
    expect(sameClassification("private", "restricted")).toBe(false);
    expect(sameClassification("secret", "secret")).toBe(false);
    expect(sameClassification(null, null)).toBe(true);
    expect(sameClassification(undefined, "private")).toBe(false);
  });
});
