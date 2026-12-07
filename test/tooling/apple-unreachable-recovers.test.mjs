import { expect, it } from "vitest";
import {
  checkRegistry,
  checkUnreachableRecovers,
  findUnreachableTexts,
} from "../../clients/apple/scripts/check-unreachable-recovers.mjs";

const mainChat = "clients/apple/Tests/X.swift::theMainChatOpensByItself";
const testFile = {
  "clients/apple/Tests/X.swift": "    @Test func theMainChatOpensByItself() async {}",
};
const read = (file) => testFile[file] ?? null;

it("finds every Chinese unreachable text in strings files and Swift literals", () => {
  const strings = '"main.retry" = "连不上 Himawari，点这里再试";\n"main.ok" = "好";\n';
  expect(
    findUnreachableTexts(
      strings,
      "Sources/HimawariShell/Resources/zh-Hans.lproj/Localizable.strings",
    ),
  ).toEqual([{ id: "HimawariShell:main.retry", text: "连不上 Himawari，点这里再试" }]);
  expect(
    findUnreachableTexts(
      '"main.retry" = "連不上";',
      "Sources/HimawariShell/Resources/ja.lproj/Localizable.strings",
    ),
  ).toEqual([]);
  expect(
    findUnreachableTexts(
      'static var a: String { text("连不上模型路由", en: "x") }',
      "Sources/A.swift",
    ),
  ).toEqual([{ id: "Sources/A.swift#连不上模型路由", text: "连不上模型路由" }]);
});

it("fails the 2026-12-07 main chat that stayed on its unreachable text with no recovery test", () => {
  const texts = [{ id: "HimawariShell:main.retry" }];
  expect(checkRegistry(texts, { texts: {} }, read)).toEqual([
    "UNREACHABLE_TEXT_UNREGISTERED HimawariShell:main.retry",
  ]);
  expect(checkRegistry(texts, { texts: { "HimawariShell:main.retry": {} } }, read)).toEqual([
    "UNREACHABLE_TEXT_NO_RECOVERY_TEST HimawariShell:main.retry",
  ]);
  expect(
    checkRegistry(
      texts,
      {
        texts: { "HimawariShell:main.retry": { recovers: ["clients/apple/Tests/X.swift::gone"] } },
      },
      read,
    ),
  ).toEqual([
    "UNREACHABLE_RECOVERY_TEST_MISSING HimawariShell:main.retry clients/apple/Tests/X.swift::gone",
  ]);
});

it("passes a text with a real recovery test or a stated reason, and flags stale entries", () => {
  const texts = [{ id: "a" }, { id: "b" }];
  const registry = {
    texts: { a: { recovers: [mainChat] }, b: { notAPage: "一次操作的结果" }, c: { notAPage: "x" } },
  };
  expect(checkRegistry(texts, registry, read)).toEqual(["UNREACHABLE_REGISTRY_STALE c"]);
});

it("the repository registry covers every unreachable text in the apps", () => {
  const { texts, problems } = checkUnreachableRecovers();
  expect(texts.length).toBeGreaterThan(0);
  expect(problems).toEqual([]);
});
