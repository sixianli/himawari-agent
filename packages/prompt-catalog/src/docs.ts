import { promptCatalogEntries } from "./catalog.js";
import type { PromptEntry } from "./entry.js";

export const PROMPT_DOCS_DIRECTORY = "docs/prompts";

export function promptDocsFileName(callSite: string): string {
  return `${callSite.replace(/\.[cm]?[jt]s$/u, "").replaceAll("/", "__")}.txt`;
}

function renderEntry(entry: PromptEntry): string {
  const slots = entry.segments.flatMap((segment) =>
    segment.kind === "slot" ? [segment.name] : [],
  );
  const body = entry.segments
    .map((segment) => (segment.kind === "text" ? segment.text : `⟦${segment.name}⟧`))
    .join("");
  return [
    `== ${entry.id} ==`,
    `用途：${entry.purpose}`,
    `位置：${entry.layer}　输出：${entry.output}${entry.parser === undefined ? "" : `　解析：${entry.parser}`}`,
    ...(slots.length === 0
      ? []
      : [`运行时填入：${[...new Set(slots)].join("、")}（下面用 ⟦名字⟧ 标出）`]),
    "----",
    body,
    "",
  ].join("\n");
}

export function renderPromptCallSites(
  entries: readonly PromptEntry[] = promptCatalogEntries(),
): ReadonlyMap<string, string> {
  const bySite = new Map<string, PromptEntry[]>();
  for (const entry of entries)
    for (const site of entry.usedBy) bySite.set(site, [...(bySite.get(site) ?? []), entry]);
  return new Map(
    [...bySite]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([site, list]) => [
        promptDocsFileName(site),
        [
          `调用点：${site}`,
          "这个文件由 npm run docs:prompts 从提示词目录包生成，不要手改；改提示词文字改 packages/prompt-catalog/src。",
          "",
          ...list.map(renderEntry),
        ].join("\n"),
      ]),
  );
}
