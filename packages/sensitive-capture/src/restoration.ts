import {
  EGRESS_PLACEHOLDER_PATTERN,
  type EgressPlaceholderKind,
  redactForEgress,
} from "./redaction.js";
import { secretShapedTokens } from "./secret-labels.js";

export type PlaceholderTable = ReadonlyMap<string, string>;

export interface PlaceholderTableOptions {
  readonly trusted?: readonly string[];
}

export function placeholderTable(
  source: string,
  tag: (kind: EgressPlaceholderKind, value: string) => string,
  options: PlaceholderTableOptions = {},
): PlaceholderTable {
  const table = new Map<string, string>();
  const masked = redactForEgress(source, {
    known: new Map<string, string>(),
    tag,
    table,
    ...(options.trusted === undefined ? {} : { trusted: options.trusted }),
  });
  for (const token of secretShapedTokens(masked.text))
    table.set(`[密码#${tag("password", token)}]`, token);
  return table;
}

export function restorePlaceholders(text: string, table: PlaceholderTable): string {
  if (table.size === 0 || !text.includes("#")) return text;
  return text.replace(EGRESS_PLACEHOLDER_PATTERN, (match) => table.get(match) ?? match);
}
