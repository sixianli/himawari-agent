import { describe, expect, it } from "vitest";
import { fileByteDiff, fileDiff, laidOutJson, lineDiff } from "../src/file-diff.ts";

const text = (parts: readonly { readonly text: string }[]) =>
  parts.map((part) => part.text).join("");

function everyLineShowsItsOwnText(before: string, after: string) {
  const diff = lineDiff(before, after, { timeoutMilliseconds: 2000 });
  if (!diff) throw new Error("diff timed out");
  const oldLines = before.split("\n");
  const newLines = after.split("\n");
  for (const hunk of diff.hunks) {
    for (const line of hunk.lines) {
      if (line.newNumber !== null) expect(text(line.parts)).toBe(newLines[line.newNumber - 1]);
      if (line.oldNumber !== null) expect(text(line.parts)).toBe(oldLines[line.oldNumber - 1]);
    }
  }
  return diff;
}

describe("lineDiff", () => {
  it("[iOS] 删掉的一行显示的是旧文件里原来的字，空格也不变；新加的一行显示新文件里的字", () => {
    const pairs: readonly (readonly [string, string])[] = [
      ["line 6\n", "line 6 changed\n"],
      ["  const a = 1;\n", "const  a = 2;\n"],
      ["a  b\tc\n", "a b c d\n"],
      ["花园里 有 三朵 向日葵\n", "花园里有四朵向日葵 和 一棵树\n"],
      ["keep\nold  spacing here\nkeep\n", "keep\nnew spacing  here\nkeep\n"],
    ];
    for (const [before, after] of pairs) everyLineShowsItsOwnText(before, after);
  });

  it("[iOS] 一行里只标出真正改了的字：旧行标删掉的，新行标新加的", () => {
    const diff = everyLineShowsItsOwnText("let speed = 3;\n", "let speed = 5;\n");
    const [removed, added] = diff.hunks[0]?.lines ?? [];
    expect(removed?.parts.filter((part) => part.changed).map((part) => part.text)).toEqual(["3"]);
    expect(added?.parts.filter((part) => part.changed).map((part) => part.text)).toEqual(["5"]);
  });

  it("[iOS] 两行没有一个字相同时整行都不标，免得满屏都是高亮", () => {
    const diff = everyLineShowsItsOwnText("alpha\n", "omega\n");
    for (const line of diff.hunks[0]?.lines ?? [])
      expect(line.parts.every((part) => !part.changed)).toBe(true);
  });
});

describe("[ADR-0385] JSON files in a diff", () => {
  const options = { timeoutMilliseconds: 2000 };

  it("lays JSON out without changing a number, a string or the order", () => {
    const text =
      '{"b":1.50,"a":[true,null,-2e3,{}],"big":12345678901234567890,"s":"x, {\\"y\\": [1]}"}';
    const laid = laidOutJson(text);
    expect(laid).toBe(
      [
        "{",
        '  "b": 1.50,',
        '  "a": [',
        "    true,",
        "    null,",
        "    -2e3,",
        "    {}",
        "  ],",
        '  "big": 12345678901234567890,',
        '  "s": "x, {\\"y\\": [1]}"',
        "}",
        "",
      ].join("\n"),
    );
    expect(laidOutJson("{oops")).toBeNull();
  });

  it("[iOS] 挤成一行的 JSON 先分行再比，只标出真正改了的那一行", () => {
    const diff = fileDiff("rides.json", '{"a":1,"b":2,"c":3}', '{"a":1,"b":5,"c":3}', options);
    expect([diff?.added, diff?.removed, diff?.beforeLineCount, diff?.afterLineCount]).toEqual([
      1, 1, 5, 5,
    ]);
    const removed = diff?.hunks[0]?.lines.find(({ change }) => change === "removed");
    expect(text(removed?.parts ?? [])).toBe('  "b": 2,');
    expect(fileDiff("rides.json", "", '{"a":1}', options)?.added).toBe(3);
    expect(fileDiff("rides.json", '{"a":1.0}', '{"a":1.00}', options)?.added).toBe(1);
  });

  it("[reverse] 已经分好行的 JSON、别的文件、坏掉的 JSON 和只改了排版的 JSON 都照原文比", () => {
    const pairs: readonly (readonly [string, string, string])[] = [
      ["rides.json", '{\n    "a": [1, 2]\n}\n', '{\n    "a": [1, 3]\n}\n'],
      ["rides.txt", '{"a":1}', '{"a":2}'],
      ["rides.json", '{"a":1}', '{"a":'],
      ["rides.json", '{"a":1}', '{\n  "a": 1\n}\n'],
    ];
    for (const [name, before, after] of pairs)
      expect(fileDiff(name, before, after, options)).toEqual(lineDiff(before, after, options));
  });

  it("[iOS] 技能里的 JSON 改动带着分好行的全文，行号和展开看到的对得上；别的文件带原文", async () => {
    const limits = { ...options, maximumBytes: 1000 };
    const bytes = (value: string) => new TextEncoder().encode(value);
    const compare = (name: string, before: string, after: string) =>
      fileByteDiff(name, limits, [before.length, after.length], async () => [
        bytes(after),
        bytes(before),
      ]);
    const laid = await compare("rides.json", '{"a":1}', '{"a":2}');
    expect([laid.kind, laid.afterText, laid.afterLineCount]).toEqual([
      "lines",
      '{\n  "a": 2\n}\n',
      3,
    ]);
    expect((await compare("rides.txt", "1\n", "2\n")).afterText).toBe("2\n");
    const binary = await compare("rides.json", "1", "\0");
    expect([binary.kind, binary.afterText]).toEqual(["side_by_side", null]);
  });
});
