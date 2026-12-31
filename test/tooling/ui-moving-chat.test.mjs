import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const directory = new URL("../../clients/apple/App/UITests/", import.meta.url);

function readOnceWhileMoving(source) {
  const tests = source.split(/\n(?= {4}(?:private |static |@MainActor )*func )/);
  return tests
    .filter((body) => /DemoApp\.launch\("[^"]*chat-live[^"]*"/.test(body))
    .flatMap((body) =>
      body
        .split("\n")
        .filter(
          (line) =>
            /XCTAssert(True|False)\([^{]*\.isHittable/.test(line) ||
            /windows\.firstMatch\.coordinate\(withNormalizedOffset: \.zero\)/.test(line),
        ),
    )
    .map((line) => line.trim());
}

const inScene = (line) => `
    func testSomething() {
        let app = DemoApp.launch("next-17-chat-live-slow")
        ${line}
    }
`;

describe("回答还在写时聊天会一直动，界面测试不能只读一次位置", () => {
  it("只问一次能不能点会被查出来", () => {
    expect(readOnceWhileMoving(inScene('XCTAssertTrue(middle.isHittable, "x")'))).toHaveLength(1);
  });

  it("按事先存下的屏幕位置点会被查出来", () => {
    const line =
      "app.windows.firstMatch.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: words.maxX - 32, dy: words.midY)).doubleTap()";
    expect(readOnceWhileMoving(inScene(line))).toHaveLength(1);
  });

  it("等到能点、按元素当时的位置点，都放行", () => {
    const waits = "XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { middle.isHittable })";
    const placed = "own.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5)).doubleTap()";
    expect(readOnceWhileMoving(inScene(`${waits}\n        ${placed}`))).toEqual([]);
  });

  it("仓库里的界面测试都没有这样写", () => {
    const files = readdirSync(directory).filter((name) => name.endsWith(".swift"));
    const sources = files.map((name) => readFileSync(new URL(name, directory), "utf8"));
    expect(sources.some((source) => source.includes("chat-live"))).toBe(true);
    expect(sources.flatMap(readOnceWhileMoving)).toEqual([]);
  });
});

function keyboardAwayRightAfterSending(source) {
  return [...source.matchAll(/^ +send\([^\n]*\)\n(?: +let [^\n]+\n)* +dismissKeyboard\(\)$/gm)].map(
    ([lines]) => lines.trim(),
  );
}

describe("[I-261231-ud20] 刚发出一句时聊天正在变，先收好键盘再发", () => {
  it("发完马上收键盘会被查出来，中间隔着几行 let 也一样", () => {
    const card = "        let card = app.buttons.firstMatch\n";
    for (const between of ["", card, card + card])
      expect(
        keyboardAwayRightAfterSending(`        send(text)\n${between}        dismissKeyboard()\n`),
      ).toHaveLength(1);
  });

  it("先收再发、或等回答写完再收，都放行", () => {
    const waits = '        XCTAssertTrue(app.waitFor(60) { answerFinished(to: text) }, "x")\n';
    for (const source of [
      "        sendWithKeyboardAway(text)\n",
      `        send(text)\n${waits}        dismissKeyboard()\n`,
    ])
      expect(keyboardAwayRightAfterSending(source)).toEqual([]);
  });

  it("仓库里的界面测试都没有这样写", () => {
    const files = readdirSync(directory).filter((name) => name.endsWith(".swift"));
    const sources = files.map((name) => readFileSync(new URL(name, directory), "utf8"));
    expect(sources.some((source) => source.includes("sendWithKeyboardAway("))).toBe(true);
    expect(sources.flatMap(keyboardAwayRightAfterSending)).toEqual([]);
  });
});
