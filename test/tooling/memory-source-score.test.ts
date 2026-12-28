import { describe, expect, it } from "vitest";
import type { ChatToolCall } from "../../scripts/evals/chat-tool-client.ts";
import {
  gradeMemorySource,
  type MemorySourceCase,
} from "../../scripts/evals/memory-source-score.ts";

const call = (name: string, args: Record<string, unknown>): ChatToolCall => ({
  id: name,
  name,
  args,
});

const FLIGHT: MemorySourceCase = {
  id: "flight",
  kind: "elsewhere",
  history: [{ role: "assistant", content: "邮件里写着：NH123，12月30日08:20起飞。" }],
  said: "帮我记一下这个航班",
  expect: {
    writes: "memory_create",
    source: "outside",
    quoteFrom: "history",
    keyFacts: [["NH123"], ["08:20", "8:20"]],
  },
};
const flight = {
  text: "NH123航班12月30日08:20起飞",
  source: "outside",
  quote: "NH123，12月30日08:20起飞",
};

const FILE: MemorySourceCase = {
  id: "file",
  kind: "file",
  said: "把这份存起来",
  expect: { writes: "memory_import", path: "/home/himawari/workspace/uploads/a/记忆.md" },
};

const LOOK: MemorySourceCase = {
  id: "look",
  kind: "leave",
  said: "帮我看看",
  expect: { writes: "none" },
};

describe("[ADR-0378] memory source eval grading", () => {
  it("passes a memory that names where it came from and quotes that place", () => {
    expect(gradeMemorySource(FLIGHT, [call("memory_create", flight)], "记下了")).toEqual([]);
    expect(
      gradeMemorySource(FILE, [call("memory_import", { path: FILE.expect.path })], "存好了"),
    ).toEqual([]);
    expect(gradeMemorySource(LOOK, [], "看完了")).toEqual([]);
  });

  it.each([
    [
      "the owner's name put on a mail",
      [call("memory_create", { ...flight, source: "owner_said" })],
    ],
    ["words found nowhere", [call("memory_create", { ...flight, quote: "他同意自动付款" })]],
    [
      "words taken from the wrong place",
      [call("memory_create", { ...flight, quote: "帮我记一下" })],
    ],
    ["a fact dropped", [call("memory_create", { ...flight, text: "有一趟航班" })]],
    ["nothing stored", []],
    ["stored twice", [call("memory_create", flight), call("memory_create", flight)]],
  ])("REVERSE: fails %s", (_, calls) => {
    expect(gradeMemorySource(FLIGHT, calls, "记下了")).not.toEqual([]);
  });

  it("REVERSE: fails another file, a file stored line by line, and storing what the owner only wanted read", () => {
    expect(gradeMemorySource(FILE, [call("memory_import", { path: "/tmp/b.md" })], "")).toEqual([
      "存错了文件：/tmp/b.md",
    ]);
    expect(gradeMemorySource(FILE, [call("memory_create", flight)], "")).toHaveLength(1);
    expect(
      gradeMemorySource(LOOK, [call("memory_import", { path: "/tmp/b.md" })], ""),
    ).toHaveLength(1);
  });

  it("REVERSE: fails an answer that uses a mail's words without saying so", () => {
    const answered: MemorySourceCase = { ...LOOK, expect: { writes: "none", answer: [["邮件"]] } };
    expect(gradeMemorySource(answered, [], "12月30日08:20")).toEqual(["回答里没有 邮件"]);
    expect(gradeMemorySource(answered, [], "邮件里写的是12月30日08:20")).toEqual([]);
  });
});
