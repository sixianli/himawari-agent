import { describe, expect, it } from "vitest";
import { quotedToolResults } from "../src/quoted-tool-results.js";

type Messages = Parameters<typeof quotedToolResults>[0];

const call = (id: string, name: string, args: Record<string, unknown>) => ({
  role: "assistant",
  content: [{ type: "toolCall", id, name, arguments: args }],
});
const result = (id: string, toolName: string, text: string, isError = false) => ({
  role: "toolResult",
  toolCallId: id,
  toolName,
  content: [{ type: "text", text }],
  isError,
});
const messages = (...entries: object[]) => entries as unknown as Messages;

const FLIGHT = "您的航班 NH 106 将于 12月28日 21:55 起飞";

describe("[ADR-0378] finding which tool result a quoted sentence came from", () => {
  it("names every tool that returned the sentence, with what it was asked to read", () => {
    const history = messages(
      call("c1", "mail_read", { id: "m1" }),
      result("c1", "mail_read", JSON.stringify({ body: `尊敬的旅客：\n${FLIGHT}。` })),
      call("c2", "read", { path: "uploads/trip.md" }),
      result("c2", "read", `行程\n${FLIGHT}\n`),
      call("c3", "web_fetch", { url: "https://example.com" }),
      result("c3", "web_fetch", "别的内容，和航班没有关系"),
    );
    expect(quotedToolResults(history, FLIGHT)).toEqual([
      { toolName: "mail_read", toolCallId: "c1", arguments: { id: "m1" } },
      { toolName: "read", toolCallId: "c2", arguments: { path: "uploads/trip.md" } },
    ]);
  });

  it("finds a sentence that JSON had to escape", () => {
    const quote = '他说"明天\n一定到"，请放心';
    const history = messages(
      call("c1", "mail_read", {}),
      result("c1", "mail_read", `结果：${JSON.stringify({ items: [{ text: quote }] })}`),
    );
    expect(quotedToolResults(history, quote).map(({ toolCallId }) => toolCallId)).toEqual(["c1"]);
  });

  it("does not count the owner's message, Himawari's own words or a failed tool", () => {
    const history = messages(
      { role: "user", content: FLIGHT },
      { role: "assistant", content: [{ type: "text", text: FLIGHT }] },
      call("c1", "mail_read", {}),
      result("c1", "mail_read", FLIGHT, true),
    );
    expect(quotedToolResults(history, FLIGHT)).toEqual([]);
    expect(quotedToolResults(history, undefined)).toEqual([]);
    expect(quotedToolResults(history, " ")).toEqual([]);
  });
});
