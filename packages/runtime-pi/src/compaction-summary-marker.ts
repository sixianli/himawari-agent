import { convertToLlm } from "@earendil-works/pi-coding-agent";

let summaryMarker: string | null | undefined;

export function compactionSummaryMarker(): string | null {
  if (summaryMarker !== undefined) return summaryMarker;
  const probe = "\u0000";
  const [converted] = convertToLlm([
    { role: "compactionSummary", summary: probe, tokensBefore: 0, timestamp: 0 },
  ] as Parameters<typeof convertToLlm>[0]);
  const content = converted?.content;
  const text = Array.isArray(content) && content[0]?.type === "text" ? content[0].text : undefined;
  const at = text?.indexOf(probe) ?? -1;
  summaryMarker =
    text !== undefined && at > 0 ? JSON.stringify(text.slice(0, at)).slice(1, -1) : null;
  return summaryMarker;
}
