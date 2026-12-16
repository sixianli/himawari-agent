import { describe, expect, it } from "vitest";
import { checkClassificationGates } from "../../scripts/check-classification-gates.mjs";

const run = (sources) =>
  checkClassificationGates({
    files: Object.keys(sources),
    read: (file) => sources[file],
  });

describe("[I-129] only passwords and keys may be kept from a model", () => {
  it("refuses the model configuration check that froze the main conversation", () => {
    const errors = run({
      "packages/application/src/services/admission.ts":
        "if (!bound.descriptor.allowedDataClassifications.includes(dataClassification)) throw x;",
    });
    expect(errors).toEqual([
      expect.stringMatching(/^DESCRIPTOR_CLASSIFICATION_GATE .*admission\.ts:1 /),
    ]);
  });

  it("refuses an allow list without sensitive and a comparison with one level", () => {
    const errors = run({
      "apps/agent-service/src/search.ts":
        'const SEARCH_VISIBLE = Object.freeze(["public", "private"]);\nif (intent.dataClassification !== "private") return;\nif ("sensitive" === record.classification) hide();',
    });
    expect(errors.map((error) => error.split(" ")[0])).toEqual([
      "CLASSIFICATION_LEVEL_COMPARED",
      "CLASSIFICATION_LEVEL_COMPARED",
      "CLASSIFICATION_ALLOW_LIST",
      "CLASSIFICATION_LEGACY_LIST",
    ]);
  });

  it("[I-261213-riye] refuses two levels compared directly, the check that emptied the steps page", () => {
    const errors = run({
      "packages/application/src/services/thread-execution-projection.ts":
        "if (\n      !payload ||\n      payload.dataClassification !== event.dataClassification\n    )\n      throw x;",
    });
    expect(errors).toEqual([
      expect.stringMatching(/^CLASSIFICATIONS_COMPARED .*thread-execution-projection\.ts:3 /),
    ]);
    expect(
      run({
        "packages/application/src/services/thread-execution-projection.ts":
          "if (!payload || !sameClassification(payload.dataClassification, event.dataClassification)) throw x;",
      }),
    ).toEqual([]);
  });

  it("accepts the single password and key check", () => {
    expect(
      run({
        "apps/agent-service/src/fine.ts":
          'if (!isModelVisible(intent.dataClassification)) return;\nif (payload.dataClassification === "restricted") return;',
      }),
    ).toEqual([]);
  });

  it("[ADR 0331] refuses the old public and sensitive values that were still written as lists and defaults", () => {
    const codes = (source) =>
      run({ "packages/persistence-sqlite/src/old.ts": source }).map((error) => error.split(" ")[0]);
    expect(
      codes('const MODEL_VISIBLE_CLASSIFICATIONS = new Set(["public", "private", "sensitive"]);'),
    ).toEqual(["CLASSIFICATION_LEGACY_LIST"]);
    expect(codes('    classification: enumOf(["private", "sensitive"]),')).toEqual([
      "CLASSIFICATION_LEGACY_LIST",
    ]);
    expect(
      codes(
        '    value === "public" || value === "private" || value === "sensitive" || value === "restricted"',
      ),
    ).toContain("CLASSIFICATION_LEGACY_LIST");
    expect(codes('type Level = "sensitive" | "restricted";')).toEqual([
      "CLASSIFICATION_LEGACY_LIST",
    ]);
    expect(
      codes(
        '        dataClassification: highestClassification(\n          "public",\n          xs,',
      ),
    ).toEqual(["CLASSIFICATION_LEGACY_VALUE"]);
    expect(codes('          dataClassification: "sensitive",')).toEqual([
      "CLASSIFICATION_LEGACY_VALUE",
    ]);
    expect(
      codes(
        "          ) VALUES (?, ?, ?, ?, ?, ?, 'sensitive', ?, 'active', NULL, ?, ?, NULL, NULL)`,",
      ),
    ).toEqual(["CLASSIFICATION_LEGACY_SQL"]);
  });

  it("leaves other words that happen to be public or sensitive alone", () => {
    expect(
      run({
        "apps/agent-service/src/browser.ts":
          'const BROWSER_PROFILES = ["public", "owner"] as const;\nconst SKIP_REASONS = ["category", "sensitive", "own_mail"] as const;\nif (raw === "public" && profile === "owner") throw x;\nconst MODEL_VISIBLE = new Set<string>(storedValuesAtMost("private"));',
      }),
    ).toEqual([]);
  });

  it("lets the one folding function name the old values", () => {
    expect(
      run({
        "packages/domain/src/data-classification.ts":
          'export function isStoredClassification(value) {\n  return value === "private" || value === "restricted";\n}\nconst OLD = ["public", "private", "sensitive", "restricted"];',
      }),
    ).toEqual([]);
  });
});
