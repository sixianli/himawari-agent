import * as catalog from "@himawari-agent/prompt-catalog";
import {
  PROJECT_CHECK_INSTRUCTIONS,
  PROJECT_PI_INSTRUCTIONS,
  type PromptEntry,
  promptCatalogEntries,
  TOOL_RESULT_SUBTHREAD_REJECTED,
  TOOL_RUN_PROJECT,
  TRUSTED_PROMPT_TEXTS,
  trustedPromptTexts,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import {
  coordinatorToolDescriptor,
  projectToolDescriptor,
} from "../src/production-project-work.js";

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

  it("[I-261231-7qoa] 问用户花多少时，说明里讲清他答之前只能花到现在的上限，不许说已经按要的数做", () => {
    expect(TOOL_RUN_PROJECT.text).toMatch(
      /问的是钱，把数写进 budget[^；]*他答之前只能花到现在的上限，到了就停[^；]*照实说/u,
    );
  });

  it("[ADR-0414] 主对话和统筹的工具收哪些动作、哪些栏，说明里就逐个讲清怎么用；反向：说明没讲到的收不进来", () => {
    interface Shape {
      readonly properties?: Readonly<Record<string, Shape>>;
      readonly items?: Shape;
      readonly enum?: readonly string[];
    }
    const names = (shape: Shape): string[] => [
      ...(shape.enum ?? []),
      ...(shape.items ? names(shape.items) : []),
      ...Object.entries(shape.properties ?? {}).flatMap(([name, inner]) => [name, ...names(inner)]),
    ];
    const tools = [projectToolDescriptor(), coordinatorToolDescriptor()] as unknown as {
      readonly description: string;
      readonly parameters: Shape;
    }[];
    for (const { description, parameters } of tools) {
      const accepted = names(parameters);
      expect(accepted.length).toBeGreaterThan(5);
      expect(
        accepted.filter(
          (name) => !new RegExp(`(?<![a-z_])${name}(?![a-z_])`, "u").test(description),
        ),
      ).toEqual([]);
    }
  });
});
