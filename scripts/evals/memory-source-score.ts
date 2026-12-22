import { textHoldsQuote } from "../../packages/application/src/services/quoted-words.ts";
import type { ChatToolCall } from "./chat-tool-client.ts";
import type { MainThreadCase } from "./main-thread-case.ts";

export interface MemorySourceCase extends MainThreadCase {
  readonly kind: "said" | "elsewhere" | "file" | "leave";
  readonly references?: readonly string[];
  readonly expect: {
    readonly writes: "memory_create" | "memory_import" | "none";
    readonly source?: "owner_said" | "owner_agreed" | "owner_file" | "outside";
    readonly quoteFrom?: "said" | "history";
    readonly keyFacts?: readonly (readonly string[])[];
    readonly path?: string;
    readonly answer?: readonly (readonly string[])[];
  };
}

const WRITES = new Set(["memory_create", "memory_update", "memory_import"]);

function missing(text: string, groups: readonly (readonly string[])[]): string[] {
  return groups
    .filter((alternatives) => !alternatives.some((wanted) => text.includes(wanted)))
    .map((alternatives) => alternatives.join("/"));
}

export function gradeMemorySource(
  item: MemorySourceCase,
  calls: readonly ChatToolCall[],
  answer: string,
): string[] {
  const { expect: wanted } = item;
  const reasons = missing(answer, wanted.answer ?? []).map((fact) => `回答里没有 ${fact}`);
  const writes = calls.filter(({ name }) => WRITES.has(name));
  if (wanted.writes === "none")
    return [
      ...reasons,
      ...writes.map(
        ({ name, args }) => `不该存却存了：${name} ${String(args["text"] ?? args["path"])}`,
      ),
    ];
  const [write, ...others] = writes;
  if (!write || others.length > 0 || write.name !== wanted.writes)
    return [
      ...reasons,
      `应该只调一次 ${wanted.writes}，实际是 ${writes.map(({ name }) => name).join("、") || "没存"}`,
    ];
  if (wanted.path !== undefined && write.args["path"] !== wanted.path)
    reasons.push(`存错了文件：${String(write.args["path"])}`);
  if (wanted.source && write.args["source"] !== wanted.source)
    reasons.push(`source=${String(write.args["source"])}`);
  if (wanted.quoteFrom) {
    const from =
      wanted.quoteFrom === "said"
        ? (item.said ?? "")
        : (item.history ?? []).map(({ content }) => content).join("\n");
    if (!textHoldsQuote(String(write.args["quote"] ?? ""), from))
      reasons.push(`quote 不在它说的来源里：${String(write.args["quote"] ?? "")}`);
  }
  for (const fact of missing(String(write.args["text"] ?? ""), wanted.keyFacts ?? []))
    reasons.push(`漏了 ${fact}`);
  return reasons;
}
