import * as catalog from "@himawari-agent/prompt-catalog";
import {
  PROJECT_CHECK_INSTRUCTIONS,
  PROJECT_PI_INSTRUCTIONS,
  type PromptEntry,
  promptCatalogEntries,
  TOOL_RESULT_SUBTHREAD_REJECTED,
  TRUSTED_PROMPT_TEXTS,
  trustedPromptTexts,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";

const isEntry = (value: unknown): value is PromptEntry =>
  typeof value === "object" && value !== null && "id" in value && "segments" in value;

const written = (Object.values(catalog) as unknown[])
  .filter(isEntry)
  .filter(({ id }) => id.startsWith("projects.") || id.startsWith("acceptance."));

describe("做项目和验收的提示词", () => {
  it("[ADR-0366] 每一条都登记在提示词目录里，发出去以前也认得是自己写的字", () => {
    expect(written.map(({ id }) => id)).toEqual(
      expect.arrayContaining(["projects.pi-instructions", "acceptance.brief"]),
    );
    const listed = new Set(promptCatalogEntries().map(({ id }) => id));
    expect(written.map(({ id }) => id).filter((id) => !listed.has(id))).toEqual([]);
    const trusted = new Set(TRUSTED_PROMPT_TEXTS);
    expect(trustedPromptTexts(written).filter((text) => !trusted.has(text))).toEqual([]);
  });

  it("[ADR-0366] 做的人知道启动方式写在哪、要写哪几项，验的人照同一个文件启动", () => {
    for (const word of [
      ".claude/launch.json",
      "version",
      "configurations",
      "name",
      "runtimeExecutable",
      "runtimeArgs",
      "port",
      "cwd",
    ])
      expect(PROJECT_PI_INSTRUCTIONS.text).toContain(word);
    expect(PROJECT_CHECK_INSTRUCTIONS.text).toContain(".claude/launch.json");
  });

  it("[ADR-0366] 用子线程工具去碰一个项目，退回的话告诉模型该换哪个工具", () => {
    expect(TOOL_RESULT_SUBTHREAD_REJECTED.text).toMatch(/PROJECT_LINE [^；]*project_manage/u);
  });
});
