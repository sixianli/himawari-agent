import { maskForChatApp } from "./export-masking.js";

export const SEE_IN_APP = "（在 App 里看）";
export const REST_IN_APP = "……后面的在 App 里看。";
const FENCE = /^\s*(?:`{3,}|~{3,})/u;
const TABLE_RULE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-*:?\s*$/u;
const TABLE_ROW = /^\s*\|(.+)\|\s*$/u;
const HORIZONTAL_RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/u;

function inline(line: string): string {
  return line
    .replace(/!\[([^\]]*)\]\((?:<[^>]*>|[^()]|\([^()]*\))*\)/gu, "$1")
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^)\s]+)(?:\s+"[^"]*")?\)/gu,
      (_match, label: string, url: string) => (label === url ? url : `${label} ${url}`),
    )
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/gu, "$2")
    .replace(/(?<![\p{L}\p{N}*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\p{L}\p{N}*])/gu, "$1")
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/gu, "$1");
}

export function plainChatText(markdown: string): string {
  const lines: string[] = [];
  let fenced = false;
  for (const line of markdown.replace(/\r\n?/gu, "\n").split("\n")) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      lines.push(line);
      continue;
    }
    if (TABLE_RULE.test(line) || HORIZONTAL_RULE.test(line)) continue;
    const row = TABLE_ROW.exec(line);
    if (row) {
      const cells = (row[1] ?? "").split("|").map((cell) => inline(cell.trim()));
      lines.push(cells.filter((cell) => cell.length > 0).join("  "));
      continue;
    }
    lines.push(
      inline(line)
        .replace(/^\s{0,3}#{1,6}\s+/u, "")
        .replace(/^(\s*)[*+-]\s+/u, "$1・"),
    );
  }
  return lines
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export function withoutSecrets(text: string): string {
  return maskForChatApp(text, SEE_IN_APP);
}

function cutAt(text: string, limit: number): number {
  if (text.length <= limit) return text.length;
  for (const mark of ["\n\n", "\n", "。", " "]) {
    const at = text.lastIndexOf(mark, limit - mark.length);
    if (at >= limit / 2) return at + mark.length;
  }
  const code = text.charCodeAt(limit - 1);
  return code >= 0xd800 && code <= 0xdbff ? limit - 1 : limit;
}

export function chatParts(text: string, characters: number, maximum: number): readonly string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > 0 && parts.length < maximum) {
    const last = parts.length === maximum - 1 && rest.length > characters;
    const at = cutAt(rest, last ? characters - REST_IN_APP.length - 1 : characters);
    const part = rest.slice(0, at).trim();
    parts.push(last ? `${part}\n${REST_IN_APP}` : part);
    if (last) break;
    rest = rest.slice(at).trim();
  }
  return parts;
}

export function chatAppAnswer(markdown: string, fileNames: readonly string[]): string {
  const text = withoutSecrets(plainChatText(markdown));
  if (fileNames.length === 0) return text;
  const named = `文件：${fileNames.map((name) => withoutSecrets(name)).join("、")}，在 App 里打开。`;
  return text.length > 0 ? `${text}\n\n${named}` : named;
}
