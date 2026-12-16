import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const swift = readFileSync(
  path.join(repositoryRoot, "clients/apple/App/UITests/EndToEndTests.swift"),
  "utf8",
);

const functions = swift
  .split(/\n {4}(?:private )?func /u)
  .slice(1)
  .map((body) => ({ name: /^(\w+)/u.exec(body)?.[1], body }));

describe("端到端用例读服务器上存了几条消息之前要先等它存下来", () => {
  it("Apple 运行里 apple/iphone 作业 152462721688：文件卡片一出现就立刻查，满载的 Mac 上服务器那边还没存，查到 0 条", () => {
    const readers = functions.filter(
      ({ name, body }) =>
        name?.startsWith("test") &&
        body.includes('backend.messages().filter { $0.role != "agent"') &&
        /XCTAssertEqual\(stored\.count/u.test(body),
    );
    expect(readers.map((entry) => entry.name)).toContain(
      "testABigFileIsSentWholeAndTheServerKeepsEveryByte",
    );
    for (const { name, body } of readers) expect(body, name).toContain("waitForStored(");
  });

  it("等的次数跟着秒数走，大文件那条等得比默认长", () => {
    expect(swift).toMatch(/func waitForStored\(_ text: String, seconds: Int = 10\)/u);
    expect(swift).toMatch(/waitForStored\(text, seconds: 60\)/u);
  });
});

const support = readFileSync(
  path.join(repositoryRoot, "clients/apple/App/UITests/EndToEndSupport.swift"),
  "utf8",
);

describe("端到端用例找发送按钮只发一次按标识查询，不逐个按钮取快照", () => {
  it("Apple 运行里 apple/iphone 作业 152527894264：找发送按钮的查询在满载的 Mac 上停了 103 秒，期间测试进程一分钟发出 3 万多条无障碍元素查询，用例没把消息发出去", () => {
    const body = /var sendButton: XCUIElement \{([\s\S]*?)\n {4}\}/u.exec(support)?.[1] ?? "";
    expect(body).toContain('buttons["chat.send"]');
    expect(body).not.toContain("allElementsBoundByIndex");
    expect(body).not.toContain("snapshot()");
  });
});
