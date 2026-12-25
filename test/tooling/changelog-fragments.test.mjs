import { describe, expect, it } from "vitest";
import {
  checkPull,
  fragmentProblems,
  notesQuotedInTests,
  touchesApp,
} from "../../clients/apple/scripts/check-changelog-fragments.mjs";

const DIR = "clients/apple/Sources/HimawariManage/Changes";

describe("changelog fragments", () => {
  it("accepts a plain one-line note and the no-change marker", () => {
    expect(fragmentProblems("2026-12-10-chat-page.txt", "回答占满整行\n")).toEqual([]);
    expect(fragmentProblems("2026-12-10-internal.txt", "无")).toEqual([]);
  });

  it("rejects commit-style text, long text, empty text and bad names", () => {
    expect(fragmentProblems("2026-12-10-a.txt", "feat(ui): 新页面")).not.toEqual([]);
    expect(fragmentProblems("2026-12-10-a.txt", "修了 #1131")).not.toEqual([]);
    expect(fragmentProblems("2026-12-10-a.txt", "字".repeat(81))).not.toEqual([]);
    expect(fragmentProblems("2026-12-10-a.txt", "  ")).not.toEqual([]);
    expect(fragmentProblems("notes.txt", "好")).not.toEqual([]);
  });

  it("[I-261213-llxh] REVERSE: refuses a screen test that waits for one fixed note of the growing list", () => {
    const notes = ["健康页重做，每天只给一条摘要", "无"];
    const waits = (line) => [{ file: "SettingsPagesTests.swift", text: line }];
    expect(
      notesQuotedInTests(
        notes,
        waits('scrollUntilOnScreen(app.staticTexts["健康页重做，每天只给一条摘要"].firstMatch)'),
      ),
    ).toEqual([expect.stringContaining("CHANGELOG_NOTE_IN_UI_TEST SettingsPagesTests.swift")]);
    expect(notesQuotedInTests(notes, waits('app.staticTexts[newest.note]; note == "无"'))).toEqual(
      [],
    );
  });

  it("requires a fragment when a pull changes app code, but not for tests or server code", () => {
    const swift = { status: "M", file: "clients/apple/Sources/HimawariManage/AboutPage.swift" };
    expect(checkPull([swift], () => "")).toHaveLength(1);
    expect(
      checkPull([swift, { status: "A", file: `${DIR}/2026-12-10-x.txt` }], () => "新功能"),
    ).toEqual([]);
    expect(
      checkPull(
        [{ status: "M", file: "clients/apple/Tests/HimawariManageTests/ChangelogTests.swift" }],
        () => "",
      ),
    ).toEqual([]);
    expect(checkPull([{ status: "M", file: "apps/agent-service/src/a.ts" }], () => "")).toEqual([]);
    expect(touchesApp("clients/apple/App/UITests/SettingsPagesTests.swift")).toBe(false);
  });
});
