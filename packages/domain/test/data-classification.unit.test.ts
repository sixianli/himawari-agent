import { describe, expect, it } from "vitest";
import {
  highestClassification,
  isDataClassification,
  isStoredClassification,
  sameClassification,
  storedClassification,
  storedValuesAtMost,
} from "../src/data-classification.ts";

describe("[ADR 0331] only private and restricted remain", () => {
  it("reads the old public and sensitive values as private and keeps restricted apart", () => {
    expect(["public", "private", "sensitive", "restricted"].map(storedClassification)).toEqual([
      "private",
      "private",
      "private",
      "restricted",
    ]);
    expect(sameClassification("sensitive", "private")).toBe(true);
    expect(sameClassification("public", "restricted")).toBe(false);
    expect(highestClassification("private", ["sensitive", "public"])).toBe("private");
    expect(highestClassification("private", ["sensitive", "restricted"])).toBe("restricted");
    expect(() => storedClassification("secret")).toThrow("DATA_CLASSIFICATION_UNKNOWN");
  });

  it("lists every recorded value up to a ceiling, old ones included", () => {
    expect(storedValuesAtMost("private")).toEqual(["public", "private", "sensitive"]);
    expect(storedValuesAtMost("restricted")).toEqual([
      "public",
      "private",
      "sensitive",
      "restricted",
    ]);
  });

  it("tells a recorded value from a value written today", () => {
    expect(
      ["public", "private", "sensitive", "restricted", "secret", 1].map(isDataClassification),
    ).toEqual([true, true, true, true, false, false]);
    expect(
      ["public", "private", "sensitive", "restricted", "secret", null].map(isStoredClassification),
    ).toEqual([false, true, false, true, false, false]);
  });
});
