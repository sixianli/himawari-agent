import type { ToolUsageStats } from "@himawari-agent/application/runtime-port";
import { TOOL_MANAGE_PROJECT } from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { residentToolNames, toolPurpose } from "../src/tool-residency.js";

const SONNET = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 6 };
const DEEPSEEK = { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0.15 };

const stats = (toolRuns: Record<string, number>, overrides: Partial<ToolUsageStats> = {}) =>
  ({
    runs: 100,
    modelCalls: 220,
    inputTokens: 220 * 100_000,
    compactions: 4,
    compactionInputTokens: 4 * 150_000,
    compactionOutputTokens: 4 * 3_000,
    toolRuns,
    ...overrides,
  }) satisfies ToolUsageStats;

const tools = [
  { name: "web_search", tokens: 700 },
  { name: "calendar_read", tokens: 900 },
  { name: "rarely_used", tokens: 1_200 },
  { name: "never_used", tokens: 1_500 },
];

describe("residentToolNames", () => {
  it("keeps the tools used in most turns and loads the rarely used ones on demand where tools can be appended", () => {
    const resident = residentToolNames({
      tools,
      stats: stats({ web_search: 40, calendar_read: 30, rarely_used: 1 }),
      cost: SONNET,
      appendable: true,
      compactionTrigger: 150_000,
    });
    expect([...resident].sort()).toEqual(["calendar_read", "web_search"]);
  });

  it("keeps more tools resident where loading one rewrites the whole context", () => {
    const resident = residentToolNames({
      tools,
      stats: stats({ web_search: 40, calendar_read: 2, rarely_used: 1 }),
      cost: DEEPSEEK,
      appendable: false,
      compactionTrigger: 150_000,
    });
    const appendable = residentToolNames({
      tools,
      stats: stats({ web_search: 40, calendar_read: 2, rarely_used: 1 }),
      cost: DEEPSEEK,
      appendable: true,
      compactionTrigger: 150_000,
    });
    expect([...resident].sort()).toEqual(["calendar_read", "rarely_used", "web_search"]);
    expect([...appendable].sort()).toEqual(["web_search"]);
  });

  it("counts the earlier compaction a resident tool causes, so on a cheap cache a tool nobody uses is still loaded on demand", () => {
    const resident = residentToolNames({
      tools,
      stats: stats({ web_search: 40 }),
      cost: DEEPSEEK,
      appendable: false,
      compactionTrigger: 150_000,
    });
    expect(resident.has("never_used")).toBe(false);
  });

  it("[ADR-0368] never loads a tool on demand that is marked always resident, however little it is used", () => {
    const input = {
      stats: stats({ web_search: 40 }),
      cost: SONNET,
      appendable: true,
      compactionTrigger: 150_000,
    };
    const skill = { name: "skill", tokens: 443 };
    expect(residentToolNames({ ...input, tools: [...tools, skill] }).has("skill")).toBe(false);
    expect(
      residentToolNames({ ...input, tools: [...tools, { ...skill, always: true }] }).has("skill"),
    ).toBe(true);
  });

  it("[I-261223-cpcw] keeps a tool every conversation it is offered to must call, however rarely it shows up in all turns", () => {
    const input = {
      stats: stats({ web_search: 40 }),
      cost: SONNET,
      appendable: true,
      compactionTrigger: 150_000,
    };
    const residentWith = (declared: { readonly usedEveryRun?: true }) =>
      residentToolNames({
        ...input,
        tools: [...tools, { name: "hand_back", tokens: 900, ...declared }],
      });
    expect([...residentWith({ usedEveryRun: true })].sort()).toEqual(["hand_back", "web_search"]);
    expect([...residentWith({})]).toEqual(["web_search"]);
  });

  it("REVERSE: keeps every tool resident when there are no records yet", () => {
    const resident = residentToolNames({
      tools,
      stats: stats({}, { runs: 0, modelCalls: 0, inputTokens: 0, compactions: 0 }),
      cost: SONNET,
      appendable: true,
      compactionTrigger: 150_000,
    });
    expect([...resident].sort()).toEqual(tools.map(({ name }) => name).sort());
  });
});

describe("还没加载的工具，模型先看到的那一句", () => {
  it("[ADR-0366] 写项目的工具在这一句里就说清能改用户 GitHub 上已有的仓库，不用他另外连接", () => {
    const seen = toolPurpose({ description: TOOL_MANAGE_PROJECT.text });

    expect(seen).toMatch(/GitHub 上已有的仓库/u);
    expect(seen).toMatch(/不用他另外连接 GitHub/u);
    expect(seen).not.toContain("action 选一个");
  });
});
