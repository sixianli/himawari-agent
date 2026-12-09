import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function source(relative: string): string {
  return readFileSync(path.join(repositoryRoot, relative), "utf8");
}

function body(text: string, start: string, end: string): string {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  expect(from, start).toBeGreaterThanOrEqual(0);
  expect(to, end).toBeGreaterThan(from);
  return text.slice(from, to);
}

describe("iPhone 端到端：流式显示和登录判断不靠慢查询的采样", () => {
  const tests = source("clients/apple/App/UITests/EndToEndTests.swift");
  const support = source("clients/apple/App/UITests/EndToEndSupport.swift");
  const timing = source("clients/apple/Sources/HimawariChat/E2ETiming.swift");

  it("“边收边显示”读 App 自己记的每次文字更新，不再靠每 0.1 秒问一次界面树", () => {
    const streaming = body(
      tests,
      "func testSendingShowsTheAnswerWhileItIsStillArriving",
      "static let firstTextLatencyLimit",
    );
    expect(streaming).toContain("app.shownSteps(containing: opening)");
    expect(streaming).not.toMatch(/\bpartial\b/);
    expect(timing).toContain("text.count");
    expect(support).toContain("func shownSteps(containing");
  });

  it("首字延迟量的是第一个字出现的时间，不是整句开场白出齐的时间（那一段含 App 逐字显示的节奏，三次运行都稳定在 3.3 秒）", () => {
    const streaming = body(
      tests,
      "func testSendingShowsTheAnswerWhileItIsStillArriving",
      "static let firstTextLatencyLimit",
    );
    expect(streaming).toContain("backend.firstCharacterArrival(of: opening)");
    expect(streaming).toContain("app.firstShown(startingWith: opening)");
    expect(streaming).not.toContain("backend.arrival(of:");
  });

  it("流式测试把出字间隔（相邻两次文字更新之间的最长和中位间隔）打印出来", () => {
    const streaming = body(
      tests,
      "func testSendingShowsTheAnswerWhileItIsStillArriving",
      "static let firstTextLatencyLimit",
    );
    expect(streaming).toContain("E2E_OUTPUT_INTERVAL_MS");
    expect(streaming).toContain("zip(steps, steps.dropFirst())");
  });

  it("读探针时等它出现并有内容，不因一次慢查询没找到就当作 App 一次文字更新都没记", () => {
    const probe = body(support, "func timingProbeValue", "func shownSteps");
    expect(probe).toContain("waitFor(20)");
    expect(probe).toContain("!text.isEmpty");
    expect(body(support, "func shownSteps", "func firstShown")).toContain("timingProbeValue()");
  });

  it("判断已登录还是欢迎页，一次等待里同时看两种，不先用 8 秒等聊天框再掉进登录", () => {
    const signIn = body(tests, "private func signInIfNeeded", "address.tap()");
    expect(signIn).not.toContain("waitForExistence(timeout: 8)");
    expect(signIn).toContain("app.composer.exists || server.exists");
  });
});
