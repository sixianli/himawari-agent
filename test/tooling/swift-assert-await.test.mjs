import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

function swiftFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return swiftFiles(full);
    return name.endsWith(".swift") ? [full] : [];
  });
}

function assertStatement(lines, index, start) {
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let statement = "";
  for (let line = index; line < lines.length; line += 1) {
    const part = line === index ? lines[line].slice(start) : lines[line];
    for (const character of part) {
      statement += character;
      if (escaped) {
        escaped = false;
      } else if (quoted && character === "\\") {
        escaped = true;
      } else if (character === '"') {
        quoted = !quoted;
      } else if (!quoted && character === "(") {
        depth += 1;
      } else if (!quoted && character === ")") {
        depth -= 1;
        if (depth === 0) return statement.replace(/"(?:[^"\\]|\\.)*"/gu, '""');
      }
    }
    statement += "\n";
  }
  return statement;
}

function awaitsInsideAsserts(text) {
  const lines = text.split("\n");
  return lines.flatMap((line, index) => {
    const start = line.search(/\bXCTAssert\w*\s*\(/u);
    if (start < 0) return [];
    return /\bawait\b/u.test(assertStatement(lines, index, start)) ? [index + 1] : [];
  });
}

describe("XCTAssert 的参数里不能 await（Swift 把参数包成不支持并发的闭包，Mac 上编不过）", () => {
  it("认得出单行和跨行的写法，await 写在断言前面的不算", () => {
    expect(
      awaitsInsideAsserts('XCTAssertEqual(submitted(await server.sent, "a").count, 1)'),
    ).toEqual([1]);
    expect(awaitsInsideAsserts("XCTAssertTrue(\n  await model.ready\n)")).toEqual([1]);
    expect(
      awaitsInsideAsserts("let sent = await server.sent\nXCTAssertEqual(sent.count, 1)"),
    ).toEqual([]);
    expect(
      awaitsInsideAsserts('XCTAssertTrue(input.contains("confirm=("))\nlet next = await load()'),
    ).toEqual([]);
  });

  it("苹果客户端的测试里没有这种写法", () => {
    const offenders = ["clients/apple/Tests", "clients/apple/App/UITests"]
      .flatMap((dir) => swiftFiles(path.join(repositoryRoot, dir)))
      .flatMap((file) =>
        awaitsInsideAsserts(readFileSync(file, "utf8")).map(
          (line) => `${path.relative(repositoryRoot, file)}:${line}`,
        ),
      );
    expect(offenders).toEqual([]);
  });
});
