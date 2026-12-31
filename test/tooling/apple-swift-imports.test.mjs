import { expect, it } from "vitest";
import { findMissingImports } from "../../clients/apple/scripts/check-swift-imports.mjs";

const tokens = {
  "Sources/HimawariDesign/Tokens.swift":
    "public enum DesignTokens {\n    static let size = 12\n}\n",
};
const test = (imports) => ({
  ...tokens,
  "Tests/HimawariChatTests/RowTests.swift": `import Testing\n${imports}\nstruct RowTests {\n    let size = DesignTokens.size\n}\n`,
});

it("reports the test that used the design sizes without importing their module", () => {
  expect(findMissingImports(test("@testable import HimawariChat"))).toEqual([
    {
      file: "Tests/HimawariChatTests/RowTests.swift",
      line: 4,
      name: "DesignTokens",
      module: "HimawariDesign",
    },
  ]);
  expect(findMissingImports(test("import HimawariDesign"))).toEqual([]);
});

it("reports a name imported only for the other platform", () => {
  const found = findMissingImports(test("#if os(iOS)\nimport HimawariDesign\n#endif"));
  expect(found.map(({ name }) => name)).toEqual(["DesignTokens"]);
});

it("accepts names passed on by an imported module and names the module declares itself", () => {
  expect(
    findMissingImports({
      ...test("import HimawariChat"),
      "Sources/HimawariChat/All.swift": "@_exported import HimawariDesign\n",
    }),
  ).toEqual([]);
  expect(
    findMissingImports({
      ...tokens,
      "Sources/HimawariChat/Own.swift": "enum DesignTokens {}\nlet a = DesignTokens.self\n",
    }),
  ).toEqual([]);
});
