import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const files = ["EndToEndTests.swift", "EndToEndSupport.swift"].map((name) =>
  path.join(repositoryRoot, "clients/apple/App/UITests", name),
);

function rawFrameReads(source) {
  return source
    .split("\n")
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) =>
      /\.frame\b/u.test(line.replaceAll(/snapshot\(\)\.frame\b|self\.frame\b/gu, "")),
    );
}

function scrollLoopsAskingHittable(source) {
  const lines = source.split("\n");
  const found = [];
  for (let start = 0; start < lines.length; start += 1) {
    if (!lines[start].includes("waitFor(") || !lines[start].includes("{")) continue;
    let depth = 0;
    const body = [];
    for (let at = start; at < lines.length; at += 1) {
      body.push(lines[at]);
      depth += (lines[at].match(/\{/gu) ?? []).length - (lines[at].match(/\}/gu) ?? []).length;
      if (depth <= 0) break;
    }
    const text = body.join("\n");
    if (/swipe/u.test(text) && /isHittable/u.test(text)) found.push(start + 1);
  }
  return found;
}

function blockLines(lines, start) {
  const inside = new Set();
  let depth = 0;
  for (let at = start; at < lines.length; at += 1) {
    inside.add(at);
    depth += (lines[at].match(/\{/gu) ?? []).length - (lines[at].match(/\}/gu) ?? []).length;
    if (depth <= 0 && at > start) break;
  }
  return inside;
}

function sheetDismissOutsideSheetBranch(source) {
  const lines = source.split("\n");
  const test = lines.findIndex((line) =>
    line.includes("func testEveryRowOnTheHimawariPageOpensAndSwipesBack"),
  );
  if (test < 0) return [];
  const body = blockLines(lines, test);
  const sheetBranch = new Set();
  for (const at of body) {
    if (/if title\.exists \{/u.test(lines[at]))
      for (const inner of blockLines(lines, at)) sheetBranch.add(inner);
  }
  return [...body]
    .filter((at) => /dy: 0\.95/u.test(lines[at]) && !sheetBranch.has(at))
    .map((at) => at + 1);
}

describe("端到端测试在列表滚动时只读一次快照，不在元素可能消失时再读它的位置", () => {
  it("找出直接读 .frame 和滚动循环里问 isHittable 的写法", () => {
    expect(rawFrameReads("let f = bubble.frame")).toHaveLength(1);
    expect(rawFrameReads("let f = try? bubble.snapshot().frame")).toHaveLength(0);
    expect(rawFrameReads("self.frame.contains(f)")).toHaveLength(0);
    const loop = [
      "let ok = app.waitFor(30) {",
      "    if start.exists && start.isHittable { return true }",
      "    app.swipeDown(velocity: .fast)",
      "    return false",
      "}",
    ].join("\n");
    expect(scrollLoopsAskingHittable(loop)).toEqual([1]);
    expect(
      scrollLoopsAskingHittable(
        loop.replace("start.exists && start.isHittable", "app.shows(start)"),
      ),
    ).toEqual([]);
  });
  it("EndToEnd 的两个文件里没有这两种写法", () => {
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(rawFrameReads(source), file).toEqual([]);
      expect(scrollLoopsAskingHittable(source), file).toEqual([]);
    }
  });
});

describe("从 Himawari 页右滑返回的测试，只在弹出层盖住页面时才向下拖", () => {
  const test = (branch) =>
    [
      "    func testEveryRowOnTheHimawariPageOpensAndSwipesBack() async throws {",
      "        for row in rows {",
      branch,
      "                app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12))",
      "                    .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)))",
      "            }",
      "        }",
      "    }",
    ].join("\n");
  it("找出推入的页面右滑没回来就向下拖、把整个 Himawari 页关掉的写法", () => {
    expect(
      sheetDismissOutsideSheetBranch(
        test("            if !app.waitFor(3, { title.exists && title.isHittable }) {"),
      ),
    ).toEqual([5]);
    expect(sheetDismissOutsideSheetBranch(test("            if title.exists {"))).toEqual([]);
  });
  it("EndToEndTests.swift 里没有这种写法", () => {
    expect(sheetDismissOutsideSheetBranch(readFileSync(files[0], "utf8"))).toEqual([]);
  });
});
