import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { approximateTokens } from "../src/compaction-prefix.js";
import { recallToolResult } from "../src/tool-result-clearing.js";
import { capToolResults, textSegments } from "../src/tool-result-segments.js";

const CAP = 20_000;

const fetched = (id: string, text: string, toolName = "web_fetch"): ToolResultMessage => ({
  role: "toolResult",
  toolCallId: id,
  toolName,
  content: [{ type: "text", text }],
  isError: false,
  timestamp: 1,
});

const huge = `${"第一段中文内容，包含😀表情。".repeat(9_000)}${"ascii tail ".repeat(20_000)}`;

function texts(message: ToolResultMessage): string[] {
  return message.content.flatMap((block) => (block.type === "text" ? [block.text] : []));
}

describe("[ADR-0339-D8] one tool result over the cap goes into the context as its first segment", () => {
  it("sends only the first segment and a note, and the segments fetched one by one join back byte for byte", () => {
    const original = fetched("big-1", huge);
    const [capped] = capToolResults([original], CAP) ?? [];
    const [first = "", note] = texts(capped as ToolResultMessage);
    expect(approximateTokens(first)).toBeLessThanOrEqual(CAP);
    expect(note).toContain("big-1");
    const count = textSegments(huge, CAP).length;
    expect(count).toBeGreaterThan(2);
    expect(note).toContain(`共 ${count} 段`);
    const parts: string[] = [];
    for (let segment = 1; segment <= count; segment++) {
      const recalled = recallToolResult([original], "big-1", segment, CAP);
      expect(recalled.found).toBe(true);
      const [text = "", tail] = recalled.content.flatMap((block) =>
        block.type === "text" ? [block.text] : [],
      );
      expect(approximateTokens(text)).toBeLessThanOrEqual(CAP);
      expect(tail).toContain(`第 ${segment} 段，共 ${count} 段`);
      parts.push(text);
    }
    expect(parts[0]).toBe(first);
    expect(Buffer.from(parts.join(""), "utf8").equals(Buffer.from(huge, "utf8"))).toBe(true);
    expect(parts.join("")).not.toContain("�");
  });

  it("decides once from the content, so the same result looks the same in every later request", () => {
    const original = fetched("big-1", huge);
    expect(capToolResults([original], CAP)).toEqual(capToolResults([original], CAP));
  });

  it("REVERSE: leaves a result under the cap, and a recall's own result, untouched", () => {
    expect(capToolResults([fetched("small", "短结果")], CAP)).toBeUndefined();
    expect(
      capToolResults([fetched("again", "x".repeat(CAP * 3 + 300), "tool_result_get")], CAP),
    ).toBeUndefined();
    const whole = recallToolResult([fetched("small", "短结果")], "small", undefined, CAP);
    expect(whole).toEqual({ content: [{ type: "text", text: "短结果" }], found: true });
  });

  it("REVERSE: says how many segments there are when asked for one past the end", () => {
    const count = textSegments(huge, CAP).length;
    const recalled = recallToolResult([fetched("big-1", huge)], "big-1", count + 1, CAP);
    expect(recalled.found).toBe(false);
    expect(JSON.stringify(recalled.content)).toContain(`只有 ${count} 段`);
  });
});
