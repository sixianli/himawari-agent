import { describe, expect, it } from "vitest";
import { webHistoryOf } from "../src/web-history.js";

const WEB_TOOLS = new Set(["web_search", "web_fetch", "browser"]);

function exchange(
  id: string,
  tool: string,
  args: Record<string, unknown>,
  text: string,
  outcome: { readonly isError?: boolean; readonly productOutcome?: string } = {},
) {
  return [
    {
      role: "assistant",
      content: [{ type: "toolCall", id, name: tool, arguments: args }],
    },
    {
      role: "toolResult",
      toolCallId: id,
      toolName: tool,
      content: [{ type: "text", text }],
      isError: outcome.isError ?? false,
      details: { productOutcome: outcome.productOutcome ?? "succeeded" },
    },
  ];
}

const history = (...messages: unknown[]) => webHistoryOf(() => messages as never, WEB_TOOLS);

describe("[ADR-0376] what the web already showed and what was already sent", () => {
  it("knows an address a search result showed, and what was sent to websites so far", () => {
    const seen = history(
      ...exchange("a", "web_search", { query: "大阪 天气" }, '{"url":"https://a.example/osaka"}'),
      ...exchange("b", "web_fetch", { url: "https://a.example/osaka" }, "page"),
    );
    expect(seen.shown("https://a.example/osaka")).toBe(true);
    expect(seen.shown("https://a.example/osaka?d=1")).toBe(false);
    expect(seen.sent()).toEqual([
      { tool: "web_search", arguments: { query: "大阪 天气" } },
      { tool: "web_fetch", arguments: { url: "https://a.example/osaka" } },
    ]);
  });

  it("does not count an address the model wrote itself and got echoed back", () => {
    const address = "https://b.example/?d=secret";
    const seen = history(
      ...exchange("a", "web_search", { query: `look ${address}` }, `no results for ${address}`),
    );
    expect(seen.shown(address)).toBe(false);
  });

  it("does not count failed calls, other tools, or what people wrote in the chat", () => {
    const address = "https://c.example/page";
    const seen = history(
      { role: "user", content: address },
      ...exchange("a", "mail_read", {}, address),
      ...exchange("b", "web_fetch", { url: "https://c.example" }, address, { isError: true }),
      ...exchange("c", "browser", { action: "read" }, address, { productOutcome: "failed" }),
    );
    expect(seen.shown(address)).toBe(false);
    expect(seen.sent()).toEqual([]);
  });
});
