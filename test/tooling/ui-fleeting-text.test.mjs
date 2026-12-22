import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkFleetingTexts,
  fleetingTexts,
} from "../../clients/apple/scripts/check-ui-fleeting-text.mjs";
import { readUiTestFiles } from "../../clients/apple/scripts/check-ui-long-press.mjs";

const failedOnTheMac = `
    func testTheCopyButtonOnACodeBlockSaysItWasCopied() {
        let app = DemoApp.launch("next-5-chat-rich")
        let copied = app.staticTexts[SourceText.zh("HimawariChat", "chat.copied")].firstMatch
        copy.tap()
        XCTAssertTrue(copied.waitForExistence(timeout: 3), "copying the code says nothing")
    }

    func testSomethingElse() {
        let app = DemoApp.launch("04-chat", arguments: ["-himawari.chat.copiedSeconds", "30"])
    }
`;

describe("界面测试等一闪而过的提示时，要让 App 多停一会儿（苹果运行 51083005423）", () => {
  it("12-23 失败的写法会被查出来，旁边的测试带了参数也不算数", () => {
    const problems = checkFleetingTexts([
      { name: "ChatMessageMenuTests.swift", source: failedOnTheMac },
    ]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(
      "UI_FLEETING_TEXT ChatMessageMenuTests.swift:2 testTheCopyButtonOnACodeBlockSaysItWasCopied",
    );
  });

  it("仓库里现在的界面测试都带了参数", () => {
    expect(checkFleetingTexts(readUiTestFiles())).toEqual([]);
  });

  it("App 真的会读这些参数", () => {
    for (const { argument, readBy } of fleetingTexts) {
      const source = readFileSync(path.join("clients/apple/Sources", readBy), "utf8");
      expect(source).toContain(`forKey: "${argument.slice(1)}"`);
    }
  });
});
