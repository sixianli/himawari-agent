import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  EGRESS_PLACEHOLDER_LEGEND,
  EGRESS_PLACEHOLDER_LEGEND_WITH_RESTORE,
  embeddingDocumentText,
  embeddingQueryText,
  JINA_V5_SMALL_INT8_PROFILE,
  QWEN3_EMBEDDING_8B_PROFILE,
} from "@himawari-agent/application";
import { consolidationPrompt, episodeSummaryPrompt } from "@himawari-agent/memory-engine";
import * as catalog from "@himawari-agent/prompt-catalog";
import {
  MEMORY_EMBEDDING_QUERY_INSTRUCTION,
  TRUSTED_PROMPT_TEXTS,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { managedTaskDescriptors } from "../src/production-managed-tasks.js";
import { memoryCapturePrompt } from "../src/production-memory-capture.js";
import { cascadePrompt } from "../src/production-memory-cascade.js";
import { conversationReviewPrompt } from "../src/production-memory-conversation-review.js";
import { dreamPrompt } from "../src/production-memory-dream.js";
import { memoryRecallDescriptor } from "../src/production-memory-recall.js";
import { reminderToolDescriptors } from "../src/production-reminder-writer.js";
import {
  ANSWER_LANGUAGE_RULE,
  FILE_SAFETY_RULE,
  HIMAWARI_IDENTITY,
  runCapabilityNotice,
  runtimeEnvironmentNotice,
} from "../src/production-run-policy.js";
import { loadSkillCatalog } from "../src/production-skills.js";

const GOLDEN_DIRECTORY = fileURLToPath(new URL("./__prompt_golden__/", import.meta.url));

const GOLDEN_NAMES = [
  "chat.answer-language",
  "chat.capabilities.coding",
  "chat.capabilities.plain",
  "chat.egress-legend",
  "chat.egress-legend-with-restore",
  "chat.file-safety",
  "chat.identity",
  "chat.runtime-environment.coding-full",
  "chat.runtime-environment.coding-without-workspace",
  "chat.runtime-environment.plain",
  "chat.runtime-environment.search",
  "memory.capture",
  "memory.cascade",
  "memory.consolidation",
  "memory.conversation-review",
  "memory.dream",
  "memory.embedding-query-instruction",
  "memory.episode-summary",
  "tools.definitions",
];

const golden = (name: string) => {
  const path = `${GOLDEN_DIRECTORY}${name}.txt`;
  if (!existsSync(path)) throw new Error(`PROMPT_GOLDEN_MISSING ${name}`);
  return path;
};

const memory = (validFrom: string) =>
  ({
    attributes: { validFrom },
    recordedAt: validFrom,
    updatedAt: validFrom,
  }) as unknown as Parameters<typeof consolidationPrompt>[1][number]["memory"];

const SANDBOX = {
  available: ["bash", "node", "rg", "python3"],
  unavailable: ["git", "curl"],
};

describe("[PROMPT-GOLDEN] rendered prompts stay byte-identical while text moves into the catalog", () => {
  it("keeps exactly the golden files rendered from the code before the move", () => {
    expect(
      readdirSync(GOLDEN_DIRECTORY)
        .map((file) => file.replace(/\.txt$/u, ""))
        .sort(),
    ).toEqual([...GOLDEN_NAMES].sort());
  });

  it("REVERSE: fails on a missing golden file instead of writing a new one", () => {
    expect(() => golden("chat.identity-removed")).toThrow(
      "PROMPT_GOLDEN_MISSING chat.identity-removed",
    );
  });

  it("keeps the conversation system prompt pieces", async () => {
    await expect(HIMAWARI_IDENTITY).toMatchFileSnapshot(golden("chat.identity"));
    await expect(FILE_SAFETY_RULE).toMatchFileSnapshot(golden("chat.file-safety"));
    await expect(ANSWER_LANGUAGE_RULE).toMatchFileSnapshot(golden("chat.answer-language"));
    await expect(EGRESS_PLACEHOLDER_LEGEND).toMatchFileSnapshot(golden("chat.egress-legend"));
    await expect(EGRESS_PLACEHOLDER_LEGEND_WITH_RESTORE).toMatchFileSnapshot(
      golden("chat.egress-legend-with-restore"),
    );
  });

  it("keeps every capability notice variant", async () => {
    await expect(
      runCapabilityNotice({ coding: false, skills: loadSkillCatalog() }),
    ).toMatchFileSnapshot(golden("chat.capabilities.plain"));
    await expect(
      runCapabilityNotice({ coding: true, skills: loadSkillCatalog() }),
    ).toMatchFileSnapshot(golden("chat.capabilities.coding"));
  });

  it("keeps every runtime environment variant", async () => {
    await expect(
      runtimeEnvironmentNotice({ coding: false, workspaceRoot: null }),
    ).toMatchFileSnapshot(golden("chat.runtime-environment.plain"));
    await expect(
      runtimeEnvironmentNotice({
        coding: false,
        workspaceRoot: null,
        publicSearch: { providers: ["exa-public", "deepseek"] },
        publicFetch: { providers: ["exa-public"], maximumBytes: 512 * 1024 },
      }),
    ).toMatchFileSnapshot(golden("chat.runtime-environment.search"));
    await expect(
      runtimeEnvironmentNotice({
        coding: true,
        workspaceRoot: null,
        sandboxCommands: SANDBOX,
      }),
    ).toMatchFileSnapshot(golden("chat.runtime-environment.coding-without-workspace"));
    await expect(
      runtimeEnvironmentNotice({
        coding: true,
        workspaceRoot: "/home/andy/projects/demo",
        sandboxCommands: SANDBOX,
      }),
    ).toMatchFileSnapshot(golden("chat.runtime-environment.coding-full"));
  });

  it("keeps the tool definitions the model sees", async () => {
    const tools = [
      ...reminderToolDescriptors(),
      memoryRecallDescriptor(),
      ...managedTaskDescriptors(),
    ];
    await expect(JSON.stringify(tools, null, 2)).toMatchFileSnapshot(golden("tools.definitions"));
  });

  it("keeps the background prompts with their data in place", async () => {
    await expect(
      memoryCapturePrompt(
        "我下周三要去大阪出差，记得提醒我前一天订酒店。",
        [
          {
            id: "memory-1" as Parameters<typeof memoryCapturePrompt>[1][number]["id"],
            text: "主人住在东京都北区。",
            stance: null,
          },
        ],
        "好的，我会尽量记住。",
        "2026-11-04T00:40:00.000Z",
        "Asia/Tokyo",
        { subCategories: { work: ["出差"] }, people: [] },
      ),
    ).toMatchFileSnapshot(golden("memory.capture"));
    await expect(
      consolidationPrompt(
        [
          {
            label: "A",
            fresh: { label: "A1", memory: memory("2026-11-03"), text: "主人喜欢喝乌龙茶。" },
            neighbours: [
              {
                label: "A2",
                memory: memory("2026-10-01"),
                text: "主人爱喝乌龙茶。",
                quote: "我最近只喝乌龙茶",
              },
            ],
          },
        ],
        [{ label: "N1", memory: memory("2026-11-04"), text: "主人周末常去爬山。" }],
      ),
    ).toMatchFileSnapshot(golden("memory.consolidation"));
    await expect(
      conversationReviewPrompt({
        messages: [
          {
            id: "message-1",
            role: "owner",
            messageSentAt: "2026-11-10T01:01:00.000Z",
            text: "下周三我要去大阪出差。",
          },
          {
            id: "message-2",
            role: "agent",
            messageSentAt: "2026-11-10T01:02:00.000Z",
            text: "好的，记得带充电器。",
          },
          {
            id: "message-3",
            role: "owner",
            messageSentAt: "2026-11-10T01:03:00.000Z",
            text: "大阪取消了，改成去京都。",
          },
        ],
        existing: [
          {
            id: "memory-1" as Parameters<
              typeof conversationReviewPrompt
            >[0]["existing"][number]["id"],
            recordedOn: "2026-11-03",
            text: "主人下周三去大阪出差",
            stance: null,
            tentative: false,
          },
        ],
        subCategories: { work: ["出差"] },
        people: [],
        timeZone: "Asia/Tokyo",
        day: "2026-11-11",
      }),
    ).toMatchFileSnapshot(golden("memory.conversation-review"));
    await expect(
      dreamPrompt({
        memories: [
          { number: 1, text: "主人住在大阪", category: "identity", recordedOn: "2026-11-03" },
          { number: 2, text: "主人喜欢喝咖啡", category: "preference", recordedOn: "2026-11-03" },
          { number: 3, text: "主人平时爱喝咖啡", category: "preference", recordedOn: "2026-11-05" },
        ],
        messages: [
          {
            id: "message-1",
            role: "owner",
            sentAt: "2026-11-10T01:01:00.000Z",
            text: "我下个月搬到东京了，还养了一只叫Mika的猫。",
          },
          {
            id: "message-2",
            role: "agent",
            sentAt: "2026-11-10T01:02:00.000Z",
            text: "恭喜！Mika 一定很可爱。",
          },
        ],
        now: "2026-11-11T00:00:00.000Z",
        timeZone: "Asia/Tokyo",
      }),
    ).toMatchFileSnapshot(golden("memory.dream"));
    await expect(
      cascadePrompt({
        changed: { number: 1, before: "主人住在大阪", after: "主人2026年12月搬到东京" },
        derived: [
          { number: 4, text: "适合主人的周末跑步路线在大阪城公园一带", from: 1 },
          { number: 6, text: "主人的周末安排要避开大阪城公园附近的跑步时间", from: 4 },
        ],
        related: [{ number: 5, text: "主人的女儿在大阪上小学" }],
        now: "2026-12-04T03:00:00.000Z",
        timeZone: "Asia/Tokyo",
      }),
    ).toMatchFileSnapshot(golden("memory.cascade"));
    await expect(
      episodeSummaryPrompt({
        ownerId: "owner-1",
        agentId: "agent-1",
        threadId: "thread-1",
        day: "2026-11-04",
        firstSequence: 1,
        lastSequence: 2,
        startedAt: "2026-11-04T00:40:00.000Z",
        endedAt: "2026-11-04T00:41:00.000Z",
        lines: [
          { role: "owner", text: "明天要带伞吗？", committedAt: "2026-11-04T00:40:00.000Z" },
          {
            role: "agent",
            text: "明天下午有雨，建议带伞。",
            committedAt: "2026-11-04T00:41:00.000Z",
          },
        ],
      } as unknown as Parameters<typeof episodeSummaryPrompt>[0]),
    ).toMatchFileSnapshot(golden("memory.episode-summary"));
    await expect(MEMORY_EMBEDDING_QUERY_INSTRUCTION.text).toMatchFileSnapshot(
      golden("memory.embedding-query-instruction"),
    );
  });

  it("[P3-1] each embedding profile turns a query and a document into exactly the bytes its stored vectors were made from", () => {
    expect(embeddingQueryText(QWEN3_EMBEDDING_8B_PROFILE, "晚饭")).toBe(
      "Instruct: Given a question from the owner of a personal assistant, retrieve the remembered facts about the owner that help answer it\nQuery:晚饭",
    );
    expect(embeddingDocumentText(QWEN3_EMBEDDING_8B_PROFILE, "主人爱吃面")).toBe("主人爱吃面");
    expect(embeddingQueryText(JINA_V5_SMALL_INT8_PROFILE, "晚饭")).toBe("Query: 晚饭");
    expect(embeddingDocumentText(JINA_V5_SMALL_INT8_PROFILE, "主人爱吃面")).toBe(
      "Document: 主人爱吃面",
    );
  });

  it("[P3-1] embedding prefixes add nothing to the fixed texts that egress redaction skips, so no earlier conversation is masked differently", () => {
    const embeddingTexts = Object.values(catalog).flatMap((entry) =>
      typeof entry === "object" &&
      entry !== null &&
      "layer" in entry &&
      entry.layer === "embedding" &&
      "segments" in entry &&
      Array.isArray(entry.segments)
        ? entry.segments.flatMap((segment: { kind: string; text?: string }) =>
            segment.kind === "text" && segment.text ? [segment.text] : [],
          )
        : [],
    );
    expect(embeddingTexts.length).toBeGreaterThan(4);
    expect([
      ...new Set(embeddingTexts.filter((text) => TRUSTED_PROMPT_TEXTS.includes(text))),
    ]).toEqual([MEMORY_EMBEDDING_QUERY_INSTRUCTION.text]);
  });
});
