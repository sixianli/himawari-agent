import { describe, expect, it } from "vitest";
import {
  checkLongPresses,
  readUiTestFiles,
  singleShotLongPresses,
} from "../../clients/apple/scripts/check-ui-long-press.mjs";

const before = `
    func testCopyingAnAnswerPutsItWhereYouCanPasteIt() {
        field.press(forDuration: 1.2)
        let paste = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["粘贴", "Paste"])).firstMatch
        XCTAssertTrue(paste.waitForExistence(timeout: 5), "after copying, long-pressing the chat input did not offer Paste")
    }
    private func choose() {
        answer.press(forDuration: 1.5)
        let item = app.buttons["复制"].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 5), "long-pressing the answer did not offer 复制")
    }
`;

describe("界面测试里长按后等菜单，必须走会重按的辅助函数（事故 I-261205-75nu）", () => {
  it("12-04 和 12-05 失败的写法（按一次就等 5 秒）会被查出来", () => {
    expect(singleShotLongPresses(before).map((hit) => hit.line)).toEqual([3, 8]);
    const problems = checkLongPresses([{ name: "ChatMessageMenuTests.swift", source: before }]);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("UI_LONG_PRESS_SINGLE_SHOT ChatMessageMenuTests.swift:3");
  });

  it("12-06 端到端测试里按一次就等的写法也会被查出来（以前这个文件被放过）", () => {
    const endToEnd = `
    private func pressWhenStill(_ bubble: XCUIElement) {
        bubble.press(forDuration: 1.0)
    }
`;
    const problems = checkLongPresses([{ name: "EndToEndTests.swift", source: endToEnd }]);
    expect(problems).toEqual([
      "UI_LONG_PRESS_SINGLE_SHOT EndToEndTests.swift:3 bubble.press(forDuration: 1.0)",
    ]);
  });

  it("拖动手势和辅助函数自己的那一次按压不算", () => {
    const drag =
      "start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.3)";
    expect(singleShotLongPresses(drag)).toEqual([]);
    expect(
      checkLongPresses([
        { name: "DemoSceneSupport.swift", source: "target.press(forDuration: duration)" },
      ]),
    ).toEqual([]);
  });

  it("仓库里现在的界面测试没有一次性长按", () => {
    expect(checkLongPresses(readUiTestFiles())).toEqual([]);
  });

  it("辅助函数存在，并且会按多次", () => {
    const support = readUiTestFiles().find((file) => file.name === "DemoSceneSupport.swift").source;
    expect(support).toMatch(
      /static func longPress\(.*until appears: XCUIElement.*attempts: Int = 3/,
    );
    expect(support).toMatch(/for _ in 0\.\.<attempts \{\s*target\.press\(forDuration: duration\)/);
  });
});

const pressesLineUnderHimawari = (source) =>
  source
    .split(/\n(?= {4}(?:private |static |@MainActor )*func )/)
    .filter((body) => body.includes('"next-17-chat-long-answer"') && /第2\d站/.test(body))
    .filter((body) => /longPress\(|singlePresses\(/.test(body));

describe("[I-261230-9uk5] 长回答停在最新时，头像盖着“第 20 站”那几行，长按要按别的行", () => {
  it("1 月 1 日红的写法会被查出来", () => {
    const old = `
    func testOneOrdinaryLongPress() {
        let long = singlePresses(scene: "next-17-chat-long-answer", text: "第20站")
    }
`;
    expect(pressesLineUnderHimawari(old)).toHaveLength(1);
    expect(pressesLineUnderHimawari(old.replace("第20站", "第30站"))).toEqual([]);
  });

  it("仓库里的界面测试都没有这样按", () => {
    const sources = readUiTestFiles().map((file) => file.source);
    expect(sources.some((source) => source.includes("next-17-chat-long-answer"))).toBe(true);
    expect(sources.flatMap(pressesLineUnderHimawari)).toEqual([]);
  });
});
