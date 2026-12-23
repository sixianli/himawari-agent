import { readFileSync } from "node:fs";
import type { ToolUsageStats } from "@himawari-agent/application/runtime-port";
import type Database from "better-sqlite3";

export const TOOL_LOADINGS = ["production", "all-resident"] as const;
export type ToolLoading = (typeof TOOL_LOADINGS)[number];

const SEARCH_TOOL = "tool_search";
const PLACEHOLDER_TOOL = "__pi_deferred_placeholder__";
const PRODUCTION_USAGE = new URL("./tool-loading/production-usage.json", import.meta.url);

export const NO_TOOL_USAGE: ToolUsageStats = Object.freeze({
  runs: 0,
  modelCalls: 0,
  inputTokens: 0,
  compactions: 0,
  compactionInputTokens: 0,
  compactionOutputTokens: 0,
  toolRuns: Object.freeze({}),
});

export function toolLoadingFrom(value: string | undefined): ToolLoading {
  const wanted = value?.trim() || "production";
  const found = TOOL_LOADINGS.find((candidate) => candidate === wanted);
  if (!found)
    throw new Error(`EVAL_TOOL_LOADING_INVALID ${wanted}（只能是 ${TOOL_LOADINGS.join("、")}）`);
  return found;
}

export function toolUsageFor(loading: ToolLoading): ToolUsageStats {
  if (loading === "all-resident") return NO_TOOL_USAGE;
  return (JSON.parse(readFileSync(PRODUCTION_USAGE, "utf8")) as { stats: ToolUsageStats }).stats;
}

function share(total: number, count: number, index: number): number {
  return Math.floor(total / count) + (index < total % count ? 1 : 0);
}

export function seedToolUsage(
  database: Database.Database,
  scope: { readonly ownerId: string; readonly agentId: string },
  stats: ToolUsageStats,
  at: string,
): void {
  const model = database.prepare(
    `INSERT INTO model_usage_observations
       (owner_id, agent_id, run_id, invocation_id, purpose, source, provider, model, input_tokens,
        output_tokens, cache_read_tokens, cache_write_tokens, cache_reported, occurred_at)
     VALUES (?, ?, ?, ?, ?, 'agent-stream', 'eval-seed', 'eval-seed', ?, ?, 0, 0, 0, ?)`,
  );
  const tool = database.prepare(
    `INSERT INTO tool_call_observations
       (owner_id, agent_id, run_id, tool_call_id, tool, outcome, duration_ms, occurred_at)
     VALUES (?, ?, ?, ?, ?, 'succeeded', NULL, ?)`,
  );
  const run = (index: number) => `eval-seed-run-${index}`;
  database.transaction(() => {
    for (let call = 0; call < stats.modelCalls; call += 1)
      model.run(
        scope.ownerId,
        scope.agentId,
        run(call % stats.runs),
        `eval-seed-chat-${call}`,
        "chat",
        share(stats.inputTokens, stats.modelCalls, call),
        0,
        at,
      );
    for (let call = 0; call < stats.compactions; call += 1)
      model.run(
        scope.ownerId,
        scope.agentId,
        run(call % stats.runs),
        `eval-seed-compaction-${call}`,
        "compaction",
        share(stats.compactionInputTokens, stats.compactions, call),
        share(stats.compactionOutputTokens, stats.compactions, call),
        at,
      );
    for (const [name, runs] of Object.entries(stats.toolRuns))
      for (let index = 0; index < runs; index += 1)
        tool.run(scope.ownerId, scope.agentId, run(index), `eval-seed-${name}-${index}`, name, at);
  })();
}

export interface ToolLoadingSeen {
  readonly openingTools: readonly string[];
  readonly loadedTools: readonly string[];
  readonly searches: number;
}

interface WireTool {
  readonly name?: string;
  readonly function?: { readonly name?: string };
}

interface WireBlock {
  readonly type?: string;
  readonly id?: string;
  readonly name?: string;
  readonly tool?: { readonly definition?: { readonly name?: string } };
}

interface WireMessage {
  readonly content?: unknown;
  readonly tool_calls?: readonly {
    readonly id?: string;
    readonly function?: { readonly name?: string };
  }[];
}

export function requestToolNames(body: { readonly tools?: readonly WireTool[] }): string[] {
  return (body.tools ?? []).flatMap((tool) => {
    const name = tool.function?.name ?? tool.name;
    return name && name !== PLACEHOLDER_TOOL ? [name] : [];
  });
}

export class ToolLoadingWatch {
  #opening: readonly string[] | undefined;
  readonly #loaded = new Set<string>();
  readonly #searches = new Set<string>();

  observe(bytes: Buffer): void {
    const body = JSON.parse(bytes.toString("utf8")) as {
      tools?: WireTool[];
      messages?: WireMessage[];
    };
    const names = requestToolNames(body);
    if (names.length === 0) return;
    this.#opening ??= names;
    const add = (name: string | undefined) => {
      if (name && !this.#opening?.includes(name)) this.#loaded.add(name);
    };
    for (const name of names) add(name);
    for (const message of body.messages ?? []) {
      for (const call of message.tool_calls ?? [])
        if (call.id && call.function?.name === SEARCH_TOOL) this.#searches.add(call.id);
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content as WireBlock[]) {
        if (block.type === "tool_addition") add(block.tool?.definition?.name);
        if (block.type === "tool_use" && block.id && block.name === SEARCH_TOOL)
          this.#searches.add(block.id);
      }
    }
  }

  seen(): ToolLoadingSeen {
    return {
      openingTools: [...(this.#opening ?? [])],
      loadedTools: [...this.#loaded].sort(),
      searches: this.#searches.size,
    };
  }
}

export function assertToolLoading(loading: ToolLoading, seen: ToolLoadingSeen): void {
  if (seen.openingTools.length === 0) return;
  const offered = seen.openingTools.includes(SEARCH_TOOL);
  if (offered !== (loading === "production"))
    throw new Error(
      `EVAL_TOOL_LOADING_NOT_IN_EFFECT ${loading}：第一次请求带了 ${seen.openingTools.length} 个工具，${offered ? "有" : "没有"} ${SEARCH_TOOL}，这一次不算数`,
    );
}
