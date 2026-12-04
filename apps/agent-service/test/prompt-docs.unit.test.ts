import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PROMPT_DOCS_DIRECTORY,
  promptCatalogEntries,
  renderPromptCallSites,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { mainSystemInstruction, runCapabilityNotice } from "../src/production-run-policy.js";
import { loadSkillCatalog } from "../src/production-skills.js";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const directory = path.join(repositoryRoot, PROMPT_DOCS_DIRECTORY);

export const MAIN_SYSTEM_PROMPT_FILE = "main-thread-system-prompt.txt";

function mainSystemPrompt(): string {
  return [
    "主对话的系统提示，按 production-run-policy.ts 里的顺序拼好：身份、文件安全、回答语言、能力边界。",
    "这个文件由 npm run docs:prompts 生成，不要手改。工具定义和每轮变化的运行环境说明不在这里。",
    "",
    "== 没有工作目录的版本 ==",
    mainSystemInstruction(runCapabilityNotice({ coding: false, skills: loadSkillCatalog() })),
    "",
    "== 有工作目录和命令的版本 ==",
    mainSystemInstruction(runCapabilityNotice({ coding: true, skills: loadSkillCatalog() })),
    "",
  ].join("\n");
}

export function expectedPromptDocs(): ReadonlyMap<string, string> {
  return new Map([
    [MAIN_SYSTEM_PROMPT_FILE, mainSystemPrompt()],
    ...renderPromptCallSites(promptCatalogEntries()),
  ]);
}

export function promptDocsProblems(
  expected: ReadonlyMap<string, string>,
  actual: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  for (const [file, content] of expected) {
    if (!actual.has(file)) problems.push(`PROMPT_DOCS_MISSING ${PROMPT_DOCS_DIRECTORY}/${file}`);
    else if (actual.get(file) !== content)
      problems.push(`PROMPT_DOCS_STALE ${PROMPT_DOCS_DIRECTORY}/${file}`);
  }
  for (const file of actual.keys())
    if (!expected.has(file)) problems.push(`PROMPT_DOCS_ORPHAN ${PROMPT_DOCS_DIRECTORY}/${file}`);
  return problems;
}

function readActual(): Map<string, string> {
  if (!existsSync(directory)) return new Map();
  return new Map(
    readdirSync(directory)
      .filter((file) => file.endsWith(".txt"))
      .map((file) => [file, readFileSync(path.join(directory, file), "utf8")]),
  );
}

describe("[PROMPT-DOCS] docs/prompts holds the finished text of every call site", () => {
  it("matches what the catalog and the run policy render now", () => {
    const expected = expectedPromptDocs();
    if (process.env["PROMPT_DOCS_WRITE"] === "1") {
      mkdirSync(directory, { recursive: true });
      for (const file of readActual().keys())
        if (!expected.has(file)) rmSync(path.join(directory, file));
      for (const [file, content] of expected) writeFileSync(path.join(directory, file), content);
    }
    expect(promptDocsProblems(expected, readActual())).toEqual([]);
  });

  it("covers every call site named by a catalog entry", () => {
    const sites = new Set(promptCatalogEntries().flatMap((entry) => entry.usedBy));
    expect(expectedPromptDocs().size).toBe(sites.size + 1);
  });

  it("REVERSE: reports a changed, a missing and a stray file", () => {
    const expected = new Map([
      ["a.txt", "新"],
      ["b.txt", "同"],
    ]);
    expect(
      promptDocsProblems(
        expected,
        new Map([
          ["a.txt", "旧"],
          ["c.txt", "多"],
        ]),
      ),
    ).toEqual([
      `PROMPT_DOCS_STALE ${PROMPT_DOCS_DIRECTORY}/a.txt`,
      `PROMPT_DOCS_MISSING ${PROMPT_DOCS_DIRECTORY}/b.txt`,
      `PROMPT_DOCS_ORPHAN ${PROMPT_DOCS_DIRECTORY}/c.txt`,
    ]);
    expect(promptDocsProblems(expected, expected)).toEqual([]);
  });
});
