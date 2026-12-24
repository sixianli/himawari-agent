import type { ToolUsageStats } from "@himawari-agent/application/runtime-port";

export interface ToolPrices {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

export interface ToolResidencyInput {
  readonly tools: readonly {
    readonly name: string;
    readonly tokens: number;
    readonly always?: boolean;
    readonly usedEveryRun?: true;
  }[];
  readonly stats: ToolUsageStats;
  readonly cost: ToolPrices;
  readonly appendable: boolean;
  readonly compactionTrigger: number;
}

const PER_TOKEN = 1 / 1_000_000;

export function residentToolNames(input: ToolResidencyInput): Set<string> {
  const { stats, cost } = input;
  if (stats.runs <= 0 || stats.modelCalls <= 0) return new Set(input.tools.map(({ name }) => name));
  const callsPerRun = stats.modelCalls / stats.runs;
  const contextPerCall = stats.inputTokens / stats.modelCalls;
  const compactionsPerRun = stats.compactions / stats.runs;
  const compactionCost =
    stats.compactions > 0
      ? ((stats.compactionInputTokens * cost.input + stats.compactionOutputTokens * cost.output) *
          PER_TOKEN) /
        stats.compactions
      : 0;
  const extraCall = contextPerCall * cost.cacheRead * PER_TOKEN;
  return new Set(
    input.tools
      .filter(({ name, tokens, always, usedEveryRun }) => {
        if (always) return true;
        const resident =
          tokens * callsPerRun * cost.cacheRead * PER_TOKEN +
          (input.compactionTrigger > 0
            ? (tokens / input.compactionTrigger) * compactionsPerRun * compactionCost
            : 0);
        const load = input.appendable
          ? tokens * cost.cacheWrite * PER_TOKEN + extraCall
          : contextPerCall * cost.input * PER_TOKEN + extraCall;
        const share = usedEveryRun ? 1 : Math.min(1, (stats.toolRuns[name] ?? 0) / stats.runs);
        return resident <= share * load;
      })
      .map(({ name }) => name),
  );
}

export const TOOL_SEARCH_TOOL_NAME = "tool_search";

export function toolPurpose(tool: {
  readonly description: string;
  readonly promptSnippet?: string | undefined;
}): string {
  const line = (tool.promptSnippet ?? tool.description).trim().split(/\r?\n/u)[0] ?? "";
  const end = line.indexOf("。");
  return end >= 0 ? line.slice(0, end + 1) : line;
}
